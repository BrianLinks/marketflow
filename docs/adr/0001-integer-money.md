# ADR 0001: Integer minor units with half-even rounding

## Status
Accepted

## Context
Floating-point arithmetic cannot represent most decimal fractions exactly, so sums drift. Reconciliation reports must balance to exactly zero.

## Decision
All money is an integer count of minor units (cents) plus a currency code. Fractional results (tax, discounts) are computed with exact integer ratios and rounded half-to-even (banker's rounding). Splitting an amount across lines uses largest-remainder allocation so parts always sum to the total.

## Consequences
- No float arithmetic on money anywhere in the domain layer.
- Mixed-currency arithmetic throws instead of silently converting.
- Intermediate products use BigInt to avoid overflow; results must fit in a safe integer.
