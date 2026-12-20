import Link from "next/link";
import { notFound } from "next/navigation";
import { DocumentForm } from "@/components/forms/document-form";
import { Button, Card, CardBody, CardHeader, Field, Notice, Select } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { label } from "@/lib/status";
import { creditNoteFromReturn } from "@/lib/services/supplier-credits";
import { invoiceDetail, supplierOptions } from "@/lib/services/purchasing-queries";
import { creditAccountOptions, creditableInvoices, purchaseReturnDetail } from "@/lib/services/supplier-credits-queries";
import { latestRates } from "@/lib/services/fx";
import { CURRENCIES, defaultRate } from "../../orders/po-fields";

export const metadata = { title: "Record supplier credit note" };

const uuidOrNull = (v: string | undefined) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

export default async function NewCreditNotePage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("accounting.manage");
  const params = await readParams(searchParams);
  const returnId = uuidOrNull(params.return);
  const invoiceId = uuidOrNull(params.invoice);
  let supplierId = uuidOrNull(params.supplier);

  const [suppliers, accounts, rates] = await Promise.all([supplierOptions(false), creditAccountOptions(), latestRates()]);

  const ret = returnId ? await purchaseReturnDetail(returnId) : null;
  if (returnId && !ret) notFound();
  const fromReturn = returnId ? await creditNoteFromReturn(returnId) : null;
  const inv = invoiceId ? await invoiceDetail(invoiceId) : null;
  if (invoiceId && !inv) notFound();
  supplierId = ret?.ret.supplier_id ?? inv?.supplier.id ?? supplierId;

  // Step 1: choose the supplier, so the invoice list below is theirs.
  if (!supplierId) {
    return (
      <Card>
        <CardHeader
          title="Record supplier credit note"
          description="For goods sent back, start from the purchase return so the credit clears what the return left in 2100. Otherwise choose the supplier: for a price reduction, rebate or overcharge on one of their invoices."
        />
        <CardBody>
          <form method="get" className="flex flex-wrap items-end gap-3">
            <Field label="Supplier" className="min-w-[280px]">
              <Select name="supplier" required defaultValue="">
                <option value="" disabled>
                  Choose…
                </option>
                {suppliers.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Button type="submit" variant="primary">
              Continue
            </Button>
          </form>
          <p className="mt-4 text-[12.5px] text-mist">
            Returned goods? Open the return under{" "}
            <Link href="/purchasing/returns?status=posted" className="font-semibold text-ink hover:underline">
              Purchasing → Returns
            </Link>{" "}
            and use Record supplier credit note.
          </p>
        </CardBody>
      </Card>
    );
  }

  const supplier = suppliers.find((s) => s.value === supplierId);
  if (!supplier) notFound();
  const invoices = await creditableInvoices(supplierId);
  // A return's credit belongs on the invoice that billed the receipt, when there is one.
  const suggestedInvoice = inv?.inv.id ?? (ret ? invoices.find((i) => i.goods_receipt_id === ret.ret.grn_id)?.id : undefined) ?? "";
  const invoiceOpts = invoices.map((i) => ({
    value: i.id,
    label: `${i.supplier_invoice_no} (${i.internal_no}) · ${formatDate(i.invoice_date)} · ${i.status === "paid" ? "paid" : `${formatMYR(i.outstanding)} owing`}${i.currency !== "MYR" ? ` · ${i.currency}` : ""}`,
  }));
  const accountOpts = [{ value: "", label: "Choose account…" }, ...accounts];
  const liveCredit = ret?.credits.find((c) => c.status !== "void");

  const currency = fromReturn?.currency ?? inv?.inv.currency ?? supplier.currency ?? "MYR";
  const rate = fromReturn ? fromReturn.exchangeRate : inv ? Number(inv.inv.exchangeRate) : defaultRate(currency, rates);
  const lines = fromReturn?.lines ?? (inv ? [{ description: `Credit against invoice ${inv.inv.supplierInvoiceNo}`, accountCode: "", quantity: 1, unitPrice: "", taxAmount: 0 }] : []);

  return (
    <Card>
      <CardHeader
        title={ret ? `Credit note for ${ret.ret.return_no}` : inv ? `Credit note on ${inv.inv.supplierInvoiceNo}` : `Credit note from ${supplier.label}`}
        description={
          ret
            ? "Lines come from the return at the purchase-order price, credited to 2100 Goods received not invoiced so the balance the return left there clears. Adjust to match the supplier's document."
            : "Saved as a draft; posting reduces what you owe the supplier (Dr 2000) and credits each line's account. Naming an invoice uses the credit on it straight away."
        }
      />
      <CardBody>
        {liveCredit && (
          <div className="mb-5">
            <Notice tone="caution" title="Already credited">
              {ret?.ret.return_no} already has credit note {liveCredit.credit_no} ({label(liveCredit.status)}). A return can carry only one credit note; void that one first if it was wrong.
            </Notice>
          </div>
        )}
        {ret && ret.ret.status !== "posted" && (
          <div className="mb-5">
            <Notice tone="caution">{ret.ret.return_no} is {ret.ret.status}. Post the return before recording its credit note.</Notice>
          </div>
        )}
        <DocumentForm
          url="/api/purchasing/credit-notes"
          submitLabel="Save draft"
          redirectTemplate="/purchasing/credit-notes/{id}"
          fields={[
            { name: "supplierCreditNoteNo", label: "Supplier's credit note no.", required: true },
            { name: "creditDate", label: "Credit note date", type: "date", required: true },
            { name: "supplierInvoiceId", label: "Invoice credited", type: "select", options: invoiceOpts, hint: invoices.length ? "Optional. Open invoices take the credit at once." : "This supplier has no posted invoices" },
            { name: "currency", label: "Currency", type: "select", required: true, options: CURRENCIES.map((c) => ({ value: c, label: c })), hint: "Must match the invoice credited" },
            { name: "exchangeRate", label: "Exchange rate to MYR", type: "number", step: "0.000001", hint: "Blank takes the invoice's rate; otherwise required unless MYR" },
            { name: "note", label: "Note", type: "textarea" },
          ]}
          columns={[
            { name: "description", label: "Description", type: "text", width: "34%" },
            { name: "accountCode", label: "Account", type: "select", options: accountOpts, width: "22%" },
            { name: "quantity", label: "Qty", type: "number", width: "90px" },
            { name: "unitPrice", label: "Unit price", type: "money", width: "120px" },
            { name: "taxAmount", label: "Tax", type: "money", width: "100px" },
            { name: "taxCode", label: "Tax code", type: "text", width: "90px" },
          ]}
          initial={{ creditDate: localDate(), currency, exchangeRate: rate, supplierInvoiceId: suggestedInvoice }}
          initialLines={lines}
          // Picking an invoice takes its currency, and its rate unless the lines come from a return (which clear 2100 at the order's rate).
          linked={[
            {
              field: "supplierInvoiceId",
              values: Object.fromEntries(
                invoices.map((i): [string, Record<string, string>] => [i.id, ret ? { currency: i.currency } : { currency: i.currency, exchangeRate: i.currency === "MYR" ? "1" : i.exchange_rate }]),
              ),
            },
          ]}
          extra={{ supplierId, purchaseReturnId: returnId }}
          totals={{ qty: "quantity", amount: "unitPrice", tax: "taxAmount", currencyField: "currency" }}
        />
        <p className="mt-4 text-[11.5px] text-mist">
          Unit prices are in the credit note&apos;s currency. Stock is never credited directly: return the goods with a purchase return, then credit 2100. A refund on a fixed asset is recorded as its disposal.
        </p>
      </CardBody>
    </Card>
  );
}
