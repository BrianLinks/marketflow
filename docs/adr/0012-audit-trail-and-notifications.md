# ADR 0012: An audit trail, and notifications that are worked out rather than stored

## Status
Accepted

## Context
Once several people can change prices, promotions, stock and orders, two questions come up constantly: "who changed this, and when?" and "what needs my attention right now?". Both must be trustworthy, and neither may depend on someone remembering to wire them in for each new feature.

## Decision

**Audit trail**
- Every route that changes something declares either `audit` (what to record) or `noAudit` (the reason it is exempt). A test fails if any state-changing route has neither, if a route claims both, if an exemption has no real reason, or if an audited route is public. The list of exemptions is pinned by a test, so adding one is a visible, deliberate act. This is the same technique as the existing rule that every route must declare who may call it.
- Only staff and administrators are recorded; a shopper's own cart and payment actions are exempt, and the reason says so. Sign-in is exempt too (failed attempts are throttled instead).
- An entry is written once a change has succeeded. Failed, refused or invalid requests record nothing. A repeated request (same idempotency key) is recorded once, enforced by a unique index, which matters for routes whose repeat looks identical to the original (shipping, returns). A change that did not actually change anything (pausing what is already paused, receiving what has arrived, saving identical promotion terms) records nothing.
- Handlers can add what only they know: the old and new price, which fields of a promotion changed, the name of a deleted promotion. Request bodies are never copied wholesale, so a password cannot leak into the trail (tested).
- **The database refuses to edit or delete an entry**, by trigger, so even code with database access cannot rewrite history by accident. Entries keep the actor's email so they stay meaningful if an account is removed. Nothing in the API writes to or deletes from the trail; only administrators can read it.
- A problem writing an entry is logged and never turns a completed change into an error response.

**Notifications**
- Alerts are *derived* from live data (stock running out, paid orders waiting over a day, purchase orders over two weeks late, promotions ending or used up, the books not balancing) by one pure function with property tests. Nothing is stored that could go stale.
- Only a person's *dismissals* are stored, per person. A dismissal is forgotten as soon as its problem is gone, so a problem that returns is announced again. Keys encode the situation (for example `stock:SKU:out` versus `stock:SKU:critical`), so dismissing a mild warning does not hide a worse one. Aggregated alerts (orders waiting, purchase orders late) are keyed by their oldest item, so a dismissal lasts until that item is dealt with.
- Only alerts that are active right now can be dismissed; anything else is ignored rather than stored.
- The books check reads every posting, so its answer is kept for 30 seconds.

**Found and fixed along the way**
- Editing a paused promotion silently turned it back on (the edit form does not send the on/off state, and an edit replaced the whole promotion). It now keeps the current state unless told otherwise. This bug dated from the previous milestone and was found by a test written for the audit trail; regression tests cover the API and the page.
- A link followed from the notification panel could be cancelled by the panel closing during the click; the panel now closes when the address changes.
- Several tests had been proving nothing: a test of duplicate prevention only used routes whose repeats are excluded by status, and a concurrency test could not fail because the database is too fast. Both were rewritten to exercise the real condition and confirmed to fail without the protection.

## Known gaps
- An entry is written just after the change, not in the same database transaction, so a crash in between could lose an entry. A fully atomic trail would need the change and the entry in one transaction.
- Sign-ins and failed sign-ins are not in the trail. There is no export, no retention policy, and no alert when the trail itself fails to write (it is only logged).
- Notifications are checked when the page loads, on refresh, and once a minute; there is no email, push, or escalation, and the books check can be up to 30 seconds old.
- Both features assume one server process.
