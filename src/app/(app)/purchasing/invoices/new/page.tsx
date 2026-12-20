import Link from "next/link";
import { notFound } from "next/navigation";
import { DocumentForm } from "@/components/forms/document-form";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { invoiceLinesFromReceipt } from "@/lib/services/purchasing";
import { invoiceAccountOptions, receiptDetail, supplierOptions, uninvoicedReceipts } from "@/lib/services/purchasing-queries";
import { latestRates } from "@/lib/services/fx";
import { CURRENCIES, currencyLinks, defaultRate, rateHint } from "../../orders/po-fields";

export const metadata = { title: "Enter supplier invoice" };

const CHARGE_LABEL: Record<string, string> = { shipping: "Freight / shipping", import_duty: "Import duty", customs_clearance: "Customs clearance", insurance: "Insurance", packaging: "Packaging", other: "Other charge" };

export default async function NewInvoicePage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("accounting.manage");
  const params = await readParams(searchParams);
  const receiptId = params.receipt && /^[0-9a-f-]{36}$/i.test(params.receipt) ? params.receipt : null;
  const [suppliers, accounts, receipt, open, rates] = await Promise.all([supplierOptions(false), invoiceAccountOptions(), receiptId ? receiptDetail(receiptId) : Promise.resolve(null), uninvoicedReceipts(), latestRates()]);
  if (receiptId && !receipt) notFound();
  const goodsLines = receipt ? await invoiceLinesFromReceipt(receipt.grn.id) : [];
  // Landed charges billed by this same supplier go on its invoice (in MYR orders only: charges are recorded in RM).
  const ownCharges = receipt && receipt.po.currency === "MYR" ? receipt.charges.filter((c) => c.supplierId === receipt.supplier.id) : [];
  const otherCharges = receipt ? receipt.charges.filter((c) => !ownCharges.includes(c)) : [];
  const lines = [
    ...goodsLines,
    ...ownCharges.map((c) => ({ description: [CHARGE_LABEL[c.chargeType] ?? c.chargeType, c.description].filter(Boolean).join(" — "), accountCode: "2100", quantity: 1, unitPrice: Number(c.amount), taxAmount: 0 })),
  ];
  const accountOpts = [{ value: "", label: "Choose account…" }, ...accounts];

  return (
    <div className={receipt ? undefined : "grid gap-5 xl:grid-cols-[1fr_300px] xl:items-start"}>
      <Card>
        <CardHeader
          title={receipt ? `Invoice for ${receipt.grn.grnNo}` : "Enter supplier invoice"}
          description={
            receipt
              ? `Lines come from the receipt at the PO price, charged to 2100 Goods received not invoiced. Adjust to match the supplier's invoice; any price difference goes to the account you choose.`
              : "Saved as a draft; posting records the payable. For stock you received, start from the receipt so the invoice clears account 2100."
          }
        />
        <CardBody>
          {receipt && receipt.invoices.some((i) => i.status !== "void") && (
            <div className="mb-5">
              <Notice tone="caution" title="Already invoiced">
                {receipt.grn.grnNo} is matched to {receipt.invoices.filter((i) => i.status !== "void").map((i) => i.internalNo).join(", ")}. Only continue for a separate charge on the same delivery.
              </Notice>
            </div>
          )}
          {otherCharges.length > 0 && (
            <div className="mb-5">
              <Notice tone="info" title="Landed charges not included">
                {otherCharges.map((c) => `${CHARGE_LABEL[c.chargeType] ?? c.chargeType} ${formatMYR(c.amount)} (${c.supplier ?? "charged by: not set"})`).join(" · ")}. Enter each on the invoice that bills it, against account 2100, so the received-not-invoiced balance clears.
              </Notice>
            </div>
          )}
          {receipt && receipt.grn.status !== "posted" && (
            <div className="mb-5">
              <Notice tone="caution">
                {receipt.grn.grnNo} is {receipt.grn.status}. Post the receipt before invoicing it, or the invoice will clear a balance that was never booked.
              </Notice>
            </div>
          )}
          <DocumentForm
            url="/api/purchasing/invoices"
            submitLabel="Save draft"
            redirectTemplate="/purchasing/invoices/{id}"
            fields={[
              { name: "supplierId", label: "Supplier", type: "select", required: true, options: suppliers, span: 2 },
              { name: "supplierInvoiceNo", label: "Supplier's invoice no.", required: true },
              { name: "invoiceDate", label: "Invoice date", type: "date", required: true },
              { name: "dueDate", label: "Due date", type: "date", hint: "Blank: invoice date + supplier's payment terms" },
              { name: "currency", label: "Currency", type: "select", required: true, options: CURRENCIES.map((c) => ({ value: c, label: c })) },
              { name: "exchangeRate", label: "Exchange rate to MYR", type: "number", step: "0.000001", hint: receipt ? "Prefilled with the purchase order's rate; RM per 1 unit" : rateHint(rates) },
              { name: "note", label: "Note", type: "textarea", span: 2 },
            ]}
            columns={[
              { name: "description", label: "Description", type: "text", width: "34%" },
              { name: "accountCode", label: "Account", type: "select", options: accountOpts, width: "22%" },
              { name: "quantity", label: "Qty", type: "number", width: "90px" },
              { name: "unitPrice", label: "Unit price", type: "money", width: "120px" },
              { name: "taxAmount", label: "Tax", type: "money", width: "100px" },
              { name: "taxCode", label: "Tax code", type: "text", width: "90px" },
            ]}
            initial={{
              supplierId: receipt?.supplier.id ?? "",
              invoiceDate: localDate(),
              currency: receipt?.po.currency ?? "MYR",
              exchangeRate: receipt ? Number(receipt.po.exchangeRate) : defaultRate("MYR"),
            }}
            initialLines={lines}
            linked={currencyLinks(suppliers, rates)}
            extra={receipt ? { purchaseOrderId: receipt.po.id, goodsReceiptId: receipt.grn.id } : undefined}
            totals={{ qty: "quantity", amount: "unitPrice", tax: "taxAmount", currencyField: "currency" }}
          />
          <p className="mt-4 text-[11.5px] text-mist">
            Purchase tax entered here is treated as a cost and spread over the lines when posted (SST charged by suppliers is not claimable). Unit prices are in the invoice currency.
          </p>
        </CardBody>
      </Card>
      {!receipt && (
        <Card>
          <CardHeader title="Received, not invoiced" description="Start from a receipt to match the invoice to it." />
          <CardBody>
            {open.length === 0 ? (
              <p className="text-[12.5px] text-mist">Every posted receipt already has an invoice.</p>
            ) : (
              <ul className="space-y-2.5 text-[12.5px]">
                {open.map((g) => (
                  <li key={g.id}>
                    <Link href={`/purchasing/invoices/new?receipt=${g.id}`} className="num font-semibold hover:underline">
                      {g.grn_no}
                    </Link>
                    <div className="text-mist">
                      {g.supplier} · {g.po_no} · {formatDate(g.received_date)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      )}
    </div>
  );
}
