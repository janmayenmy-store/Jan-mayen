import { HttpError, route, zUuid } from "@/lib/api";
import { getAttachment, removeAttachment } from "@/lib/services/vouchers";

/** Opens an attachment in the browser. Only PDF, PNG and JPEG are accepted, by their content, and served as that type. */
export const GET = route({ permission: "accounting.view" }, async ({ params }) => {
  const a = await getAttachment(zUuid.parse(params.attachmentId));
  if (!a) throw new HttpError(404, "Attachment not found");
  return new Response(new Uint8Array(a.data), {
    headers: {
      "Content-Type": a.contentType,
      "Content-Disposition": `inline; filename="${a.filename.replace(/[^\w.\-]/g, "_")}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
});

export const DELETE = route({ permission: "accounting.manage" }, async ({ params, user }) => {
  return removeAttachment(user, zUuid.parse(params.attachmentId));
});
