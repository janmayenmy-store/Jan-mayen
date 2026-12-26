import { fileResponse, route, zUuid } from "@/lib/api";
import { voucherPdf } from "@/lib/services/voucher-pdf";

export const GET = route({ permission: "accounting.view" }, async ({ params }) => {
  const { pdf, filename } = await voucherPdf(zUuid.parse(params.id));
  return fileResponse(pdf, filename, "application/pdf");
});
