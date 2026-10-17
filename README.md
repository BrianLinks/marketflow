# MarketFlow

A locally runnable commerce and inventory engine: catalog, stock reservations, orders, promotions, returns and reconciliation, with an analytics dashboard. No paid APIs; payments are simulated.

## Status
Early development. Implemented so far:
- `packages/money`: integer money, half-even rounding, remainder allocation (property-tested)

## Requirements
Node.js 20 or newer.

## Run
```bash
npm install
npm run typecheck
npm test
```

## Layout
- `packages/money`: money primitives (no dependencies)
- `docs/adr`: architecture decision records

## Roadmap
Catalog, inventory ledger and reservations, order state machine, promotions and tax, returns and refunds, API, dashboard.
