# Security Policy

MarketFlow is a local, simulated-payments project. It never handles real card data.

## Reporting a vulnerability
Open a private security advisory on the repository, or email the maintainer. Please do not file public issues for vulnerabilities. Expect an initial response within 7 days.

## Practices
- No secrets are committed; `.env.example` holds placeholders only.
- The API refuses to start in production with default secrets.
- Dependabot keeps dependencies current.
