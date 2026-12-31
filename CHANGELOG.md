# Changelog

All notable changes and phased deliverables for the Hospital Pharmacy POS & Inventory Management System.

## [0.4.0-phase3] - 2026-12-31 — Phase 3: Unit Pricing (M7) & POS / Finance (M8)

### Added
- **PostgreSQL Migration (`0004_phase3_pricing_pos`)**:
  - Pricing tables: `price_versions` (partial unique index guarantees at most one `ACTIVE` price per unit/product/pack) and `payer_tariffs`.
  - POS & Finance tables: `cashier_shifts`, immutable `sales`, immutable `sale_lines`, immutable `sale_line_batches`, immutable `payments` (all protected by PostgreSQL `BEFORE UPDATE OR DELETE` immutability triggers), `sale_returns_refunds`, `sale_return_lines`, `held_sales`, `quotations`, and `receivables`.
- **M7 Unit Pricing (`PricingService` & `/api/pricing/*`)**:
  - Unit-level dispensary price lists with versioned effective dates, below-cost policy (`PRICE.BELOW_COST`: `ALLOW` / `WARN` / `BLOCK`), Chief Pharmacist approval workflow (`PRICE.CHANGE_APPROVAL`) with SoD, optional payer tariff override (`PRICE.PAYER_TARIFF_OVERRIDE`), and strict server-side price resolution.
- **M8 POS & Finance (`PosService` & `/api/pos/*`)**:
  - Cashier shifts (open float, close count, expected cash & variance calculation, Finance/Unit Head reconciliation with SoD).
  - Atomic POS sale posting (FEFO deduction + immutable sale/lines/payments + audit log in one transaction), multi-method & split payments (Cash, Card, Transfer, Insurance/HMO, Credit), role-limited discounts, held sales, returns/refunds routing returned medicines strictly to `QUARANTINED`, and the **Dispensary Accountability Report** (with separate price revaluation line).
  - 80mm / 58mm Thermal Payment Receipts (`GET /api/print/receipt/:saleId`) with automatic `DUPLICATE` watermark and audit trail.
- **Phase 3 Clinical UI**:
  - Unit Price Lists & Approvals (`/prices`) and High-Speed 65/35 Clinical POS (`/pos`) with 40px totals, global barcode scanner capture, keyboard shortcuts (`F2` Search, `F4` Hold, `F8` Payment), shift management, and thermal receipt print/reprint preview.

### Verified (Exit & Must-Pass Tests)
- Phase 3 Exit Test: Cashier shift reconciles to exact stock dispensed (`14` units) and exact net cash (`₦1,270.00`, variance `₦0.00`), and Dispensary Accountability Report balances to `₦0.00` variance with revaluation line.
- Must-Pass Test #3: Dispensary user cannot alter unit prices via UI or API (`403 Forbidden`).
- Must-Pass Test #4: Price change (`₦25 → ₦30`) preserves historical sale receipts at `₦25.00`.
- Must-Pass Test #7: Completed sales and payments cannot be edited or deleted in PostgreSQL.

## [0.3.0-phase2] - 2026-12-31 — Phase 2: Store, Procurement, Ordering, Transfers, Internal Invoices & Print

### Added
- **PostgreSQL Migration (`0003_phase2_store_ordering`)**:
  - Procurement tables: `suppliers`, `purchase_requisitions`, `purchase_requisition_lines`, `purchase_orders`, `purchase_order_lines`, `grns`, `grn_lines`, `supplier_returns`, `supplier_return_lines`, `drug_loans`, `drug_loan_lines`.
  - Ordering & Transfer tables: `requisitions`, `requisition_lines`, append-only `requisition_history`, `stock_issues`, `stock_issue_lines`, `stock_receipts`, `stock_receipt_lines`, `stock_discrepancies`.
  - Immutable Internal Billing tables (`BEFORE UPDATE OR DELETE` triggers): `internal_invoices`, `internal_invoice_lines` (unique `receipt_line_id` prevents double billing), `internal_credit_notes`.
  - Print audit table: `print_jobs`.
- **M5 Procurement (`ProcurementService` & `/api/procurement/*`)**:
  - Supplier register, Purchase Orders with SoD approval, GRN posting (batch/expiry/cost + accepted/damaged/rejected split), supplier returns, drug loans in/out, and reorder recommendations.
