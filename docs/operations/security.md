# Security

How the ERP protects sign-in, data and connected accounts, what to set when you host it, and the known limits.
Last reviewed 24 Dec 2026, when every API route and every page was checked for each of the eight roles.

## Before you go live

1. Host it behind HTTPS only (`docs/operations/deployment.md`). The app listens on `127.0.0.1:3000`; nothing else
   should reach it.
2. Generate fresh secrets: `APP_ENCRYPTION_KEY` (`openssl rand -base64 32`) and the database passwords. Keep
   `.env.production` readable by the server's administrator only, and keep a copy of the encryption key offline:
   without it, stored integration credentials and encrypted backups cannot be read.
3. Set `TRUSTED_PROXY_HOPS` to the number of reverse proxies in front of the app (below).
4. Sign in as the Super Administrator, change the password and set up two-factor sign-in.
5. Give each person their own account with the narrowest role that fits (Settings → Users & roles). Deactivate
   accounts on the day someone leaves.
6. Check that the nightly backup and the monthly restore drill run (`docs/operations/backup-restore.md`).

## Sign-in

| Control | Setting |
| --- | --- |
| Password | At least 12 characters; stored as a scrypt hash (N=2^15, r=8, p=1) |
| Account lockout | 5 failed attempts lock the account for 15 minutes |
| Network limit | After 25 failed attempts from one IP address within 15 minutes, that address is refused until the count drops below 25 |
| Two-factor | Authenticator app codes, with one-time recovery codes. Required by default for Super Administrator, Director, Finance Manager and Accountant (Settings → Business rules) |
| Session | 12 hours (`SESSION_TTL_HOURS`), and ended after 2 hours without activity. Changing the password signs out every other device |
| Deactivation | A deactivated user's sessions stop working on their next request |

### The client's IP address

The network limit and the IP addresses in the audit log come from the `X-Forwarded-For` header. A client can put
any address there, so the ERP only trusts the entry added by your own proxy: the one `TRUSTED_PROXY_HOPS` places
from the right.

| In front of the app | `TRUSTED_PROXY_HOPS` |
| --- | --- |
| The bundled Caddy (`--profile https`), or one nginx with `$proxy_add_x_forwarded_for` | 1 (the default) |
| A load balancer, then nginx | 2 |

Set it too low and everyone shares the proxy's address, so the network limit trips for all users at once. Set it
too high and a client can choose its own address again.

## Who can do what

Every API route checks the signed-in user's role before it runs. Actions that need more than viewing, such as
approving or paying, are checked again inside the route. The Auditor can read and export but every change is
refused. Nobody can approve a document they raised. The roles and their permissions are listed under
Settings → Users & roles, and the approval limits under Settings → Business rules.

Requests that change data must come from the ERP's own pages: the server refuses them when the browser's `Origin`
is another site. Session cookies are `HttpOnly`, `SameSite=Lax` and, in production, `Secure`.

Pages send a Content Security Policy, `X-Frame-Options: DENY`, `Strict-Transport-Security`, `nosniff` and a
strict referrer policy.

## Connected accounts and keys

- Shopify, Buffer, SMTP, MyInvois and AI assistant credentials are entered under Settings → Integrations by the
  Super Administrator. They are encrypted with AES-256-GCM using `APP_ENCRYPTION_KEY` and are never sent back to
  the browser. The settings form shows only non-secret fields such as the store domain and client ID.
- No key is built into the browser code. A production build was searched for keys, passwords, database code and
  encryption code, and none was found.
- Shopify webhooks are accepted only with a valid HMAC signature from the connected store.
- The ERP reads from Shopify and Buffer and writes only where a screen says it will. The AI assistant can only
  read, and only the data the user's role allows.

## Records

- The audit log is append-only: a database trigger refuses updates and deletes.
- Posted journal entries cannot be edited or deleted, only reversed (`docs/operations/database-roles.md`).
- The app connects to the database with a login that cannot change the schema or bypass these triggers.

## Reporting a problem

If you suspect an account is compromised: deactivate it, reset its two-factor sign-in, and check
Settings → Audit log for what it did. Then rotate any integration credential it could have seen in the connected
platform itself, and enter the new one in the ERP.

## Known limits

- The Content Security Policy allows inline scripts, which Next.js needs unless every page carries a nonce. A
  nonce-based policy would make an injected script harder to run.
- Request size is checked after the request body is read. The bundled Caddy refuses bodies over 10 MB; set a
  similar limit on any other proxy.
- `npm audit` reports a moderate advisory in `esbuild` inside `drizzle-kit`. It affects only esbuild's development
  server, which the ERP never starts, and drizzle-kit is not part of the production image.
- There are no API tokens for other systems; every request is made by a signed-in person.
- Sign-in limits are kept in the database, so they hold across restarts but not across separate databases.
