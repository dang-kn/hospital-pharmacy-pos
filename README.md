# Hospital Pharmacy POS & Inventory Management System

Standalone, multi-location hospital pharmacy management platform built as a strict Modular Monolith (`NestJS` + `PostgreSQL 16` + `React 19 PWA`).

**Repository:** https://github.com/dang-kn/hospital-pharmacy-pos  
**Current Progress:** Phase 0 (Foundation), Phase 1 (Catalogue & Ledger), and Phase 2 (Store, Procurement, Ordering, Transfers, Internal Invoices & Thermal Print) Complete and Verified. See [CHANGELOG.md](CHANGELOG.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Architecture Highlights

- **Single Source of Truth**: PostgreSQL with immutable append-only triggers on audit logs, setting history, stock ledger movements, payments, and posted documents.
- **Configuration Engine**: Database-backed policy engine covering all 58+ operational settings with inheritance (`Location → Parent Unit → System → Default`), validation, history, and RBAC enforcement.
- **Server-Enforced RBAC & Segregation of Duties**: 14 clinical, store, finance, and governance roles with operation + location scope and self-approval blocking.
- **Clinical WCAG 2.2 AA Design System**: 18px base text, 100%/115%/130% per-user scaling, high-contrast solid surfaces, 48px/56px buttons, 52px tables, and bundled offline Inter typography.
- **Cloud-First & LAN/Docker-Ready**: Connects to any Cloud PostgreSQL via `DATABASE_URL` (Neon, Supabase, Render, Railway, RDS), falls back to embedded persistent PostgreSQL (`PGlite`) for zero-setup local dev/testing, and includes `Dockerfile` + `docker-compose.yml` for future hospital LAN container deployment.

## Quick Start

```bash
npm install
npm run build
npm test
```

### Cloud Hosting Configuration

Set environment variables (see `.env.example`):

- `DATABASE_URL=postgresql://...`
- `PGSSLMODE=require`
- `SESSION_SECRET=<random-64-hex>`
- `PATIENT_ENCRYPTION_KEY=<random-64-hex>`
- `NODE_ENV=production`
- `PORT=3001`

Run migrations and start the monolith (serves both `/api/*` and the built React PWA):

```bash
npm run db:migrate
npm start
```

### Starter Accounts (Development / Initial Seed)

Default password: `ChangeMe123!` (change immediately in production):

| Username | Role | Scope |
| :--- | :--- | :--- |
| `director` | PD (Pharmacy Director) | Hospital-wide |
| `sysadmin` | SA (System Administrator) | Hospital-wide |
| `chiefpharm` | CP (Chief Pharmacist) | Hospital-wide |
| `storemgr` | SM (Main Store Manager) | Central Main Store |
| `storeofficer` | SO (Main Store Officer) | Central Main Store |
| `opdhead` | UH (Unit Head) | OPD Unit & Dispensary |
| `pharmacist1` | PH (Pharmacist) | OPD Unit & Dispensary |
| `cashier1` | CA (Cashier, Counter PIN `1234`) | OPD Main Dispensary |
| `auditor` | AU (Inventory Auditor) | Hospital-wide |
| `finance` | FO (Finance Officer) | Hospital-wide |