- **M6 Unified Ordering & Transfers (`OrderingService` & `/api/orders/*`)**:
  - Full state machine (`DRAFT → SUBMITTED → APPROVED/PARTIALLY_APPROVED/REJECTED → ISSUED/PARTIALLY_ISSUED → RECEIVED/DISCREPANCY → RESOLVED`), policy-governed supply sources (`ORD.DISPENSARY_SOURCES`, `WF.WARD_ORDERING`, `TRF.UNIT_TO_UNIT`), FEFO picking, in-transit gating (`ORD.TRANSFER_RECEIPT`), shortage/damage/rejection discrepancies & resolution, and automatic immutable Internal Invoice generation for accepted quantities (`TR-05..TR-08`).
- **Thermal & A4 Print Service (`PrintService` & `/api/print/*`)**:
  - 80mm / 58mm ESC/POS Pharmacy Order Slips & A4 Internal Invoices with automatic `DUPLICATE` stamping and `print_jobs` + `audit_log` tracking.
- **Phase 2 Clinical UI**:
  - Procurement (`/procurement`) and Orders, Transfers & Internal Invoices (`/orders`) screens with live thermal slip preview and A4 print windows.

### Verified (Exit & Must-Pass Tests)
- Phase 2 Exit Test: Full supply chain `Supplier → PO → GRN → Main Store → Unit → Dispensary` preserves batch, expiry, and unit cost end-to-end.
- Must-Pass Test #6: Issued stock sits in `IN_TRANSIT` and is strictly unavailable at the destination until receipt is confirmed.
- Spec 2.11 Tests: Transfer of 10 with 8 accepted invoices 8 and holds 2 as an open discrepancy; internal invoices are DB-immutable; order slip reprint is stamped `DUPLICATE` and creates no duplicate order.

## [0.2.0-phase1] - 2026-12-31 — Phase 1: Product Catalogue & Inventory Ledger

### Added
- **PostgreSQL Migration (`0002_phase1_catalogue_ledger`)**:
  - Product catalogue tables: `categories`, `dosage_forms`, `generics`, `products`, versioned `product_packs`, `product_barcodes`, and `product_location_levels`.
  - Inventory ledger tables: `batches`, append-only `stock_movement` (protected by PostgreSQL `BEFORE UPDATE OR DELETE` immutability trigger), derived `stock_balance` projection, `stock_reservations`, and `opening_stock_imports`.
- **M3 Product Catalogue (`CatalogueService` & `/api/catalogue/*`)**:
  - Generics, branded products, categories, dosage forms, control classes (`OTC`, `PRESCRIPTION_ONLY`, `CONTROLLED`), versioned pack conversion factors, multi-barcode lookup, fast search, and per-location min/max/par/reorder levels.
- **M4 Inventory Ledger Engine (`LedgerService` & `/api/inventory/*`)**:
  - Single-authority double-entry ledger (`postMovement`) using deterministic sorted `SELECT ... FOR UPDATE` row locks, before/after balances, pack conversion recording, weighted-average cost tracking, and policy snapshots.
  - Batch safety enforcement blocking expired, quarantined, and recalled batches from sale/issuance.
  - FEFO batch allocator (`INV.FEFO_MODE`: `OFF` / `WARN` / `ENFORCE`) with RBAC-gated audited override.
  - Stock reservations (`AVAILABLE ↔ RESERVED`), linked movement reversals (`reverses_id`), opening stock import, valuation, and full balance rebuild/verification from `stock_movement`.
- **Phase 1 Clinical UI**:
  - Product Catalogue screen (`/catalogue`) and Inventory & Ledger screen (`/inventory`) with Stock on Hand, Movement Ledger, Opening Stock Import, and Ledger Rebuild Verification tabs.

### Verified (Exit & Must-Pass Tests)
- Phase 1 Exit Test: Balances rebuild 100% identically from `stock_movement` even after simulated projection corruption.
- Must-Pass Test #1: Concurrent last-pack issuance allows exactly 1 winner and rejects the second with `409 Conflict`.
- Must-Pass Test #2: Retried request with same `Idempotency-Key` posts exactly once.
- Must-Pass Test #5: Expired, quarantined, and recalled batches cannot be issued or sold.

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
