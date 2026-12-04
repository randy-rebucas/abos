# ABOS: Aquatic Business Operating System

A multi-tenant SaaS platform for aquatic businesses: aquarium shops, wholesalers, breeders, maintenance companies and suppliers. It brings together POS, inventory, livestock, tanks, breeding, health, customers, finance, e-commerce, AI and aquarium IoT. The Philippines is the first market.

- Product spec: [docs/spec/abos-spec.md](docs/spec/abos-spec.md)
- Where the build stands: [docs/STATE.md](docs/STATE.md)
- Architecture: [docs/architecture/overview.md](docs/architecture/overview.md)

Status: Milestones 1 and 2 done: accounts with MFA, businesses, branches, warehouses, members, roles, audit log, email through an outbox, plans and entitlements with a free trial, the platform control plane with support access, and the product catalog with variants, barcodes, branch prices and images. Next: Milestone 3 (inventory and procurement).

## Run it locally

Needs Node 24, pnpm 10 and Docker.

```bash
cp .env.example .env
pnpm install
pnpm db:up
pnpm build:packages
pnpm db:migrate
pnpm platform:grant you@example.com platform_admin   # optional: control plane access (needs MFA)
pnpm dev:api      # API on http://127.0.0.1:4200/api/v1
pnpm dev:worker   # sends email to Mailpit: http://127.0.0.1:57126
pnpm dev:web      # web-admin on http://localhost:3210
pnpm test
```
