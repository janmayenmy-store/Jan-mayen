import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { z, ZodError } from "zod";
import { can, type Permission } from "@/lib/auth/rbac";
import { clientInfo, getSessionUser, type SessionUser } from "@/lib/auth/session";
import { logger } from "@/lib/logger";
import { DomainError } from "@/lib/errors";
import { ShopifyError } from "@/lib/integrations/shopify/client";
import { BufferError } from "@/lib/integrations/buffer/client";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, details?: unknown) => new HttpError(400, msg, details);
export const notFound = (what = "Record") => new HttpError(404, `${what} not found`);
export const conflict = (msg: string) => new HttpError(409, msg);

type Ctx<B, Q> = {
  req: NextRequest;
  user: SessionUser;
  body: B;
  query: Q;
  params: Record<string, string>;
  client: { ip: string | null; userAgent: string | null };
};

type Options<BS extends z.ZodType | undefined, QS extends z.ZodType | undefined> = {
  permission: Permission | Permission[];
  body?: BS;
  query?: QS;
  /**
   * A POST that changes no business record (asking the assistant, generating a report file, marking one's own
   * notifications read), so the read-only Auditor may use it.
   */
  auditorSafe?: boolean;
};

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
export const AUDITOR_READ_ONLY = "The Auditor role can read and export records but cannot change anything";

/**
 * Wraps a route handler with authentication, permission checks, input validation and error mapping.
 * Every mutating API in the ERP goes through this, so a missing check cannot slip in per-route.
 */
export function route<BS extends z.ZodType | undefined = undefined, QS extends z.ZodType | undefined = undefined>(
  opts: Options<BS, QS>,
  handler: (
    ctx: Ctx<BS extends z.ZodType ? z.infer<BS> : undefined, QS extends z.ZodType ? z.infer<QS> : undefined>,
  ) => Promise<Response | unknown>,
) {
  return async (req: NextRequest, context: { params: Promise<Record<string, string>> }) => {
    try {
      const user = await getSessionUser();
      if (!user) throw new HttpError(401, "Not signed in");
      const needed = Array.isArray(opts.permission) ? opts.permission : [opts.permission];
      if (!needed.every((p) => can(user.role, p))) throw new HttpError(403, "You do not have permission for this action");
      // Belt and braces: whatever permissions say, the Auditor never changes a record.
      if (user.role === "auditor" && !READ_METHODS.has(req.method) && !opts.auditorSafe) throw new HttpError(403, AUDITOR_READ_ONLY);
      if (user.mustChangePassword && !req.nextUrl.pathname.startsWith("/api/account")) {
        throw new HttpError(403, "Change your password before continuing");
      }
      if (user.mustEnrolTwoFactor && !req.nextUrl.pathname.startsWith("/api/account")) {
        throw new HttpError(403, "Set up two-factor sign-in before continuing");
      }
      let body: unknown = undefined;
      if (opts.body) {
        const raw = await req.json().catch(() => {
          throw badRequest("Request body must be JSON");
        });
        body = opts.body.parse(raw);
      }
      let query: unknown = undefined;
      if (opts.query) query = opts.query.parse(Object.fromEntries(req.nextUrl.searchParams));
      const params = (await context.params) ?? {};
      const client = await clientInfo();
      const result = await handler({ req, user, body: body as never, query: query as never, params, client });
      if (result instanceof Response) return result;
      return NextResponse.json(result ?? { ok: true });
    } catch (err) {
      return errorResponse(err, req);
    }
  };
}

export function errorResponse(err: unknown, req?: NextRequest) {
  if (err instanceof HttpError) {
    return NextResponse.json({ error: err.message, details: err.details }, { status: err.status });
  }
  if (err instanceof DomainError) return NextResponse.json({ error: err.message }, { status: 422 });
  if (err instanceof ShopifyError || err instanceof BufferError) {
    logger.warn("api.integration_error", { path: req?.nextUrl.pathname, error: err.message });
    return NextResponse.json({ error: err.message }, { status: 502 });
  }
  if (err instanceof ZodError) {
    return NextResponse.json(
      { error: "Please check the highlighted fields.", details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) },
      { status: 422 },
    );
  }
  const pgCode = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  if (pgCode === "23505") return NextResponse.json({ error: "A record with the same unique value already exists." }, { status: 409 });
  if (pgCode === "23503") return NextResponse.json({ error: "A linked record was not found, or this record is still in use elsewhere." }, { status: 422 });
  if (pgCode === "23514" || pgCode === "P0001") {
    const message = (err as { cause?: { message?: string }; message?: string })?.cause?.message ?? (err as Error).message;
    return NextResponse.json({ error: message }, { status: 422 });
  }
  logger.error("api.unhandled", { path: req?.nextUrl.pathname, error: err instanceof Error ? err.stack : String(err) });
  return NextResponse.json({ error: "Something went wrong. The error has been logged." }, { status: 500 });
}

/** CSV / file download response. */
export function fileResponse(content: Buffer | string, filename: string, contentType: string) {
  const body = typeof content === "string" ? content : new Uint8Array(content);
  return new Response(body, {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="${filename.replace(/[^\w.\-]/g, "_")}"`,
      "Cache-Control": "no-store",
    },
  });
}

export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
export const zMoney = z.union([z.number(), z.string()]).transform((v, ctx) => {
  const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, ""));
  if (!Number.isFinite(n)) {
    ctx.addIssue({ code: "custom", message: "Enter a valid amount" });
    return z.NEVER;
  }
  return Math.round(n * 100) / 100;
});
export const zUuid = z.string().uuid();

export const zFormat = z.enum(["csv", "xlsx", "pdf"]);

/**
 * Download a report document (or a single table) as CSV, Excel or PDF. CSV holds one table: the sheet
 * named by `sheetName`, else the first.
 */
export async function documentResponse(doc: import("@/lib/export").ReportDoc, format: z.infer<typeof zFormat>, fileBase: string, sheetName?: string) {
  const { toCsv, toPdf, toXlsx } = await import("@/lib/export");
  const base = fileBase.replace(/[^\w.\-]+/g, "_");
  if (format === "pdf") return fileResponse(await toPdf(doc), `${base}.pdf`, "application/pdf");
  if (format === "xlsx") return fileResponse(await toXlsx(doc), `${base}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  const sheet = (sheetName && doc.sheets.find((s) => s.name === sheetName)) || doc.sheets[0];
  if (!sheet) throw badRequest("This report has no table to export as CSV");
  return fileResponse(toCsv(sheet), `${base}${sheet === doc.sheets[0] ? "" : `-${sheet.name}`}.csv`, "text/csv; charset=utf-8");
}

/** Single-table export: the same data as the page, with the filters and period stated in the file. */
export async function tableResponse(
  sheet: import("@/lib/export").Sheet,
  format: z.infer<typeof zFormat>,
  opts: { title: string; fileBase: string; meta?: { label: string; value: string }[]; notes?: string[] },
) {
  const { localDate } = await import("@/lib/dates");
  return documentResponse(
    { title: opts.title, meta: [...(opts.meta ?? []), { label: "Generated", value: new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC" }], kpis: [], sheets: [sheet], notes: opts.notes ?? [] },
    format,
    `${opts.fileBase}-${localDate()}`,
  );
}
