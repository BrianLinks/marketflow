# Security policy

MarketFlow is a local, simulated-payments project. It never handles real card data and no money moves.

## Reporting a vulnerability

Please **do not open a public issue**. Open a private security advisory on the repository, or email the maintainer. Expect a first reply within 7 days. Include what you found, how to reproduce it, and what you think the impact is.

## Supported versions

Only the latest 1.x release receives fixes.

## What is protected

- **Authentication.** Passwords are hashed with scrypt and a per-password salt. Sign-in answers the same way for a wrong password and an unknown email, and is rate-limited.
- **Authorisation.** Every route declares who may call it (anyone, any signed-in user, or specific roles), and a test fails if a route does not. Shoppers can only see and change their own orders; a request for someone else's order looks exactly like a request for one that does not exist.
- **Input.** Every request body and query is checked against a strict schema, and unknown fields are refused. All database values are bound as parameters; search text is never put into SQL.
- **Accounting integrity.** Money is whole cents; stock, prices, the journal and the activity log are append-only, and the database refuses to change or remove activity-log entries.
- **Safe repetition.** Changes that matter require an idempotency key, so a retry cannot spend, ship or refund twice.
- **The dashboard.** It is served with a content-security policy (scripts and styles only from the same site, no framing, no inline script), and static files are served only from a list built at startup, so a path cannot reach anything else.
- **Secrets.** None are committed. The server refuses to start in production with the development secret, a short secret, or an in-memory database. The server's request log records only the method, address and timing of a request, never bodies, passwords or tokens, and passwords never reach the activity log (both tested).
- **Dependencies.** Kept current by Dependabot, and `npm audit` must be clean before a release.

## Before you put it on a real server

MarketFlow is built to run on one machine. If you expose it to the internet:

1. **Put it behind HTTPS** (a reverse proxy such as Caddy or nginx). It speaks plain HTTP itself.
2. Set a **long random `JWT_SECRET`** and `NODE_ENV=production`, and choose a strong administrator password.
3. **Back up the database file** (`DATABASE_PATH`) regularly; it holds everything, including password hashes. Keep it out of version control and out of the web root.
4. Run **one server process** only. Rate limiting and the queue that stops two administrators overwriting each other's edits are per process.
5. Replace the **simulated payments** with a real provider before taking real orders. The simulator is for development.

## Known limits

- The sign-in token is kept in the browser's `sessionStorage`, so a script injected into the page could read it. The content-security policy is the mitigation; a cookie-based session would be stronger.
- There is **no password reset, no sign-in history, and no two-factor sign-in**. Failed and successful sign-ins are not in the activity log.
- The activity log entry is written just after the change, not in the same database transaction, so a crash in between could lose an entry.
- The dashboard shows no warning if the activity log itself fails to write (it is only logged on the server).
- There are no per-account lockouts beyond the rate limit, and no email, so nobody is notified of a suspicious sign-in.

Each design note in [`docs/adr`](docs/adr/README.md) ends with its own list of known gaps.
