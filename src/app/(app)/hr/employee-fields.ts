import type { FormSection } from "@/components/forms/sectioned-form";

/** Employee form layout, shared by the create and edit screens. */
export function employeeSections(opts: { users: { value: string; label: string }[]; includePii: boolean; includePay: boolean }): FormSection[] {
  const sections: FormSection[] = [
    {
      title: "Personal & employment",
      description: "Date of birth drives the age-based EPF, SOCSO and EIS rules.",
      fields: [
        { name: "fullName", label: "Full name (as per IC / passport)", required: true, span: 2 },
        { name: "preferredName", label: "Preferred name" },
        { name: "gender", label: "Gender", type: "select", options: [{ value: "female", label: "Female" }, { value: "male", label: "Male" }], hint: "Used for maternity / paternity leave." },
        { name: "dateOfBirth", label: "Date of birth", type: "date" },
        { name: "residency", label: "Residency", type: "select", required: true, options: [{ value: "citizen", label: "Malaysian citizen" }, { value: "permanent_resident", label: "Permanent resident" }, { value: "foreign", label: "Non-citizen" }] },
        { name: "department", label: "Department" },
        { name: "position", label: "Position" },
        { name: "employmentType", label: "Employment type", type: "select", required: true, options: [{ value: "permanent", label: "Permanent" }, { value: "contract", label: "Contract" }, { value: "part_time", label: "Part-time" }, { value: "intern", label: "Intern" }] },
        { name: "hireDate", label: "Hire date", type: "date", required: true },
        { name: "confirmationDate", label: "Confirmation date", type: "date" },
        { name: "workEmail", label: "Work email", type: "email" },
        { name: "phone", label: "Phone" },
        { name: "userId", label: "ERP login (self-service)", type: "select", options: opts.users, hint: "Lets the employee see their own payslips, leave and claims." },
      ],
    },
  ];
  if (opts.includePay) {
    sections.push(
      {
        title: "Pay",
        description: "Monthly basic salary. Allowances and other recurring items are added on the employee page.",
        fields: [
          { name: "basicSalary", label: "Basic salary (RM / month)", type: "money", required: true, min: 0 },
          { name: "paymentMethod", label: "Payment method", type: "select", required: true, options: [{ value: "bank_transfer", label: "Bank transfer" }, { value: "cash", label: "Cash" }, { value: "cheque", label: "Cheque" }] },
        ],
      },
      {
        title: "Statutory contributions",
        description: "Rates come from the verified statutory rule set. Untick a scheme only where the employee is exempt.",
        fields: [
          { name: "epfEnabled", label: "EPF", type: "checkbox" },
          { name: "socsoEnabled", label: "SOCSO", type: "checkbox" },
          { name: "eisEnabled", label: "EIS", type: "checkbox", hint: "Not for non-citizens or employees outside ages 18–60." },
          { name: "lindungEnabled", label: "LINDUNG 24 Jam", type: "checkbox" },
          { name: "hrdEnabled", label: "HRD Corp levy", type: "checkbox", hint: "Applies only when the company is registered (Setup)." },
          { name: "socsoCategory", label: "SOCSO category", type: "select", required: true, options: [{ value: "auto", label: "Automatic (first below 60, second from 60)" }, { value: "first", label: "First category" }, { value: "second", label: "Second category (employment injury only)" }] },
          { name: "epfEmployeeRate", label: "EPF employee rate override (%)", type: "number", step: "0.5", min: 0, max: 100, hint: "Only if the employee elected a higher rate." },
          { name: "epfEmployerRate", label: "EPF employer rate override (%)", type: "number", step: "0.5", min: 0, max: 100, hint: "Only if the company pays above the statutory rate." },
        ],
      },
      {
        title: "Income tax (PCB / MTD)",
        description: "From the employee's Form TP1/TP3 declarations.",
        fields: [
          { name: "pcbEnabled", label: "Deduct PCB / MTD", type: "checkbox" },
          { name: "taxResident", label: "Tax resident", type: "checkbox", hint: "Non-residents are taxed at the flat rate." },
          {
            name: "pcbCategory",
            label: "MTD category",
            type: "select",
            required: true,
            options: [
              { value: "1", label: "1 — Single" },
              { value: "2", label: "2 — Married, spouse not working" },
              { value: "3", label: "3 — Married with working spouse / divorced / widowed" },
            ],
          },
          { name: "childReliefUnits", label: "Child relief units", type: "number", min: 0, max: 60, hint: "As defined in the LHDN MTD specification." },
          { name: "disabled", label: "Employee is disabled (OKU)", type: "checkbox" },
          { name: "spouseDisabled", label: "Spouse is disabled (OKU)", type: "checkbox" },
          { name: "zakatMonthly", label: "Zakat deducted monthly (RM)", type: "money", min: 0 },
          { name: "tp3Year", label: "Previous employer income year (TP3)", type: "number", min: 2000, max: 2100 },
          { name: "tp3Gross", label: "TP3 gross income (RM)", type: "money", min: 0 },
          { name: "tp3Epf", label: "TP3 EPF (RM)", type: "money", min: 0 },
          { name: "tp3Pcb", label: "TP3 MTD paid (RM)", type: "money", min: 0 },
          { name: "tp3Zakat", label: "TP3 zakat (RM)", type: "money", min: 0 },
        ],
      },
    );
  }
  if (opts.includePii) {
    sections.push({
      title: "Identifiers & bank",
      description: "Encrypted at rest. Every view of these details is recorded in the audit log.",
      fields: [
        { name: "pii.identityType", label: "ID type", type: "select", required: true, options: [{ value: "mykad", label: "MyKad" }, { value: "passport", label: "Passport" }, { value: "other", label: "Other" }] },
        { name: "pii.identityNo", label: "IC / passport number" },
        { name: "pii.taxNo", label: "Income tax number" },
        { name: "pii.epfNo", label: "EPF member number" },
        { name: "pii.socsoNo", label: "SOCSO number" },
        { name: "pii.bankName", label: "Bank" },
        { name: "pii.bankAccountNo", label: "Bank account number" },
        { name: "pii.bankAccountName", label: "Account holder name" },
        { name: "pii.personalEmail", label: "Personal email", type: "email" },
        { name: "pii.emergencyContact", label: "Emergency contact" },
        { name: "pii.address", label: "Home address", type: "textarea", span: 2 },
      ],
    });
  }
  sections.push({ title: "Notes", fields: [{ name: "notes", label: "Internal notes", type: "textarea", span: 2 }] });
  return sections;
}

export const EMPLOYEE_DEFAULTS = {
  residency: "citizen",
  employmentType: "permanent",
  paymentMethod: "bank_transfer",
  socsoCategory: "auto",
  pcbCategory: "1",
  epfEnabled: true,
  socsoEnabled: true,
  eisEnabled: true,
  lindungEnabled: true,
  hrdEnabled: true,
  pcbEnabled: true,
  taxResident: true,
  childReliefUnits: 0,
  "pii.identityType": "mykad",
};
