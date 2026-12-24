# Withholding tax

How the ERP deducts withholding tax from payments to non-residents and records paying it to LHDN. The ERP keeps
the record and the deadlines; payment is made in LHDN's e-WHT service (MyTax), and the CP37 forms are completed
there.

## Codes

Accounting → **Withholding tax** → **Add or change a code** (Finance Manager, Director or Super Administrator).

Each code holds a rate, the section of the Income Tax Act 1967, what the rate applies to, the LHDN form it is
paid on, and the source of the rate. Saving records who confirmed it and when. Five presets fill the form from
LHDN's published documents (Cukai Pegangan (2023) and the PIN 1/2024 notes on forms CP37 and CP37A):

| Preset | Payment | Section | Rate | Applies to | Form |
| --- | --- | --- | --- | --- | --- |
| 107A-10 | Contract payment to a non-resident contractor: contractor's tax | 107A(1)(a) | 10% | Service portion | CP37A |
| 107A-3 | Contract payment to a non-resident contractor: employees' tax | 107A(1)(b) | 3% | Service portion | CP37A |
| 109-INT | Interest to a non-resident | 109 | 15% | Whole amount | CP37 |
| 109-ROY | Royalty to a non-resident | 109 | 10% | Whole amount | CP37 |
| 109B | Special classes of income to a non-resident (advice, assistance, services, rent for movable property) | 109B | 10% | Services performed in Malaysia | CP37D |

Check each preset with your tax agent before saving it. Section 109F (other gains or profits) and section 107D
(payments to agents and dealers) are not preset because their rate and form could not be confirmed from LHDN
sources; add them as codes only with your tax agent's advice.

A code no longer in use can be switched off; invoices already entered keep the rate they were entered with.

## On a supplier invoice

1. Optionally give the supplier a **usual withholding tax** code (Suppliers → Edit → Withholding tax). It is
   suggested on each new invoice from the supplier. A draft invoice from a supplier outside Malaysia shows a
   reminder to consider withholding tax.
2. On the **draft** invoice, under **Withholding tax**, choose the code and the amount it applies to (in RM). For
   section 107A and 109B, that is the part for services performed in Malaysia, not the whole invoice.
3. A rate different from the code's (for example a lower rate under a double tax agreement) needs a reason, such as
   the agreement and that the supplier's certificate of residence is on file.
4. **Post** the invoice. The tax is deducted from what the supplier is owed: Dr 2000 Trade Payables,
   Cr 2390 Withholding Tax Payable. The supplier is then paid the rest.

The tax is due to LHDN **one month after the invoice date**, which the ERP treats as the date the amount is
credited to the supplier. If you pay a supplier before posting their invoice, or the invoice is credited on a
different date, confirm the date with your tax agent.

Once the invoice is posted, its withholding tax cannot be changed: void the invoice and enter it again (an
invoice whose tax has been paid to LHDN cannot be voided until that payment is voided).

## Paying LHDN

Accounting → Withholding tax → **Owed to LHDN** lists every amount withheld and not yet paid, by form, with its
deadline. Items past the deadline are marked late; LHDN adds a 10% increase on late payments. The ERP flags the
increase but does not post it: record it as an expense when LHDN imposes it.

1. Export the list (**Excel** or **PDF**): one sheet per form with each payee's name, country, TIN, invoice,
   date paid or credited, amount subject to tax, rate and tax. These are the details the CP37 forms ask for.
2. Pay in e-WHT (MyTax), one form at a time.
3. Under **Record a payment to LHDN**, choose the form, tick the items paid, and enter the date, the bank account
   and LHDN's reference. This posts Dr 2390, Cr the bank account.

A payment recorded in error can be voided with a reason (unless it is matched to a bank statement line); its items
are owed again. **Details** on a payment exports what it covered.

## Checks

- 2390 Withholding Tax Payable equals the total of **Owed to LHDN**.
- Accounts payable still agrees with the ledger: the withheld amount counts as settled on the invoice.

## Not covered

- Gross-up, where the business bears the tax instead of deducting it from the payee.
- Withholding on payments other than supplier invoices (for example a payment made without an invoice).
- Filing: the CP37 forms are completed and payment is made in e-WHT.

Sources: [LHDN withholding tax forms](https://www.hasil.gov.my/en/forms/download-forms/download-form-withholding-tax/),
[CP37A notes (PIN 1/2024)](https://www.hasil.gov.my/wp-content/uploads/cp37a-pin-1_2024.pdf),
[CP37 notes (PIN 1/2024)](https://www.hasil.gov.my/wp-content/uploads/cp37-pin-1_2024.pdf),
[Cukai Pegangan (2023)](https://www.hasil.gov.my/wp-content/uploads/2023_Cukai-Pegangan-_-Lembaga-Hasil-Dalam-Negeri-Malaysia.pdf),
[LHDN: withholding tax legislation](https://www.hasil.gov.my/en/legislation/withholding-tax/).
