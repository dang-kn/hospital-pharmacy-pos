# Hospital Pharmacy POS & Inventory Management System — Architecture & Phased Roadmap

## Mandatory Build Rules
1. Stock changes **only** by posting an immutable ledger movement linked to a source document. No screen or API directly edits a balance.
2. Posted records are never edited or deleted; corrections use linked reversals or credit/debit notes.
3. Every operational policy is read from the PostgreSQL-backed Configuration Engine (`ConfigService`) — no hardcoded business rules.
4. The server strictly enforces permissions (operation + location scope) and Segregation of Duties.
5. Every module ships with working workflows, audit entries, printouts, and automated tests.

## Module Architecture (M1–M12)
- **Core Shared Engines**: `DatabaseService`, `AuditService` (tamper-evident SHA-256 hash chain), `ConfigService` (59 settings with inheritance), `NumberingService`, `IdempotencyInterceptor`.
- **M1 Identity & Access** *(Phase 0 — Complete)*: Users, 14 default roles, location-scoped permissions, counter quick-switch, devices, sessions, CSRF, rate limiting.
- **M2 Organisation & Settings** *(Phase 0 — Complete)*: Hospital profile, hierarchical locations, virtual ledger locations, Settings Centre, document sequences.
- **M3 Product Catalogue** *(Phase 1 — Complete)*: Generics, brands, dosage forms, categories, versioned pack conversions, barcodes, controlled classes, per-location min/max/par levels.
- **M4 Inventory Ledger** *(Phase 1 — Complete)*: Batches, immutable `stock_movement`, row-locked `stock_balance` projection, reservations, FEFO allocator, valuation, opening stock import, ledger rebuild verification.
- **M5 Procurement** *(Phase 2 — Complete)*: Suppliers, reorder recommendations, PO approval (SoD), partial deliveries, GRN (accepted/damaged/rejected), supplier returns, drug loans.
- **M6 Ordering & Transfers** *(Phase 2 — Complete)*: Unified requisition & unit-to-unit transfer state machine, FEFO picking, in-transit gating, discrepancies & resolution, immutable internal invoices, thermal 80mm/58mm order slips (`DUPLICATE` watermark).
- **M7 Pricing** *(Phase 3 — Complete)*: Unit dispensary price lists with versioned effective dates, CP approval (SoD), below-cost policy, payer tariffs, strict anti-tamper resolution.
- **M8 POS & Finance** *(Phase 3 — Complete)*: High-speed 65/35 POS, global barcode scan, pack/unit sales, multi-method & split payments, discounts, refunds/quarantine, cashier shifts, immutable sales & payments, thermal receipts (`DUPLICATE` watermark), Dispensary Accountability Report.
- **M9 Patients & Dispensing** *(Phase 4 — Next)*: Encrypted patient register with view audit logging, allergies & duplicate-therapy warnings, outpatient/inpatient dispensing, ward requisitions, controlled-drug register with witness.
- **M10 Stocktaking & Quality** *(Phase 5)*: Blind full/cycle counts, recounts, independent verification, threshold approvals, adjustments, expiry auto-block, quarantine disposal, batch recalls.
- **M11 Reports & Documents** *(Phase 5)*: All 21 specified reports (PDF, Excel, A4 print), unit-to-unit reconciliation with dual unit-head lock, monthly stock report with consolidation elimination, month close freeze, 5 role dashboards.
- **M12 Synchronisation** *(Phase 6)*: Offline-first Dexie.js IndexedDB POS queue, device receipt blocks, server transaction replay, conflict/shortfall exception queue, backup/restore drill.

## Confirmed Policy Defaults
- Dispensaries order from their parent unit only (`ORD.DISPENSARY_SOURCES = PARENT_UNIT_ONLY`).
- Unit dispensary price is the final patient price; changes apply to held dispensary stock (`PRICE.DISPENSARY_BASIS = CURRENT_UNIT_PRICE`) and require Chief Pharmacist approval (`PRICE.CHANGE_APPROVAL = true`).
- Insurance patients pay unit price unless payer tariff override is enabled (`PRICE.PAYER_TARIFF_OVERRIDE = false`).
- Internal invoices are valued at cost (`TRF.INVOICE_PRICE_BASIS = COST`) and are records only without cash settlement (`TRF.SETTLEMENT = false`).
- Regional baseline: `NGN`, `Africa/Lagos`, standalone mode with clean adapter boundaries for future HIS/EFTPOS/HMO integrations.
