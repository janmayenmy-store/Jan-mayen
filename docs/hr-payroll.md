# HR & Payroll

Employees, leave, expense claims and monthly Malaysian payroll: EPF, SOCSO, EIS, LINDUNG 24 Jam, HRD Corp levy and Monthly Tax Deduction (PCB/MTD). Payroll posts to the general ledger.

## Before the first payroll: verify the statutory rules

Every rate, contribution table, relief and tax bracket comes from a **statutory rule set** (HR & Payroll → Setup → Statutory rule sets). The code does not hard-code any of them.

The seeded rule set, *Malaysia statutory rates from June 2026*, is an **unverified draft**:

- It was compiled from secondary sources. The official KWSP, PERKESO and LHDN sites refused connections from the build environment, so none of it was checked against them.
- The SOCSO, EIS and LINDUNG tables are **generated** from the rates and the wage bands. They are not copied from PERKESO's schedules, so some bands may differ from the official ones by a few sen.
- The *Sources and notes* on the rule set say which figures are low-confidence. One example is the EPF rates for permanent residents aged 60 and over.

Payroll can be prepared and checked while the rule set is a draft. **No run can be approved until a payroll approver verifies the rule set.** To verify it:

1. Compare each figure on the rule-set page with the official documents:
   - KWSP: the Third Schedule.
   - PERKESO: the SOCSO, EIS and LINDUNG contribution schedules.
   - LHDN: the MTD computerised calculation specification for the year.
2. Import the official SOCSO, EIS and LINDUNG tables with *Import an official contribution table*. Paste one row per band: the upper wage limit, then the amounts in the order the form shows.
3. Correct anything else in the JSON editor.
4. Click *Mark as verified* and record which documents you used, with their dates.

Any later edit or table import clears the verification. When rates change from a new date, create a new rule set from the latest one with that effective date. Past runs keep a copy of the rules they used.

## Setup

- **Payroll settings** (payroll approvers only):
  - Working days.
  - Unpaid-leave divisor (26 by default).
  - Pay day.
  - Employer numbers for EPF, SOCSO, LHDN (E number) and HRD Corp.
  - HRD Corp registration and levy rate.
  - Whether approved claims are reimbursed through payroll.
  - A note to print on payslips.
- **Public holidays**: add the national and state holidays your business observes. None are assumed. Leave days are counted on working days excluding these holidays.
- **Leave types**: entitlements depend on completed years of service at the end of the leave year. Set them to match your employment contracts and the Employment Act. For prorated types, the year of joining or leaving counts completed months of service (s.60E(1A)). A remaining fraction of half a day or more counts as a full day.
- **Pay items**: earnings, deductions and reliefs. Each one carries:
  - Whether it attracts EPF, SOCSO, EIS and the HRD levy.
  - Its tax treatment: normal, additional or exempt.
  - The ledger account it posts to.

## Employees

Identity, tax, EPF, SOCSO and bank details are encrypted at rest. They are shown only to roles with the `hr.pii` permission, and every reveal is recorded in the audit log.

For correct statutory figures, each employee record needs:

- Residency.
- Date of birth (it drives the age rules for EPF, SOCSO and EIS).
- MTD category and child relief units.
- Statutory flags.

Optionally, it can also hold:

- Monthly zakat.
- Figures from a previous employer in the same year (TP3).
- Recurring allowances and deductions.

Linking an employee to a user login gives that person **My HR**. There they can see leave balances, apply for leave, submit claims, and download their payslips and EA statements once a run is approved.

## Monthly payroll

1. **Prepare** a run for the month. The draft is built from:
   - Active employees, with basic salary prorated for joiners and leavers.
   - Recurring items.
   - Approved unpaid leave, at basic ÷ the divisor per day.
   - Approved claims, if they are reimbursed through payroll.
2. **Review** each employee. Every figure has its step-by-step working shown.
   - Add one-off items: bonus, commission, overtime, arrears, CP38, advance recovery.
   - If LHDN's e-PCB calculator gives a different MTD, enter that figure.
   - Use *Rebuild* to pick up changes to employee records, leave or claims. Manual lines and MTD figures are kept.
3. **Approve** (payroll approvers). Approval is blocked while any of these is true:
   - The rule set is unverified.
   - The rule set was edited after the run was calculated.
   - An earlier month in the same year is still a draft.
   - Any employee's net pay is negative.

   Approval also recalculates the run and stops if any figure has changed since the page was produced. Once approved, an accrual journal is posted at month end, dated to the period:
   - Debit: salaries and employer contributions.
   - Credit: salaries payable and each agency's payable.

   The run's figures are then frozen in the database.
4. **Record the salary payment** from a bank account. Claims paid with salary are marked paid.
5. **Record each statutory payment** as it is made: EPF, SOCSO & LINDUNG, EIS, PCB (with CP38), zakat and the HRD levy. Each one clears its payable.

An approved run can be **voided** (its journal is reversed) only if all of these hold:

- Salaries have not been paid.
- No statutory payment has been recorded against it.
- No later month in the same year has been approved.

After salaries are paid, correct mistakes with arrears or deductions in a later month.

## Documents

- **Payslips**: PDF, per employee.
- **Schedules** (CSV, Excel or PDF), for checking figures and keying them into the agency portals:
  - Payroll summary.
  - EPF, SOCSO & LINDUNG, EIS and PCB/MTD (CP39 data) schedules.
  - HRD Corp levy schedule.
  - Bank payment list.

  They are **not** the portals' upload file formats. Identifiers are masked unless the user has `hr.pii`, and every download is audited.
- **Year end**: EA statement per employee and CP8D data for Form E, from approved and paid runs. Check them against LHDN's current forms before filing.

The ERP does not submit anything to KWSP, PERKESO, LHDN or HRD Corp, and does not produce bank upload files. Those steps remain manual in each portal.

## Permissions

| Permission | Allows |
| --- | --- |
| `hr.view` | Employee list, leave and claims |
| `hr.manage` | Create and edit employees, record leave and claims, set up leave types and holidays |
| `hr.pii` | See and export identity, tax, statutory and bank numbers |
| `hr.approve` | Approve leave and claims (never your own) |
| `payroll.view` | Payroll runs, schedules, payslips, rule sets |
| `payroll.manage` | Prepare and adjust draft runs, edit rule sets and pay items |
| `payroll.approve` | Verify rule sets, approve and void runs, record payments, payroll settings |
| `self.service` | My HR |

Finance gets `hr.view`, `hr.pii`, `payroll.view` and `payroll.manage`. Approving payroll and verifying statutory rules is left to the Director/Business Owner and the Super Administrator.
