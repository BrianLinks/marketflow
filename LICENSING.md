# Licensing MarketFlow

MarketFlow is **source-available**: anyone may read it and run it for 30 days to evaluate it (see [LICENSE](LICENSE)). Using it for anything else needs a commercial licence, which this page explains.

## What you would be licensing

The whole repository at the time of sale:

| | |
|---|---|
| **Source code** | About 118 files of application code and 72 of tests, around 19,000 lines. Roughly **260,000 to 320,000 tokens** for the whole tree (code, tests, documentation and configuration), depending on the tokenizer. |
| **Git history** | Every commit, kept as real incremental steps rather than squashed into one. Each commit message says what changed and why. Run `git log` to read it. |
| **Tests** | More than 800 unit and integration tests, including property-based tests, and more than 70 browser tests with accessibility scans. |
| **Documentation** | A README, a user guide, a security policy, contribution rules, and twelve design notes recording each decision with its trade-offs and known gaps. |

## What kind of licence

- **Non-exclusive.** The author may license the same material to others.
- **One licensee per licence,** and it cannot be passed on or sublicensed.
- **The exact scope** (what you may use it for, for how long, and whether that includes training or evaluating models) is written in the agreement. The terms below describe the usual shape, not a contract.

## Price

Priced by size, in tokens:

- **$100 per million tokens of source** (code, tests, documentation and configuration), and
- **$40 per million tokens of git history.**

Token counts are measured on the repository at the time of sale, with a tokenizer named in the agreement, and the final figure is stated there. Nothing is guaranteed about what the material is worth to you, or what you will be able to do with it.

## Checking it before you buy

You do not have to take anyone's word for the quality. With the repository cloned:

```
npm install
npm test            # unit and integration tests
npm run e2e         # browser tests (first time: npx playwright install chromium)
npm run docs:check  # every link, image and command in the documentation
npm audit           # known vulnerabilities in dependencies
git log --oneline   # the history
```

At the 1.0.0 release all of these pass and `npm audit` reported no vulnerabilities.

## How it was made

The project was designed and directed by Brian Okoth and written with the assistance of an AI coding assistant (Claude, by Anthropic). The tests, the browser tests, and the deliberate "break it and check the test fails" checks described in [CONTRIBUTING.md](CONTRIBUTING.md) were run throughout. Ask if you want more detail.

## Third-party code

The project depends on open-source packages, which keep their own licences. At release, of 175 packages (including build and test tools), 137 are MIT and the rest are Apache-2.0, BSD, ISC, MIT-0, BlueOak and CC0, **except five under MPL-2.0**: `axe-core`, `@axe-core/playwright` and `lightningcss`. Those are development and build tools; none is included in the dashboard that is served, and none has been modified. There is no GPL or AGPL code. Run `npx license-checker-rseidelsohn --summary` to see the current list.

## What is not included

No support, no warranty, and no promise of future work. Payments are simulated. There is no shopper-facing storefront (the shopper API exists and is tested). The README lists the other known limits.

## Asking for a licence

Contact Brian Okoth through GitHub (@BrianLinks). Say who the licensee would be, what you want to use it for, and how you would like it delivered (access to a private repository, or an archive that includes the history).
