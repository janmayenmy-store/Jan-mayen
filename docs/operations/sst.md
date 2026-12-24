# SST and the SST-02 return

How the ERP prepares the Sales Tax / Service Tax return (SST-02) for the Royal Malaysian Customs Department. The
ERP fills the items it can from its records and lays the return out by the form's items; the return is filed and
paid in **MySST**. The ERP does not file anything.

## Set up

Settings → **Business rules** → Accounting (Super Administrator):

- **SST-registered**: on once Customs has registered the business.
- **Registered for**: sales tax, service tax, or both. The SST-02 is filed separately for each, so a business
  registered for both prepares two returns per period.
- **SST registration effective from**: the date on the registration. The first taxable period starts on it.
- **Financial year starts in month**: taxable periods follow the financial year (below).

Settings → **Company** → SST registration no. is printed on the return.

## Taxable periods and due dates

As set out on MySST's "Filing Tax Returns" page:

- A return is filed every **two months**, whether or not there is tax to pay.
- Periods end in an **odd month** when the financial year ends in an odd month, and in an **even month** when it
  ends in an even month. With a financial year ending in December: January–February, March–April, and so on.
- The first period runs from the registration date to the end of the first such month.
- The return and payment are due by the **last day of the month after** the period ends.

Accounting → **SST** → **SST-02 return** lists the periods since registration, marks the one in progress, and
shows each period's due date.

## What the ERP fills

From Shopify, for orders placed in the period (excluding test and excluded orders):

| Item | From |
| --- | --- |
| 1) to 4) | Return type, SST registration no., the company's legal name, the taxable period and its due date |
| Part B1 (6) and (8) or (10) | One line per Shopify tax line and rate, with the value of the goods or services it was charged on |
| 11(a) 5%, 11(b) 10% | Sales tax return: the value of order lines, and shipping where shipping was taxed, charged at each rate (excluding tax). The tax is that value at the rate, as the form computes it; the tax Shopify charged is shown beside it |
| 11(c) 6%, 11(d) 8% | Service tax return: as above |
| 12 | 11(a) + 11(b), or 11(c) + 11(d) + 11(e) |
| 13(a) | Tax refunded on Shopify refunds made in the period, on orders charged at this return's rates. Confirm a credit note was issued for each refund; type a different figure if not |
| 14 | (12) − (13a) − (13b) − (13c) − (13A), as printed on the form |
| 16 | (14) + (15) |

An order the ERP cannot place on one line of the form is **left out of the figures and listed for review**: an
order charged at more than one rate (its value cannot be split by rate), at a rate that is not on the form, or at
a rate for a tax the business is not registered for. Decide with your tax agent where each belongs.

## What the preparer enters

On the worksheet, which recalculates the totals as you type: 11(e) number of credit or charge cards (Item 1,
Group H, at RM 25 each), 13(b) sales tax deduction, 13(c) service tax deduction, 13(d) bad debt relief, 13A
adjustment under sales tax deduction, and 15 the penalty rate if the return or payment is late.

The 2025 form lists 13(d) but does not include it in item 14's formula. The ERP follows the form as printed;
check with your tax agent how bad debt relief is claimed.

Not tracked by the ERP, and completed in MySST:

- Part B1 (7) Customs tariff code or service type code, and (9) goods for own use or disposed of, or free services.
- Part C: goods under Schedule 2, Sales Tax Order (Tax Rate) 2018, at specific rates.
- Part D: exports and sales to special or designated areas, exempt sales under the Sales Tax (Person Exempted From
  Payment of Sales Tax) Order 2018, exempt and non-taxable services, sales exempted under subsection 35(3) or
  section 61A.
- Part E: purchases under Schedule C.
- Part F: the declaration.

The form asks for 0 where there is nothing to declare.

**Export SST-02** (Excel or PDF) gives the return item by item, with the source of each figure, what was entered,
the orders left out and the items not filled. Use it to complete MySST and keep it with the return.

## Not covered

- Recording the SST payment: post it as a journal (Dr 2200 SST Payable, Cr the bank account) after paying in MySST.
- Penalties: the ERP does not calculate late-payment penalties; enter the rate Customs applies.
- Sales tax on goods the business manufactures that are not sold through Shopify, imports, and Schedule 2 goods.
- Weekend and public holiday adjustments to the due date.

Source: Royal Malaysian Customs Department, form SST-02 as amended in 2025 (27.8.2025) and the MySST "Filing Tax
Returns" page, [mysst.customs.gov.my](https://mysst.customs.gov.my/filing-text-returns/).
