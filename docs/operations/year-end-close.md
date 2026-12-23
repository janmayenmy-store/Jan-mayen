# Year-end close

How a financial year is closed in the ERP, and what the close does and does not do.

The ERP keeps **management accounts**. The year-end close allocates the year's profit in those accounts to the
partners. The ERP then prepares a draft income tax computation and a year-end pack of reports for the tax agent.
It does not file anything, and it does not replace the accountant's or tax agent's work on the statutory accounts
and the tax return.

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
- Taxable income is not the accounting profit. The tax computation below starts from the accounting profit, but
  it does not change the allocation made at the close.

## Tax computation

Accounting → Year-end → **Tax computation**. One computation per financial year. The year of assessment (YA) is
the calendar year in which the financial year ends.

The ERP supplies no tax rates of its own. Everything the computation needs is entered and confirmed by a person,
normally on the tax agent's advice, in **Tax settings**:

| Setting | Who | Notes |
| --- | --- | --- |
| Income tax rates for each YA | Finance Manager, Director, Super Administrator | Chargeable income bands, the small value asset limits (per asset and per year) and the source, which is required. The form can start from published figures, each with its source. A rate set used by a final computation cannot be changed. |
| Tax treatment of each income and expense account | Accountant and above | Expenses: deductible, not deductible, or partly deductible (a percentage). Income: taxable or not taxable. Every account with activity in the year needs one. |
| Capital allowance rates for each asset category | Accountant and above | Initial and annual allowance (both or neither, together at most 100%), and an optional cap on qualifying expenditure. |
| Tax values of each asset | Accountant and above | Residual expenditure brought forward, for assets bought before the first computation made in the ERP. Whether the asset is claimed as a small value asset. |

What the ERP adjusts by itself:

- Depreciation and disposal gains or losses posted by the fixed-asset register are reversed; capital allowances
  replace them. Anything else posted to those accounts (a manual journal, say) needs a treatment like any account.
- Tax expense accounts are added back.

The computation, in order:

1. Net profit per the accounts, plus or minus the adjustments above, the account treatments and adjustments
   entered by hand at the business stage, gives the adjusted income (or loss).
2. Add balancing charges. Deduct this year's capital allowances and the unabsorbed ones brought forward, up to the
   income left. The rest is carried forward. This gives statutory income.
3. Deduct business losses brought forward, then add other statutory income entered by hand. This gives aggregate
   income.
4. Deduct this year's business loss and other deductions entered by hand. This gives chargeable income, never
   below zero. The rest of the loss is carried forward.
5. Apply the confirmed bands to work out the tax.

Capital allowances are worked out per asset in the register:

- **Qualifying expenditure** is the cost, up to the category's cap if it has one.
- **Year of purchase:** initial and annual allowance at the category's rates. A small value asset gets 100%
  instead, within the YA's limits. One over a limit gets normal allowances, with a warning.
- **Later years:** annual allowance, up to the residual expenditure left.
- **Year of disposal:** no initial or annual allowance. Instead, a balancing allowance (residual less the disposal
  value), or a balancing charge (disposal value less residual, no more than the allowances claimed). A disposal
  within two years of purchase is flagged for the tax agent.

Amounts brought forward come from the previous year's final computation: residual expenditure, unabsorbed
allowances and losses. The first computation in the ERP takes them from the tax agent's last computation, entered
on the draft.

A computation cannot be finalised while any of these is open:

- an account with activity has no treatment;
- there are no rates for the YA;
- an asset category in use has no allowance rates;
- an asset bought before the year has no residual brought forward;
- it is the first computation and the amounts brought forward are not entered;
- the previous year is not final;
- a later year is already final;
- the financial year is not closed.

Finalising (Finance Manager and above) stores the whole result. The database refuses any change to a final
computation other than reopening it. Reopening is done by a Director or the Super Administrator, with a reason,
and only for the latest final year. The reopened computation stays on record, and a new draft starts from the same
inputs. If the profit in the accounts changes after finalising, the page shows the difference.

Exports: Excel and PDF, with the computation, the capital allowance schedule and a detail sheet per asset. Every
change to rates, treatments, allowance rates, asset values and the draft is in the audit log.

## Year-end pack

Accounting → Year-end → **Year-end pack** (Excel or PDF), also on the tax computation page. One file, as at the
year end, for the tax agent:

- profit and loss, balance sheet and cash flow (with the previous year);
- trial balance;
- statement of changes in equity, and retained earnings by year;
- fixed asset schedule (cost and depreciation brought forward, additions, disposals, carried forward, and a
  comparison with the ledger);
- the tax computation and capital allowances;
- a bank reconciliation for each active bank account;
- stock valuation;
- payables ageing;
- purchase report;
- SST summary;
- the general ledger.

The Excel file starts with a contents sheet. Each report's sheets are numbered "01 …", "02 …". The PDF starts
with a contents page listing the page each report begins on. The pack shows whether the year is closed and whether
the computation is final, so a draft pack cannot be mistaken for the final one. Stock valuation and the purchase
report are left out for a user without access to them.

The fixed asset schedule is also on its own, under Accounting → Fixed assets.

## Tax computation limits

- **Rates.** Only the rates for YA 2023 and 2024 (companies) and the LLP rates from Public Ruling 8/2022 were
  checked against LHDN publications. No LHDN page checked gives rates for YA 2025 or later, so confirm each year's
  rates with the tax agent.
- **Losses and deductions.** Time limits on carrying losses forward are not applied, nor are caps on donations or
  other deductions. Enter those as hand adjustments on the tax agent's advice.
- **Receivables.** Receivables ageing is not in the pack: it is a current view, not one as at a past date. The
  trial balance and general ledger show trade receivables at the year end.
- **Not covered.** Assets on hire purchase, and the restrictions on some motor cars, are not modelled beyond the
  category's cap on qualifying expenditure. Neither is the withdrawal of allowances on early disposal, which is
  only flagged.
