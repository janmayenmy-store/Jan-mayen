# Expense codes and categories

The expense side of the chart of accounts follows the business's own list, in eight headings:

| Heading | Codes | Examples |
|---|---|---|
| 5000 – Cost of sales | 5010–5050 | Purchases / raw materials, Direct labour, Freight and import duty, Subcontractors, Packaging |
| 6000 – Staff costs | 6010–6095 | Salaries and wages, EPF (employer), SOCSO and EIS (employer), HRD levy, Training |
| 6100 – Premises | 6110–6150 | Rent, Electricity and water, Quit rent and assessment |
| 6200 – Office and IT | 6210–6250 | Stationery and printing, Software subscriptions, Postage and courier |
| 6300 – Travel and vehicles | 6310–6360 | Flights and transport, Mileage claims, Fuel, toll and parking |
| 6400 – Sales and marketing | 6410–6450 | Advertising, Events and exhibitions, Client entertainment, Gifts and samples |
| 6500 – Professional and compliance | 6510–6560 | Audit and accounting, Tax agent, Legal, Company secretary |
| 6600 – Finance and other | 6610–6690 | Bank charges, Loan interest, Depreciation, Bad debts, Miscellaneous |

The headings are groupings on screen. They are not accounts that take postings, except 5000.

## Accounts the ERP adds to the list

Automatic postings need a few accounts that the list does not have. They sit at free codes inside the headings:

| Code | Account | Posted by |
|---|---|---|
| 5000 | Cost of sales | Orders, at the average cost of the stock sold |
| 5060 | Inventory shrinkage and write-offs | Stock counts and write-offs |
| 5070 | Purchase return cost variance | Returns to suppliers |
| 6615 | Payment gateway fees | Shopify payouts |
| 7000 | Tax expense | Year-end tax |

Some accounts in the list are also used automatically, so their code and statement group are fixed:

| Code | Posted by |
|---|---|
| 6010, 6020, 6030 | Payroll earnings (basic and arrears; overtime and allowances; bonus and commission) |
| 6040, 6050, 6060 | The employer's EPF; its SOCSO and EIS; the HRD levy |
| 6240 | Delivery costs of customer orders |
| 6440 | Stock given away as samples or gifts |
| 6610 | Bank charges booked from bank statements |
| 6640 | The fixed-asset register's depreciation run |
| 6690 | Pay items marked as reimbursements |

These show a **System** badge under **Accounting → Chart of accounts**. You can rename them, but you can't deactivate them. Every other account can be renamed, moved to another statement group, or deactivated once its balance is nil.

5010 Purchases / raw materials is for materials used up straight away. Stock for sale is bought through **Purchasing**: purchase order, then goods received, then supplier invoice. It goes into inventory and reaches 5000 only when it sells. Expensing stock here as well would count it twice. Automatic exchange differences go to 4910 and 4930; 6630 Foreign exchange loss is for manual entries.

## Adding a code

Go to **Accounting → Expense categories → Add a category** (Accountant, Finance Manager, Director or Super Administrator):

- **A code that is not in the chart yet** (for example 6260) creates the account and the category together. Codes 5000–5999 become cost of sales. Codes 6000–6999 become operating expenses, or marketing if **Marketing spend** is ticked.
- **A code that already exists** adds another category posting to that account, for example "Grab rides" on 6310.

Use the range of the heading the cost belongs to, so it is grouped with similar costs. 7000s and accounts outside the expense range are added under **Chart of accounts**.

## Marketing spend

ROAS, CPA and the marketing line of the P&L read the ledger by account, so marketing spend follows the account's statement group, not the category. 6410, 6420 and 6440 are in the Marketing group. To count another account as marketing, change its statement group under **Chart of accounts**. Its categories follow.

## Deactivating

Deactivating a category removes it from the expense and claim forms, and it can no longer be used. Expenses and claims already recorded keep it. To stop using an account altogether, deactivate its categories, move any balance with a journal, then deactivate the account under **Chart of accounts**.

## Upgrading a database that used the earlier codes

Migration `0021_expense_chart` re-codes the earlier expense accounts in place, so postings and links move with them. For example, 6600 Rental becomes 6110 Rent, 6800 Bank charges becomes 6610 and 6900 Depreciation becomes 6640. An earlier account with no counterpart in the new list is handled as follows:
- If nothing refers to it, it is deleted.
- Otherwise it is kept under a free 69xx code, with "(was nnnn)" after its name.

After migrating, run the reference-data seed once to add the rest of the new accounts and categories:

```bash
npm run db:migrate && npm run db:seed                                   # on a computer
docker compose --env-file .env.production run --rm migrate node dist/scripts/seed.mjs   # with Docker
```
