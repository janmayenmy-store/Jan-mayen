import type { FormSection } from "@/components/forms/sectioned-form";
import { codeName, ID_TYPE_LABELS, ID_TYPES } from "@/lib/einvoice/codes";
import { SELF_BILLED_CLASSIFICATIONS } from "@/lib/services/suppliers";

export type WithholdingCodeOption = { id: string; code: string; label: string; ratePct: string; form: string };

/**
 * The supplier form, with the withholding tax codes in use to choose from. A new supplier gets its code
 * automatically (SUP-0001, SUP-0002…), so the field is shown only when editing.
 */
export function supplierSections(withholdingCodes: WithholdingCodeOption[], mode: "new" | "edit" = "edit"): FormSection[] {
  const withholding: FormSection = {
    title: "Withholding tax",
    description:
      "For a supplier whose invoices usually carry withholding tax, such as a non-resident providing services in Malaysia, royalties or interest. The code is suggested on each new invoice from this supplier; the tax is entered and checked on the invoice before it is posted.",
    fields: [
      {
        name: "withholdingCodeId",
        label: "Usual withholding tax",
        type: "select",
        span: 2,
        options: [{ value: "", label: "None" }, ...withholdingCodes.map((c) => ({ value: c.id, label: `${c.code} · ${c.label} (${Number(c.ratePct)}%, ${c.form})` }))],
        hint: withholdingCodes.length ? undefined : "No codes in use yet: a Finance Manager adds them in Accounting → Withholding tax",
      },
    ],
  };
  const i = SUPPLIER_SECTIONS.findIndex((s) => s.title === "Bank details");
  const sections = [...SUPPLIER_SECTIONS.slice(0, i), withholding, ...SUPPLIER_SECTIONS.slice(i)];
  if (mode === "edit") return sections;
  return sections.map((s) =>
    s.title === "Supplier"
      ? { ...s, description: "The code is given automatically when you save: SUP-0001, SUP-0002 and so on. It appears on purchase orders and reports.", fields: s.fields.filter((f) => f.name !== "code") }
      : s,
  );
}

export const SUPPLIER_SECTIONS: FormSection[] = [
  {
    title: "Supplier",
    description: "The code appears on purchase orders and reports.",
    fields: [
      { name: "code", label: "Code", required: true, hint: "Given automatically. Keep it unless it is wrong: documents link to the supplier, not the code, so a change shows on them too." },
      { name: "name", label: "Name", required: true },
      { name: "contactName", label: "Contact person" },
      { name: "email", label: "Email", type: "email" },
      { name: "phone", label: "Phone" },
      { name: "country", label: "Country (2-letter)", placeholder: "MY" },
      { name: "address", label: "Address", type: "textarea", span: 2 },
    ],
  },
  {
    title: "Terms",
    description: "Defaults for new purchase orders and invoice due dates.",
    fields: [
      { name: "currency", label: "Currency", placeholder: "MYR", hint: "Orders in another currency need an exchange rate" },
      { name: "paymentTermsDays", label: "Payment terms (days)", type: "number", min: 0, max: 365 },
      { name: "defaultLeadTimeDays", label: "Lead time (days)", type: "number", min: 0, max: 365, hint: "Used for reorder planning" },
    ],
  },
  {
    title: "Registration & tax",
    description: "Needed when the supplier issues e-Invoices to you.",
    fields: [
      { name: "businessRegNo", label: "SSM registration no." },
      { name: "taxId", label: "Tax identification no. (TIN)" },
      { name: "sstNo", label: "SST registration no." },
    ],
  },
  {
    title: "e-Invoice",
    description:
      "Only for a supplier that does not issue e-Invoices to you, such as a foreign service provider or an agent: JAN MAYEN then issues a self-billed e-Invoice for each of its invoices. Leave blank for suppliers that issue their own. A foreign supplier without a Malaysian TIN is shown with the general TIN EI00000000030. Stored encrypted.",
    fields: [
      {
        name: "selfBilledClassification",
        label: "Self-billing",
        type: "select",
        span: 2,
        options: [{ value: "", label: "Not self-billed: the supplier issues its own e-Invoice" }, ...SELF_BILLED_CLASSIFICATIONS.map((c) => ({ value: c, label: `${c} ${codeName("classifications", c)}` }))],
      },
      { name: "einvoiceProfile.name", label: "Registered name", hint: "If different from the supplier name" },
      { name: "einvoiceProfile.idType", label: "ID type", type: "select", options: ID_TYPES.map((t) => ({ value: t, label: ID_TYPE_LABELS[t] })) },
      { name: "einvoiceProfile.idNumber", label: "ID number", hint: "SSM no. is taken from above when ID type is BRN" },
      { name: "einvoiceProfile.msicCode", label: "MSIC code", hint: "00000 for a foreign supplier" },
      { name: "einvoiceProfile.businessActivity", label: "Business activity", span: 2 },
      { name: "einvoiceProfile.address.line0", label: "Address line 1", hint: "Taken from the address above when blank" },
      { name: "einvoiceProfile.address.line1", label: "Address line 2" },
      { name: "einvoiceProfile.address.city", label: "City" },
      { name: "einvoiceProfile.address.postcode", label: "Postcode" },
      { name: "einvoiceProfile.address.state", label: "State", hint: "Malaysian state name, or the foreign state" },
      { name: "einvoiceProfile.address.country", label: "Country (3-letter)", placeholder: "e.g. SGP", hint: "Taken from the 2-letter country when blank" },
    ],
  },
  {
    title: "Bank details",
    description: "For paying the supplier. Check any change with the supplier by phone before paying.",
    fields: [
      { name: "bankName", label: "Bank" },
      { name: "bankAccountName", label: "Account name" },
      { name: "bankAccountNo", label: "Account no." },
    ],
  },
  { title: "Notes", fields: [{ name: "notes", label: "Notes", type: "textarea", span: 2 }] },
];

export const SUPPLIER_DEFAULTS = { currency: "MYR", country: "MY", paymentTermsDays: 30, defaultLeadTimeDays: 21 };
