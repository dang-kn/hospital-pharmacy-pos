# Hospital Pharmacy POS & Inventory Management System

Standalone multi-location hospital pharmacy management platform built as a modular monolith with NestJS, PostgreSQL, and an offline-capable React PWA.

## Core Capabilities

- **Multi-Location Hierarchy & Stock Ledger**: Hospital, Main Store, Pharmacy Units, Dispensaries, and Wards backed by an immutable double-entry PostgreSQL stock movement ledger with row-level locking, FEFO batch allocation, pack-to-unit conversions, reservations, and full ledger-to-balance rebuild verification.
- **Database-Backed Configuration Engine**: 59 persistent operational policies with `Location → Parent Unit → System → Default` inheritance, validation, role-scoped edit governance, and immutable change history.
- **Main Store Procurement & Departmental Ordering**: Supplier register, Purchase Orders with Segregation of Duties approval, GRNs, supplier returns, drug loans, 3-way supplier invoice matching, departmental requisitions, unit-to-unit transfers, in-transit receipt confirmation, discrepancy resolution, and immutable internal invoices.
- **Unit Pricing & Walk-In Outpatient POS**: Unit-controlled dispensary pricing with Chief Pharmacist approval, high-speed 65/35 POS searching live available stock, walk-in customer name and sex recording, editable quantities and pack conversions, multi-method and split payments, returns to quarantine, cashier shifts, 80mm/58mm thermal receipts (`DUPLICATE` reprint tracking), and automated **Dispensary-to-Unit End-of-Day Summaries** with daily unit supply totals.
- **Clinical Dispensing, Inpatient, Ward & Controlled Drugs**: AES-256-GCM encrypted patient register with audited `PATIENT_VIEW` access logging, allergy and duplicate-therapy alerts with documented clinical overrides, configurable Pharmacist prescription verification, printable dispensing labels, setting-gated inpatient medication orders (`WF.INPATIENT_DISPENSING`) with ward administration and quarantined unused-medicine returns, witness-verified append-only Controlled Drug (DDA) register, and end-to-end patient-to-supplier batch traceability.
- **Stock Control, Reporting & Month Close**: Blind stocktakes, threshold adjustments, near-expiry alerts, batch recalls, unit-to-unit reconciliation with dual unit-head lock, monthly stock reports with consolidated elimination, month close freeze, and all 21 operational reports with server-side PDF & Excel exports.
- **Offline-First POS, Integration Ports & Local Print Bridge**: IndexedDB local catalogue/pricing/outbox persistence with device-allocated receipt number blocks, idempotent transaction replay, supervisor conflict reconciliation, clean HIS/EFTPOS/HMO integration adapters, and an optional loopback ESC/POS print bridge (`apps/print-bridge`).

## Setup & Local Development

```bash
npm install
npm run build
npm test
```

## Cloud Hosting Configuration

Configure environment variables from `.env.example`:

- `DATABASE_URL` — PostgreSQL 16 connection string (leave blank locally to use embedded persistent PostgreSQL)
- `PGSSLMODE` — `require` for managed cloud PostgreSQL
- `SESSION_SECRET` — 64-character random hex secret
- `PATIENT_ENCRYPTION_KEY` — 64-character random hex AES-256 key
- `NODE_ENV=production`
- `PORT=3001`

Run migrations and start the server (serves `/api/*` and the compiled React PWA):

```bash
npm run db:migrate
npm start
```

Docker deployment manifests (`Dockerfile` and `docker-compose.yml`) and a cloud PaaS blueprint (`render.yaml`) are included for containerised or cloud rollouts.
