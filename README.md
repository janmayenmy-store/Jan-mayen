# JAN MAYEN ERP

Internal ERP for JAN MAYEN WORKS PLT: sales, orders, products, inventory and warehouses, purchasing and suppliers,
customers, marketing and social analytics, accounting (MYR, SST, e-Invoice), HR and payroll, reports and an AI
business assistant. Shopify stays the storefront; the ERP syncs from it and never overwrites Shopify data unless a
setting explicitly allows it.

Stack: Next.js 16 (App Router), React 19, TypeScript, PostgreSQL 16 (Drizzle ORM), pg-boss background worker.

## Run it on your computer

You need:

- **Node.js 22.12 or newer**: <https://nodejs.org>
- **PostgreSQL 16**: <https://www.postgresql.org/download/>. On Windows the installer includes pgAdmin; on macOS,
  Postgres.app is the simplest.
- **Git**

### 1. Get the code

```bash
git clone https://github.com/janmayenmy-store/Jan-mayen.git
cd Jan-mayen
git checkout claude/laughing-allen-2nb7fg   # the branch the ERP is being built on
npm install
```

### 2. Create the database

In `psql` (or pgAdmin's query tool), connected as the `postgres` superuser:

```sql
CREATE USER janmayen WITH PASSWORD 'choose-a-password';
CREATE DATABASE janmayen_erp OWNER janmayen;
```

### 3. Configure

```bash
cp .env.example .env          # Windows: copy .env.example .env
openssl rand -base64 32       # paste the output as APP_ENCRYPTION_KEY in .env
```

In `.env`, set `DATABASE_URL` to use the password you chose. Keep a safe copy of `APP_ENCRYPTION_KEY`: it
encrypts the integration credentials you save in the app.

### 4. Create the tables, reference data and your login

```bash
npm run db:migrate
npm run db:seed
ADMIN_EMAIL=you@example.com ADMIN_NAME="Your Name" ADMIN_PASSWORD='a-strong-password-12+' npm run db:create-admin
```

On Windows PowerShell, set the three variables first: `$env:ADMIN_EMAIL="you@example.com"` (and so on), then run
`npm run db:create-admin`. You are asked to change the password at first sign-in, then to set up two-factor sign-in
with an authenticator app. If you lose both the phone and the recovery codes, run
`USER_EMAIL=you@example.com npm run db:reset-two-factor` with database access.

### 5. Start

```bash
npm run dev           # the web app → http://localhost:3000
npm run worker:dev    # in a second terminal: scheduled syncs, webhooks queue, reports
```

Sign in at <http://localhost:3000/login>.

### 6. Connect your data

The ERP starts **empty**. It never shows sample or made-up figures. Under **Settings → Integrations**:

| Integration | What you need | Notes |
| --- | --- | --- |
| Shopify | A custom app in Shopify admin (client ID and secret, or an Admin API token) | Then **Settings → Sync → Sync now** (first run imports the catalogue, customers, orders and stock). Webhooks need a public HTTPS address (`APP_URL`), so they work once the ERP is hosted, not on `localhost`. |
| Buffer | A Buffer API key | Follower counts and link clicks that Buffer's API does not provide are imported by CSV under Social Media Analytics. |
| AI assistant | An Anthropic API key | Optional. |
| Email | SMTP host, user and password | Optional: for emailing scheduled reports. |
| LHDN MyInvois | A client ID and secret from registering the ERP in the MyInvois portal, one set for the sandbox and one for production | For submitting e-Invoices. Start in the sandbox. See `docs/operations/einvoicing.md`. |

Courier costs are entered manually. Withholding tax is paid to LHDN in e-WHT and recorded in the ERP
(`docs/operations/withholding-tax.md`).

## Tests

```bash
createdb -O janmayen janmayen_erp_test   # a separate database; tests empty it on every run
npm test
```

## Hosting

For daily use the ERP should run on a server with HTTPS (needed for Shopify webhooks). `docker-compose.yml`
runs PostgreSQL, the app, the background worker, encrypted nightly backups with a monthly restore drill, and an
optional HTTPS proxy. Start with `docs/operations/deployment.md`.

## Documentation

- `docs/hr-payroll.md`: HR and payroll, including the status of the Malaysian statutory rates.
- `docs/operations/deployment.md`: running the ERP on a server with Docker.
- `docs/operations/security.md`: sign-in controls, roles, stored credentials, proxy settings and known limits.
- `docs/operations/backup-restore.md`: backups, restore drills and recovering after a failure.
- `docs/operations/database-roles.md`: database logins and how posted ledger entries are protected.
- `docs/operations/chart-of-accounts.md`: expense codes and categories, and adding a new code.
- `docs/operations/year-end-close.md`: closing a financial year, the draft tax computation and the year-end pack.
- `docs/operations/sst.md`: SST registration, taxable periods and preparing the SST-02 return.
- `docs/operations/einvoicing.md`: LHDN e-Invoices: MyInvois onboarding, submitting, validation and cancelling.
- `docs/operations/withholding-tax.md`: withholding tax on payments to non-residents and paying it to LHDN.
