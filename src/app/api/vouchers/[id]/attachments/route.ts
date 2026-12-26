import { HttpError, route, zUuid } from "@/lib/api";
import { MAX_ATTACHMENT_BYTES, addAttachment } from "@/lib/services/vouchers";

/** Uploads a supporting document or the bank's confirmation (multipart form: file, purpose). Kept in the database, so backups include it. */
export const POST = route({ permission: "accounting.manage" }, async ({ req, params, user }) => {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_ATTACHMENT_BYTES + 64 * 1024) throw new HttpError(413, "Files must be 10 MB or smaller");
  const form = await req.formData().catch(() => {
    throw new HttpError(400, "Send the file as a form upload");
  });
  const file = form.get("file");
  const purpose = form.get("purpose") === "proof" ? "proof" : "support";
  if (!file || typeof file === "string") throw new HttpError(400, "Choose a file to attach");
  const data = Buffer.from(await file.arrayBuffer());
  return addAttachment(user, zUuid.parse(params.id), { purpose, filename: file.name, data });
});
