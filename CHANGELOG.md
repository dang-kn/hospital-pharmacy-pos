# Changelog

All notable changes and phased deliverables for the Hospital Pharmacy POS & Inventory Management System.

## [0.1.0-phase0] - 2026-12-31 — Phase 0: Foundation

### Added
- **Monorepo Modular Monolith**: `@pharmacy/shared`, `@pharmacy/api` (NestJS 11), and `@pharmacy/web` (React 19 PWA with bundled offline Inter typography and Workbox service worker).
- **PostgreSQL Foundation Migration (`0001_phase0_foundation`)**:
  - Multi-location hospital hierarchy (`hospitals`, `locations` + 5 virtual double-entry ledger locations).
  - Server-enforced RBAC (`users`, `roles`, `permissions`, `role_permissions`, location-scoped `user_roles`, `sessions`).
  - Collision-free workstation devices (`devices` with unique `receipt_block_prefix` for offline POS).
  - Atomic document numbering (`document_sequences`).
  - Database-backed Configuration Engine (`setting_definition`, `setting_value`, `setting_history`).
  - Tamper-evident append-only audit log (`audit_log` with SHA-256 hash chaining + PostgreSQL `BEFORE UPDATE OR DELETE` immutability triggers).
  - Idempotency store (`idempotency_records`), `notifications`, and PostgreSQL `background_jobs` table.
- **Configuration Engine (59 Policies)**:
  - Full specification coverage across General, Workflow, Inventory & Pricing, POS & Finance, Synchronisation, and Transfers/Print/Month Close.
  - Inheritance resolution: `Location → Parent Unit → System → Default`.
  - Role-based edit governance, mandatory change reason, history tracking, cache invalidation, and upgrade-safe definition sync.
- **Security Controls**:
  - `crypto.scrypt` password & counter-PIN hashing, HTTP-only `SameSite=Strict` sessions, idle timeout, CSRF verification, rate limiting, Segregation of Duties (`WF.SEGREGATION`), and AES-256-GCM field encryption utility.
- **WCAG 2.2 AA Clinical UI**:
  - 18px base text, 100%/115%/130% per-user text scale, 48px/56px buttons, 52px solid-header tables, high-contrast solid surfaces, zero gradients/translucency.
  - Working screens: Sign-In, Quick User Switch, Home Dashboard, Settings Centre, Locations & Supply Policy Check, Users & Role Permission Matrix, Workstation Devices, and Audit Log Viewer with Hash Chain Verification.
- **Cloud-First & Docker Deployment**:
  - Standard `DATABASE_URL` PostgreSQL connection (`node-postgres` + `PGSSLMODE`) with embedded persistent PostgreSQL (`PGlite`) fallback for local development and automated testing.
  - Added `render.yaml`, `.env.example`, `Dockerfile`, and `docker-compose.yml`.

### Verified (Exit Test)
- `@pharmacy/shared`: 4/4 tests passing.
- `@pharmacy/api`: 6/6 tests passing, including the mandatory Phase 0 exit test proving live policy behavioural changes, hierarchy inheritance, full restart persistence, migration upgrade preservation, RBAC/CSRF/SoD enforcement, PostgreSQL immutability triggers, and idempotent retry handling.
