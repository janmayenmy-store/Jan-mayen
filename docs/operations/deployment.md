# Deploying JAN MAYEN ERP

The ERP runs as a small set of Docker containers on one server. `docker-compose.yml` defines them:

| Service   | What it does                                                                                     |
|-----------|--------------------------------------------------------------------------------------------------|
| `db`      | PostgreSQL 16. On first start it creates the database and its two logins (see [database roles](database-roles.md)). Not published to the network. |
| `migrate` | Runs once on every start: applies database migrations and grants the app login its privileges, then exits. The app and worker wait for it. |
| `app`     | The web application, on `127.0.0.1:3000` (reachable only from the server itself; put HTTPS in front). |
| `worker`  | Background jobs: Shopify and Buffer sync, nightly maintenance, posting Shopify stock changes to the ledger. |
| `ops`     | Encrypted nightly backups and the monthly restore drill (see [backup and restore](backup-restore.md)). |
| `proxy`   | Optional (`--profile https`): Caddy, which obtains and renews an HTTPS certificate automatically. |

## What you need

- A Linux server (Ubuntu 22.04/24.04 or similar) with at least 2 vCPU, 4 GB RAM and 40 GB disk. Building the
  image needs about 2 GB of memory; running needs about 1 GB.
- Docker Engine 24+ with the Compose plugin (`docker compose version`).
- A domain or sub-domain (for example `erp.yourbrand.my`) pointing at the server. Shopify webhooks need a
  public HTTPS address.
- Ports 80 and 443 open if you use the bundled HTTPS proxy. Nothing else needs to be open.

## First deployment

```bash
git clone <your repository URL> jan-mayen && cd jan-mayen
cp deploy/env.example .env.production
chmod 600 .env.production
```

Fill in every value in `.env.production`. Generate the passwords and keys on the server:

```bash
openssl rand -hex 24      # POSTGRES_SUPERUSER_PASSWORD, DB_OWNER_PASSWORD, DB_APP_PASSWORD, BACKUP_PASSPHRASE
openssl rand -base64 32   # APP_ENCRYPTION_KEY
```

Use letters and digits only for the database passwords (the hex output above), because they go into connection
URLs. Save `APP_ENCRYPTION_KEY` and `BACKUP_PASSPHRASE` in a password manager as well. Without the passphrase
the backups cannot be read, and without the key, saved integration credentials cannot be decrypted.

Start everything, then load the reference data (chart of accounts, tax codes, payroll items) and create your login:

```bash
docker compose --env-file .env.production --profile https up -d --build
docker compose --env-file .env.production run --rm migrate node dist/scripts/seed.mjs
docker compose --env-file .env.production run --rm \
  -e ADMIN_EMAIL=you@example.com -e ADMIN_NAME="Your Name" -e ADMIN_PASSWORD='a-strong-password-12+' \
  migrate node dist/scripts/create-admin.mjs
```

Leave out `--profile https` if the server already has a reverse proxy (nginx, Traefik, a load balancer). Point
that proxy at `http://127.0.0.1:3000` and make sure it passes `Host` and appends to `X-Forwarded-For`. With more
than one proxy in front (a load balancer, then nginx), set `TRUSTED_PROXY_HOPS` to the number of proxies, and limit
request bodies to about 10 MB there (`docs/operations/security.md`).

Open `APP_URL`, sign in, change the password when asked, then set up two-factor sign-in with an authenticator app
(required by default for the Super Administrator, Directors, Finance Managers and Accountants; change the list under
**Settings → Business rules → Sign-in security**). Save the ten recovery codes somewhere safe. Then connect Shopify,
Buffer, the AI assistant and email under **Settings → Integrations**. Those credentials are stored encrypted in the
database, never in files.

### If someone loses their phone and their recovery codes

The Super Administrator resets it under **Settings → Users & roles → Reset two-factor** (check who is asking first,
in person or by calling a number you already know). If the Super Administrator is the one locked out and there is no
second one, reset it on the server; the user is signed out and sets it up again at the next sign-in, and the reset
is written to the audit log:

```bash
docker compose --env-file .env.production run --rm -e USER_EMAIL=you@example.com migrate node dist/scripts/reset-two-factor.mjs
```

## Checking that it is healthy

```bash
docker compose --env-file .env.production ps -a         # app "healthy"; migrate "exited (0)"
curl -s http://127.0.0.1:3000/api/health                 # {"status":"ok",...}
docker compose --env-file .env.production logs -f worker
docker compose --env-file .env.production logs ops      # "[backup] wrote ..." after each backup
```

The reconciliation screen (**Accounting → Reconciliation**) shows whether receivables, payables and inventory
agree with the ledger. Check it after each month-end.

## Updating

```bash
git pull
docker compose --env-file .env.production --profile https up -d --build
```

`migrate` runs before the new app starts, applying any new migrations in order (each runs once). Take a
manual backup first (see [backup and restore](backup-restore.md)) if an update mentions database changes.

## Where things are

| Item                    | Location                                                  |
|-------------------------|-----------------------------------------------------------|
| Database files          | Docker volume `janmayen-erp_pgdata`                       |
| Backups and drill reports | `./backups` on the server (`BACKUP_HOST_DIR`)           |
| HTTPS certificates      | Docker volume `janmayen-erp_caddy-data`                   |
| Secrets                 | `.env.production` (keep it off git; it is in `.gitignore`) |

## Building where Docker Hub is limited

The images start from the official `node:22-bookworm-slim` and `postgres:16-bookworm` images. If Docker Hub
refuses anonymous pulls (HTTP 429), sign in with `docker login` or build from a mirror of the same images:

```bash
docker compose --env-file .env.production build \
  --build-arg NODE_IMAGE=<mirror>/node:22-bookworm-slim --build-arg PG_IMAGE=<mirror>/postgres:16-bookworm
```

The `ops` image must have timezone data. The build fails on purpose if `Asia/Kuala_Lumpur` is missing, because
backups would otherwise run at UTC times.

## Security notes

- The app container runs as an unprivileged user. The database is reachable only inside the Compose network.
- The web app and worker connect with the restricted app login, which cannot change the schema, switch off
  triggers or edit posted journal entries. See [database roles](database-roles.md).
- Keep the server patched (`unattended-upgrades` on Ubuntu) and allow SSH by key only.
- Image builds contain no secrets. All configuration is read when the containers start.

## How this was tested

Before release, the `app` and `ops` targets of the Dockerfile were built and run against PostgreSQL 16:
migrations, seeding, admin creation, sign-in, the health check, the worker, backups, restore drills, a full
recovery restore and the backup schedule. That environment could not pull the official base images (Docker Hub
rate limit), so the test used equivalent Ubuntu 24.04 base images. A full `docker compose up` with the official
`postgres` image, including its first-start init script, has not been run yet. Do that on the first deployment
and confirm the `ps -a` and health checks above.
