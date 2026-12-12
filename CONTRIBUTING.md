# Contributing

Thank you for looking after this code. It handles money, so the rules below exist to keep changes safe.

**About contributions:** MarketFlow is licensed commercially (see [LICENSING.md](LICENSING.md)). By sending a change you confirm that you have the right to, and agree that it may be included in the project under its licence, including in commercial licences. If in doubt, open an issue first.

## Set up

```powershell
npm install
npm test            # fast: every package
npm run e2e         # browser tests (first time: npx playwright install chromium)
npm run docs:check  # links, images and commands in the documentation
```

Node 22.13 or newer. Run everything from the project folder.

## Commits

- **Small, with one reason each.** A commit should be easy to explain in one line, and should leave the tests passing.
- **Write what changed and why**, in the present tense: `Refuse a delete when a promotion has been used`, not `fixed stuff`.
- **Never rewrite published history** (no squashing or force-pushing a shared branch). The history is part of the project's value.
- **Never commit a database or secret.** `.gitignore` excludes `*.db`, `data/` and `.env`; run `git ls-files | Select-String "\.db"` before pushing and expect nothing.

## Changing the code

1. **Money is whole cents.** Never use a decimal for money, never divide without `allocate`. See [ADR 0001](docs/adr/0001-integer-money.md).
2. **A new route must declare who may call it** (`access`). A test fails otherwise.
3. **A new route that changes data must either record itself in the activity log (`audit`) or give a reason it does not (`noAudit`).** A test fails otherwise, and another pins the exact list of exemptions, so adding one is a deliberate act.
4. **Anything that can be repeated must be safe to repeat.** Changes that matter take an `Idempotency-Key`.
5. **Validate at the edge.** Request bodies are strict (unknown fields are refused) and checked with `zod`.
6. **History is added to, not rewritten.** Do not add an `UPDATE` or `DELETE` to the ledger, journal, price history or audit log.
7. **Make a decision visible.** If you choose between real alternatives, add a short note in `docs/adr` (and list it in `docs/adr/README.md`).

## Tests

- Test behaviour, not wiring. Prefer checking what happened on the server over what a component rendered.
- Add a **property test** where a rule should hold for any input (money, stock, pricing, parsing).
- **Check that your test can fail.** Break the code on purpose (remove the guard, flip the comparison) and confirm the test goes red, then restore it. Tests that cannot fail are worse than none: this project has rewritten several that looked fine and proved nothing.
- A bug fix needs a test that fails without the fix.
- Browser tests live in `apps/web/e2e`. Do not assume today's date or the exact seeded numbers; read the current state from the API first.

## Documentation

- Update the README, user guide or changelog when behaviour changes. Run `npm run docs:check`.
- Regenerate screenshots with `$env:SCREENSHOTS = "1"; npm run e2e -w @marketflow/web -- screenshots` after a visible design change.

## Reporting a security problem

Do not open a public issue; follow [SECURITY.md](SECURITY.md).
