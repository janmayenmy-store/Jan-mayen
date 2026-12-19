import { eq } from "drizzle-orm";
import { fileResponse, notFound, route, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { db, schema } from "@/lib/db";

/** Downloads the prepared payload as JSON for an e-Invoice provider or the accountant. */
export const GET = route({ permission: "accounting.view" }, async ({ params, user }) => {
  const [doc] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.id, zUuid.parse(params.id))).limit(1);
  if (!doc) throw notFound("e-Invoice document");
  await audit({ userId: user.id, action: "accounting.einvoice.download", entityType: "einvoice_document", entityId: doc.id });
  const name = doc.documentType === "consolidated_invoice" ? `einvoice-consolidated-${doc.sourceId}` : `einvoice-${doc.id.slice(0, 8)}`;
  return fileResponse(JSON.stringify({ status: doc.status, error: doc.error, ...(doc.payload as object) }, null, 2), `${name}.json`, "application/json");
});
