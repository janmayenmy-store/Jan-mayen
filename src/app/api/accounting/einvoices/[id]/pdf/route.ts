import { fileResponse, notFound, route, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { einvoicePdf } from "@/lib/einvoice/pdf";
import { validationLink } from "@/lib/integrations/myinvois/client";
import { getEinvoice } from "@/lib/services/einvoices";

/** A printable copy of the e-Invoice, with the LHDN validation QR code once it is valid. */
export const GET = route({ permission: "accounting.view" }, async ({ params, user }) => {
  const e = await getEinvoice(zUuid.parse(params.id));
  if (!e?.doc) throw notFound("e-Invoice");
  const link = e.row.externalUuid && e.row.longId && e.row.environment ? validationLink(e.row.environment, e.row.externalUuid, e.row.longId) : null;
  const pdf = await einvoicePdf({ doc: e.doc, status: e.row.status, externalUuid: e.row.externalUuid, issuedAt: e.row.issuedAt, validatedAt: e.row.validatedAt, validationLink: link });
  await audit({ userId: user.id, action: "accounting.einvoice.pdf", entityType: "einvoice_document", entityId: e.row.id, summary: e.row.codeNumber ?? undefined });
  return fileResponse(pdf, `einvoice-${(e.row.codeNumber ?? e.row.id.slice(0, 8)).replace(/[^A-Za-z0-9_-]/g, "_")}.pdf`, "application/pdf");
});
