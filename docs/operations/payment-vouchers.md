# Payment vouchers

Every payment out of the business has a payment voucher (PV) in **Accounting → Payables & receivables → Payment vouchers**. The voucher, its documents and its approval record are kept in the ERP; nothing is printed or signed.

## The flow (supplier and expense payments)

1. **Prepare.** Accounting → Payment vouchers → New payment voucher, or *Prepare voucher* on Payments due. Attach the supplier's invoice, quotation or receipt (PDF, JPG or PNG, up to 10 MB each; a phone photo is fine). Nothing is posted.
2. **Submit.** The voucher is locked. People who can approve it get a notification, and an email if SMTP is set up.
3. **Approve or reject.** Approvers must be someone other than the preparer, the amount must be within their limit (Finance Manager up to the limit in Settings → Rules; Director and Super Administrator have no limit), and by default they must have two-factor sign-in turned on. A rejected voucher goes back to the preparer with the reason. Approval posts nothing.
4. **Pay at the bank.** Make the transfer in online banking as usual.
5. **Mark as paid.** The approver or a nominated payer enters the paid date and the bank's transfer reference, and can attach the bank's confirmation. The preparer can never mark their own voucher paid. **This is when the payment posts** (Dr payable or expense, Cr bank), on the paid date.
6. **Reconcile.** When the bank statement line is matched in Accounting → Reconciliation, the voucher shows *Reconciled*.

A voucher can be cancelled before it is paid. A paid voucher is reversed with *Void payment*, which reverses the posting and marks the voucher void.

## Payments recorded elsewhere

Salaries and statutory payments (Payroll), staff claims (HR), withholding tax (Tax) and expenses below the petty-cash limit are approved where they arise. When they are paid they get a voucher marked *Recorded directly*, so the register lists every payment. Reversing one of these payments voids its voucher.

Paid expenses from the petty-cash limit (RM 200 by default) are saved as a draft voucher instead of being posted.

Payments made before vouchers were introduced got a *Recorded directly* voucher when the database was upgraded.

## Settings (Settings → Rules → Approvals)

| Setting | Default |
|---|---|
| Payment vouchers need a second person's approval, from (RM) | on, from RM 0 |
| Petty-cash limit | RM 200 |
| A supporting document is required before submitting | on |
| Approvers must have two-factor sign-in on | on |
| Roles, besides approvers, who may mark vouchers paid | none |

Below the approval threshold, a submitted voucher is approved at once and the preparer marks it paid.

## Before using it for real payments

1. Users and roles: at least one preparer (Accountant) and one approver (Finance Manager or Director) who are different people.
2. Approvers turn on two-factor sign-in (their name at the bottom of the menu → Password → Two-factor sign-in, or /account/two-factor).
3. Check the approval threshold, the Finance Manager limit and the petty-cash limit.
4. Add bank details to each supplier, so they appear on the voucher.
5. Make one small real payment end to end and check the posting, the PDF and the reconciliation.
6. From then on, pay suppliers and bills only through vouchers.
