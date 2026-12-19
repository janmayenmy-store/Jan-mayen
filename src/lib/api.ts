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
};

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
      if (user.mustChangePassword && !req.nextUrl.pathname.startsWith("/api/account")) {
        throw new HttpError(403, "Change your password before continuing");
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
