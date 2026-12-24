# LHDN e-Invoicing (MyInvois)

How the ERP prepares e-Invoices, submits them to LHDN's MyInvois system and follows their validation. The ERP
prepares and submits; LHDN validates. A document is a legal e-Invoice only once MyInvois has validated it in
**production**.

## Before the first document

### 1. Company details

**Settings → Company** and **Settings → LHDN e-Invoice** (Super Administrator):

- TIN, SSM registration no. (the LLP number), SST registration no. (or leave blank if not registered), MSIC code
  and business activity description, phone and email.
- The address in the structure MyInvois needs (line, postcode, city, state, country).
- **Classification for individual order e-Invoices**: 022 Others or 008 e-Commerce. Confirm which with your tax
  agent. Consolidated documents always use 004.
- **Environment**: keep **sandbox** until test documents validate there.

Accounting → e-Invoices shows whether the company details are complete. A document cannot be submitted while
anything LHDN requires is missing.

### 2. MyInvois credentials, one set per environment

The company's MyInvois administrator registers the ERP as an ERP system under the taxpayer's profile in the
MyInvois portal:

| Environment | Portal | API |
| --- | --- | --- |
| Sandbox | `preprod.myinvois.hasil.gov.my` | `preprod-api.myinvois.hasil.gov.my` |
| Production | `myinvois.hasil.gov.my` | `api.myinvois.hasil.gov.my` |

The portal shows a **client ID** and **client secret**. Enter them under **Settings → Integrations → LHDN
MyInvois — sandbox** (or **— production**), as the Super Administrator, and press **Test connection**, which logs in to MyInvois. The secret
is stored encrypted and never shown again; leave it blank when changing other details to keep the stored one.
Sandbox and production credentials are separate: the sandbox ones cannot submit to production.

The server running the ERP must reach the API host of the environment in use over HTTPS.

### 3. Document version

The ERP submits **version 1.0** documents, which MyInvois accepts without a digital signature. Version 1.1 needs
the company's signing certificate, which the ERP does not hold yet. A document prepared as 1.1 is refused at
submission.

## What is prepared

Accounting → e-Invoices → **To prepare** lists what has no e-Invoice yet:

| Source | e-Invoice |
| --- | --- |
| Shopify orders in an ended month whose buyer did not ask for an e-Invoice | One **consolidated invoice** for the month (buyer "General Public", TIN EI00000000010, classification 004), one line per order |
| Refunds in that month on such orders | One **consolidated refund note** for the month, referring to the consolidated invoices of the months the orders were in |
| An order whose buyer asked for an e-Invoice | An **individual invoice**. Record the buyer's TIN and e-Invoice details on the customer first (Customers → the customer → e-Invoice details) |
| A refund on such an order | A **refund note** referring to that invoice, or a **credit note** when no money went back (e.g. store credit) |
| A supplier invoice from a supplier marked for self-billing (e.g. a foreign service provider) | A **self-billed invoice**. Mark the supplier under Suppliers → Edit → e-Invoice |
| A supplier credit note on such an invoice | A **self-billed credit note** |

LHDN's rules require a consolidated e-Invoice within **seven days after the month ends**. Prepare and submit the
month's consolidated documents in the first week of the next month.

Amounts come from the same fields the ledger posts, so each document reconciles with the books. Anything the ERP
does not know is left blank and reported by validation; a document with errors stays a **draft** and cannot be
submitted. Fix the source record (customer, supplier, company settings), then **Prepare again**. A draft can be
discarded; a submitted document never changes (the database refuses it).

## Submitting

Accountant and above (`accounting.manage`):

1. Open a **ready** document and press **Submit to MyInvois**, or use **Submit N ready** on the list.
   Production submissions ask for confirmation.
2. The ERP records exactly what it sent (the document, its SHA-256 hash and the time of issue) before sending.
3. MyInvois answers at once with documents **accepted for validation** (status *Submitted*) or **refused** (status
   *Invalid*, with LHDN's reason).
4. Validation takes seconds to minutes. The worker checks submissions in progress every two minutes; **Check
   status** on a document checks it now.

| Status | Meaning |
| --- | --- |
| Draft | Has validation errors in the ERP; fix and prepare again |
| Ready | Passes the ERP's checks; can be submitted |
| Submitted | Accepted by MyInvois, validation in progress |
| Valid | Validated by LHDN: the document shows its UUID, the validation link and the QR code, and the PDF carries them |
| Invalid | Refused by MyInvois or failed its validation; the reasons are on the document. Fix the source, prepare again and submit again (it gets a new UUID) |
| Rejection requested | The buyer asked to reject it in MyInvois. Agree with the buyer, then cancel it or issue a credit note |
| Cancelled | Cancelled in MyInvois, from the ERP or in the portal |

A credit, debit or refund note can be submitted only once the document it refers to is valid in the same
environment.

If MyInvois rate-limits a submission (HTTP 429), the document stays ready and the message says when to try again.
MyInvois refuses the same submission sent again within ten minutes as a duplicate; the message says when to try
again.

## Cancelling

A valid document can be cancelled within **72 hours** of validation (Finance Manager and above,
`accounting.lock`), with a reason. After 72 hours, issue a credit note or refund note instead. MyInvois refuses to
cancel a document that a valid note refers to: cancel the note first.

Cancellations made directly in the MyInvois portal are picked up by the hourly check of documents validated in the
last 73 hours.

## The printed document

**PDF** on a document gives the visual e-Invoice: issuer and buyer, lines, totals, UUID, issue and validation
times and, once valid, the QR code and validation link. Before validation it is marked "NOT YET VALIDATED BY LHDN".

## Moving from sandbox to production

1. Submit test documents of each kind you use in the sandbox and check they reach *Valid*.
2. Have your tax agent review the classification codes and a sample of documents.
3. Enter the production credentials, test the connection, then switch **Settings → LHDN e-Invoice →
   Environment** to production.

Sandbox documents stay in the ERP marked as sandbox and are never used as the original for a production note.

## Not covered

- Version 1.1 documents (digital signature).
- Buyer-side features: validating e-Invoices received from suppliers, or rejecting them.
- Self-billed documents for anything other than supplier invoices and their credit notes.
- Import and export declarations; only what the ERP records on orders and supplier invoices is sent.

Confirm with your tax agent: classification 022 or 008 for individual orders, consolidated refund notes, gift
cards, and which suppliers need self-billed e-Invoices.
