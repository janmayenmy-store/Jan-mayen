# Database logins and ledger protection

Posted accounting records must not change. Corrections are made with new entries, such as reversals and
adjustments, so the history stays intact. The ERP enforces this in two layers.

## Layer 1: rules in the database (always on)

Migration `0006_ledger_integrity_phase0.sql` and earlier migrations install triggers. They apply to every login,
including a database administrator using `psql`:

| Rule | Trigger |
|------|---------|
| A journal entry is created as posted, and its date, number, status, source and amounts can never be edited or deleted. The only change allowed is clearing the "created by" user link. | `journal_entries_immutable` |
| Journal lines can be added only in the same transaction that creates their entry, and can never be edited or deleted. | `journal_lines_immutable` |
| Every entry's lines balance (debits = credits). | `journal_lines_balanced` |
| No entry can be dated in a locked period. | `journal_entries_period_lock` |
| Control accounts (1100 receivables, 1200 inventory, 2000 payables, 2100 goods received not invoiced) accept only postings from their own documents. Manual journals to 2000/1100 must name the supplier/customer, and 1200/2100 cannot be journalled at all. | `journal_lines_control_accounts` |
| The audit log can only be added to. | `audit_logs_append_only` |

There is no setting or session variable that switches these off. The earlier "maintenance bypass" was removed.

## Layer 2: separate logins

Only the owner of a table can switch off its triggers. The running ERP therefore does not connect as the owner:

| Login | Used by | Can |
|-------|---------|-----|
| `postgres` (superuser) | The `db` container's first-start script only | Everything. Not used by the ERP. |
| `janmayen_owner` | `migrate`, `ops` (backups, restore drills) | Owns the database and every table. Runs migrations. May create scratch databases for drills (CREATEDB). Not a superuser. |
| `janmayen_app` | `app`, `worker` | Read and write business data. Only **insert** into `journal_entries`, `journal_lines`, `audit_logs` and `variant_cost_history`. Cannot create or alter tables, truncate, add or switch off triggers, or read the migration history. |

With Docker, `scripts/db/init-roles.sh` creates both ERP logins on the database's first start, and `migrate`
grants the app login its privileges after every migration. Nothing needs to be done by hand.

Keep the owner password in `.env.production` only. Do not give it to staff or use it in reporting tools. A
read-only reporting login can be added later in the same way as the app login.

## Without Docker

1. Create the database owned by a non-superuser owner login, as `init-roles.sh` does.
2. As an administrator, create the app login:
   ```bash
   psql "$ADMIN_DATABASE_URL" -v app_role=janmayen_app -v app_password='…' -v owner=janmayen_owner \
        -f scripts/db/create-app-role.sql
   ```
3. Run migrations as the owner, telling them which login to grant:
   ```bash
   MIGRATION_DATABASE_URL=postgresql://janmayen_owner:…@host/janmayen_erp DATABASE_APP_ROLE=janmayen_app npm run db:migrate
   ```
4. Run the app and worker with `DATABASE_URL` set to the app login.

For local development a single login (`DATABASE_URL` only) is fine. The layer 1 rules still apply, but the
owner could switch them off.

## Tests

`tests/integration/phase0-integrity.test.ts` checks the layer 1 rules (audit probes 7–10). With
`TEST_APP_DATABASE_URL` set to an app login on the test database, it also checks that the app login cannot
switch off triggers, truncate, change the schema, or edit posted entries.
