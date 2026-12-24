import { z } from "zod";
import { fileResponse, notFound, route, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { discardDraft, editDraft, getEinvoice, previewUbl } from "@/lib/services/einvoices";

/**
 * Downloads an e-Invoice. format=ubl gives the document in the MyInvois UBL JSON format: exactly what was
 * submitted when it has been, otherwise a preview stamped with the current time. format=json gives the ERP's
 * own record (parties, lines in sen, validation result).
 */
export const GET = route({ permission: "accounting.view", query: z.object({ format: z.enum(["ubl", "json"]).default("ubl") }) }, async ({ params, query, user }) => {
  const e = await getEinvoice(zUuid.parse(params.id));
  if (!e) throw notFound("e-Invoice");
  await audit({ userId: user.id, action: "accounting.einvoice.download", entityType: "einvoice_document", entityId: e.row.id, summary: `${e.row.codeNumber} (${query.format})` });
  const name = `einvoice-${(e.row.codeNumber ?? e.row.id.slice(0, 8)).replace(/[^A-Za-z0-9_-]/g, "_")}`;
  if (query.format === "ubl") {
    const content = e.row.submittedDocument ?? previewUbl(e);
    return fileResponse(content, `${name}${e.row.submittedDocument ? "" : "-preview"}.json`, "application/json");
  }
  return fileResponse(JSON.stringify({ codeNumber: e.row.codeNumber, status: e.row.status, issues: e.issues, document: e.row.payload }, null, 2), `${name}-erp.json`, "application/json");
});

const line = z.object({
  index: z.number().int().min(0),
  classification: z.string().regex(/^\d{3}$/).optional(),
  description: z.string().trim().min(1).max(300).optional(),
  taxType: z.string().regex(/^(0[1-6]|E)$/).optional(),
  taxRatePct: z.number().min(0).max(100).nullable().optional(),
  exemptionReason: z.string().max(300).optional(),
});
const edit = z.object({
  lines: z.array(line).max(1000).optional(),
  exchangeRate: z.number().positive().nullable().optional(),
  customsImportRef: z.string().max(1000).optional(),
  paymentMode: z.string().regex(/^(0[1-8])?$/).optional(),
});

/** Fills in what the ERP cannot know on a draft (tax type, classification, exchange rate, customs form). */
export const PATCH = route({ permission: "accounting.manage", body: edit }, async ({ params, body, user }) => {
  const doc = await editDraft(user.id, zUuid.parse(params.id), body);
  return { id: doc.id, message: doc.status === "ready" ? "Saved. The document is ready to submit." : "Saved. Some errors remain." };
});

export const DELETE = route({ permission: "accounting.manage" }, async ({ params, user }) => {
  await discardDraft(user.id, zUuid.parse(params.id));
  return { ok: true, message: "Draft discarded." };
});
