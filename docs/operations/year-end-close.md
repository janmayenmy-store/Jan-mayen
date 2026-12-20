# Year-end close

How a financial year is closed in the ERP, and what the close does and does not do.

The ERP keeps **management accounts**. The year-end close allocates the year's profit in those accounts to the
partners. It does not file anything, and it does not replace the accountant's or tax agent's work on the
statutory accounts and the tax computation.

## Set up the partners first

Accounting → Year-end → **Partners and ratios** (Finance Manager, Director or Super Administrator).

- Add each partner with the profit-sharing ratio from the LLP agreement (percent, up to two decimals).
- The ERP creates two equity accounts per partner: a capital account (3001, 3002 …) and a current account
  (3301, 3302 …).
- Capital already recorded in 3000 Partners' Capital stays there. To show it per partner, move it to each
  partner's capital account with a manual journal.
- Record a partner's drawings against their current account (Dr 33xx, Cr bank) to see drawings per partner.
  Drawings posted to 3100 are shown for the partnership as a whole.
- Active partners' shares must add up to exactly 100% before a year can be closed. A partner who leaves is marked
  inactive and no longer shares profit; their accounts and history stay.

## Before closing

Accounting → Year-end shows each financial year and the checks for the one selected.

Must be fixed before the close:

| Check | Why |
| --- | --- |
| The year has ended | A year is closed only after its last day. |
| Earlier years are closed | Every earlier year with income or expenses is closed first, oldest first. |
| Partners' shares add up to 100% | The allocation needs a complete ratio. |
| Shopify orders are posted | Unposted orders would leave sales and profit incomplete. |
| No approval requests dated in the year are pending | Approve or reject them; otherwise they would post after the year is locked. |
| The period lock is before the year end | The allocation is dated the year end; the close moves the lock to the year end itself. |

Worth a look, but they do not stop the close: draft payroll runs for months in the year, months with fixed assets
in use but no depreciation run, unreconciled bank statement lines in the year, and pending void requests.

## What the close does

In one database transaction:

1. Works out the year's net profit (or loss) from the income and expense accounts.
2. Splits it by the active partners' ratios. Each share is rounded down to the sen; the remainder (a few sen at
   most) goes to the partner with the largest share, the earlier name on a tie.
3. Posts one entry dated the last day of the year, source "Year-end close":
   - profit: Dr 3200 Retained Earnings, Cr each partner's current account;
   - loss: Cr 3200, Dr each current account;
   - no entry when the profit is exactly zero.
4. Records the close: profit, each partner's share and amount, the entry, and the lock date it replaced.
5. Locks the period to the year end.
6. Writes the audit log entry `accounting.year_end.close`.

The income and expense accounts are not zeroed. Reports start them at zero in each financial year, so no closing
entries are needed for that.

## After the close

- Nothing can be posted into the closed year. The database refuses entries dated on or before the lock date.
- The lock date cannot be moved back before the end of the latest closed year, and the financial year start month
  cannot be changed once any year is closed.
- The close record cannot be changed or deleted, by the application or directly in the database.
- Balance sheet equity shows retained earnings brought forward, the profit for the year, and the profit allocated
  to partners. The cash flow statement leaves the allocation out, since no cash moves.
- Accounting → Equity shows the statement of changes in equity (capital, partners' current accounts, drawings,
  retained earnings, other equity) with a per-partner table, and retained earnings by year. Both export to PDF,
  Excel and CSV, and are in Reports → Library.

## Reports as at the year end

Run these as at the last day of the year once the checks pass, before or after the close. Each one is worked out
from document dates, so it can be re-run later for any past date and gives the same answer, unless something dated
on or before that day was posted or voided since.

| Report | Where | What it agrees to |
| --- | --- | --- |
| Bank reconciliation statement | Accounting → Bank → an account → Reconciliation statement | Statement balance + deposits in transit − unpresented payments = ledger balance ± statement items not yet booked. The statement balance comes from the imported running balance, or is typed in from the bank statement. |
| Stock valuation | Inventory → Valuation | Units from the movement history, each at the unit cost in force at that date, against 1200 Inventory. Units with no cost recorded at the date are listed as not valued, never estimated. |
| Payables ageing | Accounting → Payables | Supplier invoices still owed, less payments and credit notes applied by the date, by days past due; each supplier against its 2000 balance. |
| Purchase report | Purchasing → Purchase report | Posted supplier invoices and credit notes by supplier, and goods received by product, for the year. |
| SST summary | Accounting → SST & e-Invoice → Export SST | Tax charged by Shopify on orders in the period, less tax refunded in it. |

All of them export to PDF, Excel and CSV, and are listed in Reports → Library for the chosen period.

What the differences mean:

- **Stock valuation against 1200.** Stock found or counted with no cost, Shopify stock differences not yet
  posted, and receipts posted out of date order. The weighted-average cost is recalculated in the order receipts
  are posted, and each change takes effect from the receipt's date. A receipt posted after a later-dated one
  values the dates in between at the later receipt's cost. Cost history starts with this release; earlier dates
  show as not valued.
- **Payables ageing against 2000.** Month-end exchange revaluation (it adjusts the ledger, not the invoices) and
  manual journals to 2000.
- **Bank reconciliation.** Statement lines marked as excluded are not reconciling items. They are counted
  separately on the statement, so a difference that equals them means one should not have been excluded.

## Reopening a year

Only a Director or the Super Administrator can reopen, with a reason, and only the latest closed year.

Reopening moves the lock back to where it was before the close, reverses the allocation entry (dated the same
year end), and marks the close as reopened with who, when and why. The original close stays in the history.
Post the corrections, then close the year again. The new close posts a fresh allocation.

## Limits

- The year-end close is not routed through approval requests. It is limited to the Finance Manager, Director and
  Super Administrator, and it is audited.
- If a partner's ratio changed part-way through a year, the close uses the ratio held on the day of the close.
  Adjust it with a manual journal between the partners' current accounts: either date it in the next year, or
  reopen the year, post it dated the year end and close the year again. The journal is not income or expense, so
  the second close allocates the same profit and the adjustment stays.
- Taxable income is not the accounting profit. The tax agent's computation (add-backs, capital allowances) is
  separate from the allocation made here.
