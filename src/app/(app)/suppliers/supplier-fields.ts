import type { FormSection } from "@/components/forms/sectioned-form";

export const SUPPLIER_SECTIONS: FormSection[] = [
  {
    title: "Supplier",
    description: "The code appears on purchase orders and reports.",
    fields: [
      { name: "code", label: "Code", required: true, placeholder: "e.g. BATIK01" },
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
