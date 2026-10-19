# ADR 0007: API security model

## Status
Accepted

## Context
The API is the first place untrusted input meets the domain. The failures that matter most in a commerce API are: reading or changing someone else's order, trusting prices or roles sent by the client, one user's retry interfering with another's, and shipping with default secrets.

## Decision
- **Fail-closed access.** Every route declares who may call it (`public`, `authenticated`, or a list of roles). One global hook enforces it, and a route with no declaration is refused with a 500 rather than left open. A test audits that every registered route declares a policy and runs every route against every kind of caller (anonymous, customer, staff, admin).
- **Roles come from the database, not the token.** Tokens (HS256, via `jose`) carry only the user id, issuer and audience. The user is reloaded on each request, so a demotion or deletion applies immediately. Expiry is judged by the same injected clock that issues tokens.
- **Ownership.** Orders carry a `customerId`. A customer asking for another customer's order gets exactly the same 404 as for an order that does not exist, so ids cannot be probed. Staff and admins can see everything. Order ids are derived from the idempotency key, never chosen by the client.
- **The server owns prices and roles.** Add-to-cart accepts only a SKU and quantity; the price comes from the catalog at that moment and is fixed on the order line. Public sign-up always creates a customer; staff and admins are created only by an admin. Request bodies are strict: unknown fields are rejected, not ignored.
- **Idempotency keys are scoped per user.** A header `Idempotency-Key` is required on every order-changing request and is namespaced with the caller's id, so two people choosing the same key can never see or block each other.
- **Passwords** use scrypt with a random salt and a stored cost, compared in constant time. Login answers the same, with similar timing, for an unknown email and a wrong password. Passwords must be 12 to 128 characters.
- **Abuse limits.** A global per-IP rate limit, a much stricter one on register and login, a 100 KB body limit, and bounded page sizes.
- **Safe failures.** Known domain errors map to specific statuses; anything unexpected becomes a generic 500 that never echoes the message. Responses carry `nosniff` and `no-store`, and the authorization header is redacted from logs.
- **Startup guard.** Production refuses to start with the development secret, a secret under 32 characters, or an in-memory database, and reports every problem at once.
- **Simulated payments.** A deterministic provider (approve, decline, insufficient funds, timeout, flaky) selected by a method token. Like real providers it de-duplicates by idempotency key, so a retry after a timeout cannot charge twice. No external service is called.

## Known gaps
- Rate limiting is in memory and per process; running several instances would need a shared store.
- No refresh tokens, password reset, email verification or account lockout yet.
- Order lines keep the price at add time; checkout does not yet re-price through the pricing engine (discounts, tax, shipping), and the refund journal is not yet wired in. Both are next.
- No webhook endpoint for the simulated provider yet.
- Product creation writes the product and its variants in separate statements. Everything is validated first, but a crash mid-way could leave a product without all its variants.
