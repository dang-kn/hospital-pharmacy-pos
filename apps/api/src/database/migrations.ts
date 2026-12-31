export interface MigrationSpec {
  version: string;
  name: string;
  sql: string;
}

export const PHASE0_FOUNDATION_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION prevent_row_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only and immutable (% prohibited)', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS hospitals (
  id UUID PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  licence_number TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS locations (
  id UUID PRIMARY KEY,
  hospital_id UUID NOT NULL REFERENCES hospitals(id),
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'HOSPITAL', 'MAIN_STORE', 'UNIT', 'DISPENSARY', 'WARD',
    'VIRTUAL_SUPPLIER', 'VIRTUAL_PATIENT', 'VIRTUAL_IN_TRANSIT', 'VIRTUAL_WASTAGE', 'VIRTUAL_ADJUSTMENT'
  )),
  parent_id UUID REFERENCES locations(id),
  is_virtual BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  building TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  licence_number TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_locations_parent ON locations(parent_id);
CREATE INDEX IF NOT EXISTS idx_locations_type_active ON locations(type, is_active);

CREATE TABLE IF NOT EXISTS roles (
  id UUID PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_system BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS permissions (
  code TEXT PRIMARY KEY,
  module TEXT NOT NULL,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_code TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_code)
);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  email TEXT UNIQUE,
  phone TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  pin_hash TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  text_scale INTEGER NOT NULL DEFAULT 100 CHECK (text_scale IN (100, 115, 130)),
  default_location_id UUID REFERENCES locations(id),
  last_login_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_roles (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  location_id UUID REFERENCES locations(id),
  assigned_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_roles_scope
  ON user_roles (user_id, role_id, COALESCE(location_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS idx_user_roles_user ON user_roles(user_id);

CREATE TABLE IF NOT EXISTS devices (
  id UUID PRIMARY KEY,
  device_code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  location_id UUID NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REVOKED')),
  public_fingerprint TEXT NOT NULL,
  receipt_block_prefix TEXT UNIQUE NOT NULL,
  receipt_next_seq BIGINT NOT NULL DEFAULT 1,
  offline_token_hash TEXT,
  registered_by UUID REFERENCES users(id),
  approved_by UUID REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_devices_location ON devices(location_id);

CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY,
  token_hash TEXT UNIQUE NOT NULL,
  csrf_token TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active_location_id UUID REFERENCES locations(id),
  device_id UUID REFERENCES devices(id),
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS document_sequences (
  id UUID PRIMARY KEY,
  doc_type TEXT NOT NULL,
  location_id UUID REFERENCES locations(id),
  period_key TEXT NOT NULL,
  next_number BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_document_sequences_key
  ON document_sequences (doc_type, COALESCE(location_id, '00000000-0000-0000-0000-000000000000'::uuid), period_key);

CREATE TABLE IF NOT EXISTS setting_definition (
  id TEXT PRIMARY KEY,
  setting_group TEXT NOT NULL,
  label TEXT NOT NULL,
  description TEXT NOT NULL,
  data_type TEXT NOT NULL,
  allowed_scopes JSONB NOT NULL,
  allowed_values JSONB,
  default_value JSONB NOT NULL,
  view_permission TEXT NOT NULL,
  edit_permission TEXT NOT NULL,
  security_sensitive BOOLEAN NOT NULL DEFAULT FALSE,
  locked_after_go_live BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS setting_value (
  id UUID PRIMARY KEY,
  setting_id TEXT NOT NULL REFERENCES setting_definition(id),
  scope TEXT NOT NULL CHECK (scope IN ('SYSTEM', 'LOCATION')),
  location_id UUID REFERENCES locations(id),
  value JSONB NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (scope = 'SYSTEM' AND location_id IS NULL)
    OR (scope = 'LOCATION' AND location_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_setting_value_scope
  ON setting_value (setting_id, scope, COALESCE(location_id, '00000000-0000-0000-0000-000000000000'::uuid));

CREATE TABLE IF NOT EXISTS setting_history (
  id UUID PRIMARY KEY,
  setting_id TEXT NOT NULL REFERENCES setting_definition(id),
  scope TEXT NOT NULL,
  location_id UUID REFERENCES locations(id),
  old_value JSONB,
  new_value JSONB NOT NULL,
  version INTEGER NOT NULL,
  changed_by UUID REFERENCES users(id),
  reason TEXT NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_setting_history_setting ON setting_history(setting_id, changed_at DESC);

DROP TRIGGER IF EXISTS trg_setting_history_immutable ON setting_history;
CREATE TRIGGER trg_setting_history_immutable
  BEFORE UPDATE OR DELETE ON setting_history
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

CREATE TABLE IF NOT EXISTS audit_log (
  seq BIGSERIAL PRIMARY KEY,
  id UUID UNIQUE NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_user_id UUID REFERENCES users(id),
  actor_username TEXT NOT NULL DEFAULT 'SYSTEM',
  actor_roles JSONB NOT NULL DEFAULT '[]'::jsonb,
  device_id UUID REFERENCES devices(id),
  location_id UUID REFERENCES locations(id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('SUCCESS', 'DENIED', 'FAILURE')),
  ip_address TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_log_occurred ON audit_log(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_actor ON audit_log(actor_user_id);

DROP TRIGGER IF EXISTS trg_audit_log_immutable ON audit_log;
CREATE TRIGGER trg_audit_log_immutable
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

CREATE TABLE IF NOT EXISTS idempotency_records (
  idempotency_key TEXT PRIMARY KEY,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  user_id UUID REFERENCES users(id),
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY,
  recipient_user_id UUID REFERENCES users(id),
  recipient_role_code TEXT,
  location_id UUID REFERENCES locations(id),
  severity TEXT NOT NULL CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS background_jobs (
  id UUID PRIMARY KEY,
  job_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  run_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_background_jobs_pending ON background_jobs(status, run_after);
`;

export const PHASE1_CATALOGUE_LEDGER_SQL = `
CREATE TABLE IF NOT EXISTS categories (
  id UUID PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS dosage_forms (
  id UUID PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  base_unit TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS generics (
  id UUID PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  therapeutic_class TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_generics_name ON generics(LOWER(name));

CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY,
  sku TEXT UNIQUE NOT NULL,
  generic_id UUID NOT NULL REFERENCES generics(id),
  brand_name TEXT NOT NULL,
  strength TEXT NOT NULL DEFAULT '',
  dosage_form_id UUID NOT NULL REFERENCES dosage_forms(id),
  category_id UUID NOT NULL REFERENCES categories(id),
  base_unit TEXT NOT NULL,
  control_class TEXT NOT NULL CHECK (control_class IN ('OTC', 'PRESCRIPTION_ONLY', 'CONTROLLED')),
  requires_batch BOOLEAN,
  requires_expiry BOOLEAN,
  manufacturer TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES users(id),
  approved_by UUID REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_products_generic ON products(generic_id);
CREATE INDEX IF NOT EXISTS idx_products_brand ON products(LOWER(brand_name));

CREATE TABLE IF NOT EXISTS product_packs (
  id UUID PRIMARY KEY,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  pack_name TEXT NOT NULL,
  units_per_pack NUMERIC(14,4) NOT NULL CHECK (units_per_pack > 0),
  version INTEGER NOT NULL DEFAULT 1,
  effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  effective_to TIMESTAMPTZ,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_product_packs_product ON product_packs(product_id, is_active);

CREATE TABLE IF NOT EXISTS product_barcodes (
  id UUID PRIMARY KEY,
  barcode TEXT UNIQUE NOT NULL,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  pack_id UUID REFERENCES product_packs(id),
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_product_barcodes_product ON product_barcodes(product_id);

CREATE TABLE IF NOT EXISTS product_location_levels (
  id UUID PRIMARY KEY,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  location_id UUID NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  min_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  max_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  par_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  reorder_point_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  lead_time_days INTEGER NOT NULL DEFAULT 7,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, location_id)
);

CREATE TABLE IF NOT EXISTS batches (
  id UUID PRIMARY KEY,
  product_id UUID NOT NULL REFERENCES products(id),
  lot_number TEXT NOT NULL,
  expiry_date DATE,
  manufacture_date DATE,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'QUARANTINED', 'RECALLED', 'EXPIRED', 'DEPLETED')),
  unit_cost NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  supplier_id UUID,
  recall_reason TEXT,
  recalled_at TIMESTAMPTZ,
  recalled_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, lot_number)
);

CREATE INDEX IF NOT EXISTS idx_batches_product_expiry ON batches(product_id, expiry_date ASC);
CREATE INDEX IF NOT EXISTS idx_batches_status ON batches(status);

CREATE TABLE IF NOT EXISTS stock_movement (
  seq BIGSERIAL PRIMARY KEY,
  id UUID UNIQUE NOT NULL,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  business_date DATE NOT NULL DEFAULT CURRENT_DATE,
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  quantity_base NUMERIC(14,4) NOT NULL CHECK (quantity_base > 0),
  from_location_id UUID NOT NULL REFERENCES locations(id),
  from_state TEXT NOT NULL CHECK (from_state IN ('AVAILABLE', 'RESERVED', 'IN_TRANSIT', 'QUARANTINED', 'RECALLED', 'EXPIRED', 'DAMAGED')),
  to_location_id UUID NOT NULL REFERENCES locations(id),
  to_state TEXT NOT NULL CHECK (to_state IN ('AVAILABLE', 'RESERVED', 'IN_TRANSIT', 'QUARANTINED', 'RECALLED', 'EXPIRED', 'DAMAGED')),
  unit_cost NUMERIC(14,4) NOT NULL DEFAULT 0,
  movement_type TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id UUID,
  source_line_id UUID,
  reference_number TEXT NOT NULL DEFAULT '',
  pack_id UUID REFERENCES product_packs(id),
  pack_conversion_used NUMERIC(14,4) NOT NULL DEFAULT 1,
  reverses_id UUID REFERENCES stock_movement(id),
  before_from_balance NUMERIC(14,4) NOT NULL DEFAULT 0,
  after_from_balance NUMERIC(14,4) NOT NULL DEFAULT 0,
  before_to_balance NUMERIC(14,4) NOT NULL DEFAULT 0,
  after_to_balance NUMERIC(14,4) NOT NULL DEFAULT 0,
  user_id UUID REFERENCES users(id),
  device_id UUID REFERENCES devices(id),
  idempotency_key TEXT UNIQUE,
  exception_flag BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT NOT NULL DEFAULT '',
  policy_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_stock_movement_product ON stock_movement(product_id, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movement_batch ON stock_movement(batch_id, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movement_from_loc ON stock_movement(from_location_id, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movement_to_loc ON stock_movement(to_location_id, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movement_source ON stock_movement(source_type, source_id);

DROP TRIGGER IF EXISTS trg_stock_movement_immutable ON stock_movement;
CREATE TRIGGER trg_stock_movement_immutable
  BEFORE UPDATE OR DELETE ON stock_movement
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

CREATE TABLE IF NOT EXISTS stock_balance (
  id UUID PRIMARY KEY,
  location_id UUID NOT NULL REFERENCES locations(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  state TEXT NOT NULL CHECK (state IN ('AVAILABLE', 'RESERVED', 'IN_TRANSIT', 'QUARANTINED', 'RECALLED', 'EXPIRED', 'DAMAGED')),
  quantity_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  avg_unit_cost NUMERIC(14,4) NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (location_id, batch_id, state)
);

CREATE INDEX IF NOT EXISTS idx_stock_balance_loc_prod ON stock_balance(location_id, product_id, state);
CREATE INDEX IF NOT EXISTS idx_stock_balance_batch ON stock_balance(batch_id);

CREATE TABLE IF NOT EXISTS stock_reservations (
  id UUID PRIMARY KEY,
  location_id UUID NOT NULL REFERENCES locations(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  quantity_base NUMERIC(14,4) NOT NULL CHECK (quantity_base > 0),
  source_type TEXT NOT NULL,
  source_id UUID NOT NULL,
  source_line_id UUID,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'CONSUMED', 'RELEASED', 'EXPIRED')),
  expires_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stock_reservations_active ON stock_reservations(location_id, product_id, status);

CREATE TABLE IF NOT EXISTS opening_stock_imports (
  id UUID PRIMARY KEY,
  document_number TEXT UNIQUE NOT NULL,
  location_id UUID NOT NULL REFERENCES locations(id),
  notes TEXT NOT NULL DEFAULT '',
  total_lines INTEGER NOT NULL DEFAULT 0,
  total_value NUMERIC(14,2) NOT NULL DEFAULT 0,
  posted_by UUID REFERENCES users(id),
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

export const PHASE2_STORE_ORDERING_SQL = `
-- M5 Procurement
CREATE TABLE IF NOT EXISTS suppliers (
  id UUID PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  payment_terms_days INTEGER NOT NULL DEFAULT 30,
  licence_number TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'INACTIVE')),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS purchase_requisitions (
  id UUID PRIMARY KEY,
  document_number TEXT UNIQUE NOT NULL,
  location_id UUID NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CONVERTED', 'CANCELLED')),
  notes TEXT NOT NULL DEFAULT '',
  created_by UUID NOT NULL REFERENCES users(id),
  approved_by UUID REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS purchase_requisition_lines (
  id UUID PRIMARY KEY,
  pr_id UUID NOT NULL REFERENCES purchase_requisitions(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  pack_id UUID REFERENCES product_packs(id),
  pack_conversion_used NUMERIC(14,4) NOT NULL DEFAULT 1,
  requested_qty_base NUMERIC(14,4) NOT NULL CHECK (requested_qty_base > 0),
  estimated_unit_cost NUMERIC(14,4) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id UUID PRIMARY KEY,
  document_number TEXT UNIQUE NOT NULL,
  supplier_id UUID NOT NULL REFERENCES suppliers(id),
  pr_id UUID REFERENCES purchase_requisitions(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED')),
  expected_date DATE,
  total_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  created_by UUID NOT NULL REFERENCES users(id),
  approved_by UUID REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id UUID PRIMARY KEY,
  po_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  pack_id UUID REFERENCES product_packs(id),
  pack_conversion_used NUMERIC(14,4) NOT NULL DEFAULT 1,
  ordered_qty_base NUMERIC(14,4) NOT NULL CHECK (ordered_qty_base > 0),
  received_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  unit_cost_base NUMERIC(14,4) NOT NULL CHECK (unit_cost_base >= 0),
  line_total NUMERIC(14,2) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS grns (
  id UUID PRIMARY KEY,
  document_number TEXT UNIQUE NOT NULL,
  po_id UUID REFERENCES purchase_orders(id),
  supplier_id UUID NOT NULL REFERENCES suppliers(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  delivery_note_ref TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('DRAFT', 'POSTED')),
  total_accepted_value NUMERIC(14,2) NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  received_by UUID NOT NULL REFERENCES users(id),
  approved_by UUID REFERENCES users(id),
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS grn_lines (
  id UUID PRIMARY KEY,
  grn_id UUID NOT NULL REFERENCES grns(id) ON DELETE CASCADE,
  po_line_id UUID REFERENCES purchase_order_lines(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID REFERENCES batches(id),
  lot_number TEXT NOT NULL,
  expiry_date DATE,
  pack_id UUID REFERENCES product_packs(id),
  pack_conversion_used NUMERIC(14,4) NOT NULL DEFAULT 1,
  accepted_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (accepted_qty_base >= 0),
  damaged_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (damaged_qty_base >= 0),
  rejected_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (rejected_qty_base >= 0),
  unit_cost_base NUMERIC(14,4) NOT NULL CHECK (unit_cost_base >= 0),
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS supplier_returns (
  id UUID PRIMARY KEY,
  document_number TEXT UNIQUE NOT NULL,
  supplier_id UUID NOT NULL REFERENCES suppliers(id),
  grn_id UUID REFERENCES grns(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL CHECK (status IN ('DRAFT', 'POSTED')),
  reason TEXT NOT NULL,
  expected_credit_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_by UUID NOT NULL REFERENCES users(id),
  approved_by UUID REFERENCES users(id),
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS supplier_return_lines (
  id UUID PRIMARY KEY,
  return_id UUID NOT NULL REFERENCES supplier_returns(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  source_state TEXT NOT NULL CHECK (source_state IN ('AVAILABLE', 'QUARANTINED', 'DAMAGED', 'RECALLED', 'EXPIRED')),
  qty_base NUMERIC(14,4) NOT NULL CHECK (qty_base > 0),
  unit_cost_base NUMERIC(14,4) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS drug_loans (
  id UUID PRIMARY KEY,
  document_number TEXT UNIQUE NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('IN', 'OUT')),
  counterparty_name TEXT NOT NULL,
  location_id UUID NOT NULL REFERENCES locations(id),
  due_date DATE,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'PARTIALLY_RETURNED', 'CLOSED')),
  notes TEXT NOT NULL DEFAULT '',
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS drug_loan_lines (
  id UUID PRIMARY KEY,
  loan_id UUID NOT NULL REFERENCES drug_loans(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  loaned_qty_base NUMERIC(14,4) NOT NULL CHECK (loaned_qty_base > 0),
  returned_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  unit_cost_base NUMERIC(14,4) NOT NULL DEFAULT 0
);

-- M6 Unified Departmental Requisitions & Unit-to-Unit Transfers
CREATE TABLE IF NOT EXISTS requisitions (
  id UUID PRIMARY KEY,
  document_number TEXT UNIQUE NOT NULL,
  order_kind TEXT NOT NULL CHECK (order_kind IN (
    'UNIT_TO_STORE', 'DISPENSARY_TO_UNIT', 'DISPENSARY_TO_STORE',
    'WARD_TO_UNIT', 'EMERGENCY', 'THEATRE',
    'UNIT_TRANSFER_REQUEST', 'UNIT_TRANSFER_OFFER', 'RETURN_TO_STORE'
  )),
  requesting_location_id UUID NOT NULL REFERENCES locations(id),
  supplying_location_id UUID NOT NULL REFERENCES locations(id),
  priority TEXT NOT NULL DEFAULT 'ROUTINE' CHECK (priority IN ('ROUTINE', 'EMERGENCY')),
  status TEXT NOT NULL CHECK (status IN (
    'DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED',
    'UNDER_REVIEW', 'PICKING', 'ISSUED', 'PARTIALLY_ISSUED',
    'RECEIVED', 'DISCREPANCY', 'RESOLVED', 'CLOSED', 'CANCELLED'
  )),
  policy_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  notes TEXT NOT NULL DEFAULT '',
  created_by UUID NOT NULL REFERENCES users(id),
  submitted_at TIMESTAMPTZ,
  approved_by UUID REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_requisitions_locs ON requisitions(requesting_location_id, supplying_location_id, status);

CREATE TABLE IF NOT EXISTS requisition_lines (
  id UUID PRIMARY KEY,
  requisition_id UUID NOT NULL REFERENCES requisitions(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  pack_id UUID REFERENCES product_packs(id),
  pack_conversion_used NUMERIC(14,4) NOT NULL DEFAULT 1,
  requested_qty_base NUMERIC(14,4) NOT NULL CHECK (requested_qty_base > 0),
  approved_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (approved_qty_base >= 0),
  issued_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (issued_qty_base >= 0),
  received_accepted_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  received_short_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  received_damaged_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  received_rejected_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  backorder_action TEXT NOT NULL DEFAULT 'NONE' CHECK (backorder_action IN ('NONE', 'BACKORDER', 'CLOSE_SHORT')),
  reduction_reason TEXT NOT NULL DEFAULT '',
  unit_selling_price_at_issue NUMERIC(14,2),
  price_version_id UUID
);

CREATE TABLE IF NOT EXISTS requisition_history (
  id UUID PRIMARY KEY,
  requisition_id UUID NOT NULL REFERENCES requisitions(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_user_id UUID REFERENCES users(id),
  actor_username TEXT NOT NULL DEFAULT 'SYSTEM',
  reason TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_requisition_history_immutable ON requisition_history;
CREATE TRIGGER trg_requisition_history_immutable
  BEFORE UPDATE OR DELETE ON requisition_history
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

CREATE TABLE IF NOT EXISTS stock_issues (
  id UUID PRIMARY KEY,
  document_number TEXT UNIQUE NOT NULL,
  requisition_id UUID NOT NULL REFERENCES requisitions(id),
  from_location_id UUID NOT NULL REFERENCES locations(id),
  to_location_id UUID NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL CHECK (status IN ('IN_TRANSIT', 'RECEIVED', 'DISCREPANCY')),
  picked_by UUID NOT NULL REFERENCES users(id),
  issued_by UUID NOT NULL REFERENCES users(id),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stock_issue_lines (
  id UUID PRIMARY KEY,
  issue_id UUID NOT NULL REFERENCES stock_issues(id) ON DELETE CASCADE,
  requisition_line_id UUID NOT NULL REFERENCES requisition_lines(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  qty_base NUMERIC(14,4) NOT NULL CHECK (qty_base > 0),
  unit_cost_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  unit_selling_price_at_issue NUMERIC(14,2)
);

CREATE TABLE IF NOT EXISTS stock_receipts (
  id UUID PRIMARY KEY,
  document_number TEXT UNIQUE NOT NULL,
  requisition_id UUID NOT NULL REFERENCES requisitions(id),
  issue_id UUID NOT NULL REFERENCES stock_issues(id),
  receiving_location_id UUID NOT NULL REFERENCES locations(id),
  notes TEXT NOT NULL DEFAULT '',
  received_by UUID NOT NULL REFERENCES users(id),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stock_receipt_lines (
  id UUID PRIMARY KEY,
  receipt_id UUID NOT NULL REFERENCES stock_receipts(id) ON DELETE CASCADE,
  issue_line_id UUID NOT NULL REFERENCES stock_issue_lines(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  accepted_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (accepted_qty_base >= 0),
  short_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (short_qty_base >= 0),
  damaged_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (damaged_qty_base >= 0),
  rejected_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (rejected_qty_base >= 0),
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS stock_discrepancies (
  id UUID PRIMARY KEY,
  requisition_id UUID NOT NULL REFERENCES requisitions(id),
  receipt_id UUID NOT NULL REFERENCES stock_receipts(id),
  issue_line_id UUID NOT NULL REFERENCES stock_issue_lines(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  discrepancy_type TEXT NOT NULL CHECK (discrepancy_type IN ('SHORT', 'DAMAGED', 'REJECTED')),
  qty_base NUMERIC(14,4) NOT NULL CHECK (qty_base > 0),
  unit_cost_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'RESOLVED_WRITEOFF', 'RESOLVED_RETURNED', 'RESOLVED_CREDIT_ISSUED')),
  resolution_notes TEXT NOT NULL DEFAULT '',
  resolved_by UUID REFERENCES users(id),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Internal Invoices & Credit Notes (Immutable!)
CREATE TABLE IF NOT EXISTS internal_invoices (
  id UUID PRIMARY KEY,
  invoice_number TEXT UNIQUE NOT NULL,
  from_location_id UUID NOT NULL REFERENCES locations(id),
  to_location_id UUID NOT NULL REFERENCES locations(id),
  requisition_id UUID NOT NULL REFERENCES requisitions(id),
  issue_id UUID REFERENCES stock_issues(id),
  receipt_id UUID REFERENCES stock_receipts(id),
  price_basis TEXT NOT NULL,
  total_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by UUID REFERENCES users(id)
);

DROP TRIGGER IF EXISTS trg_internal_invoices_immutable ON internal_invoices;
CREATE TRIGGER trg_internal_invoices_immutable
  BEFORE UPDATE OR DELETE ON internal_invoices
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

CREATE TABLE IF NOT EXISTS internal_invoice_lines (
  id UUID PRIMARY KEY,
  invoice_id UUID NOT NULL REFERENCES internal_invoices(id) ON DELETE CASCADE,
  receipt_line_id UUID UNIQUE REFERENCES stock_receipt_lines(id),
  issue_line_id UUID REFERENCES stock_issue_lines(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  expiry_date DATE,
  qty_base NUMERIC(14,4) NOT NULL CHECK (qty_base > 0),
  unit_price NUMERIC(14,4) NOT NULL DEFAULT 0,
  line_amount NUMERIC(14,2) NOT NULL DEFAULT 0
);

DROP TRIGGER IF EXISTS trg_internal_invoice_lines_immutable ON internal_invoice_lines;
CREATE TRIGGER trg_internal_invoice_lines_immutable
  BEFORE UPDATE OR DELETE ON internal_invoice_lines
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

CREATE TABLE IF NOT EXISTS internal_credit_notes (
  id UUID PRIMARY KEY,
  credit_note_number TEXT UNIQUE NOT NULL,
  invoice_id UUID NOT NULL REFERENCES internal_invoices(id),
  note_type TEXT NOT NULL CHECK (note_type IN ('CREDIT', 'DEBIT')),
  reason TEXT NOT NULL,
  total_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_internal_credit_notes_immutable ON internal_credit_notes;
CREATE TRIGGER trg_internal_credit_notes_immutable
  BEFORE UPDATE OR DELETE ON internal_credit_notes
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

-- Print Job Audit Trail (TP-05: reprints marked DUPLICATE and logged)
CREATE TABLE IF NOT EXISTS print_jobs (
  id UUID PRIMARY KEY,
  document_type TEXT NOT NULL,
  document_id UUID NOT NULL,
  document_number TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('THERMAL_80MM', 'THERMAL_58MM', 'A4', 'LABEL')),
  copy_number INTEGER NOT NULL DEFAULT 1,
  is_duplicate BOOLEAN NOT NULL DEFAULT FALSE,
  printed_by UUID REFERENCES users(id),
  device_id UUID REFERENCES devices(id),
  printed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_print_jobs_doc ON print_jobs(document_type, document_id);
`;

export const PHASE3_PRICING_POS_SQL = `
-- M7 Pricing (Unit Dispensary Price Lists & Payer Tariffs)
CREATE TABLE IF NOT EXISTS price_versions (
  id UUID PRIMARY KEY,
  unit_id UUID NOT NULL REFERENCES locations(id),
  product_id UUID NOT NULL REFERENCES products(id),
  pack_id UUID REFERENCES product_packs(id),
  pack_price NUMERIC(14,2),
  unit_price NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0),
  version_number INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'ACTIVE', 'SUPERSEDED', 'REJECTED')),
  effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  effective_to TIMESTAMPTZ,
  below_cost_warning BOOLEAN NOT NULL DEFAULT FALSE,
  reference_cost NUMERIC(14,4) NOT NULL DEFAULT 0,
  set_by UUID NOT NULL REFERENCES users(id),
  approved_by UUID REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_price_versions_one_active
  ON price_versions (unit_id, product_id, COALESCE(pack_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_price_versions_lookup ON price_versions(unit_id, product_id, status);

CREATE TABLE IF NOT EXISTS payer_tariffs (
  id UUID PRIMARY KEY,
  payer_code TEXT NOT NULL,
  payer_name TEXT NOT NULL,
  product_id UUID NOT NULL REFERENCES products(id),
  pack_id UUID REFERENCES product_packs(id),
  unit_price NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0),
  pack_price NUMERIC(14,2),
  effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  effective_to TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- M8 POS & Finance
CREATE TABLE IF NOT EXISTS cashier_shifts (
  id UUID PRIMARY KEY,
  shift_number TEXT UNIQUE NOT NULL,
  location_id UUID NOT NULL REFERENCES locations(id),
  cashier_user_id UUID NOT NULL REFERENCES users(id),
  device_id UUID REFERENCES devices(id),
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'CLOSED', 'RECONCILED')),
  opening_float NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (opening_float >= 0),
  expected_cash NUMERIC(14,2) NOT NULL DEFAULT 0,
  counted_cash NUMERIC(14,2),
  cash_variance NUMERIC(14,2),
  total_sales NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_refunds NUMERIC(14,2) NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  closed_by UUID REFERENCES users(id),
  reconciled_by UUID REFERENCES users(id),
  reconciled_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_cashier_shifts_loc ON cashier_shifts(location_id, cashier_user_id, status);

CREATE TABLE IF NOT EXISTS sales (
  id UUID PRIMARY KEY,
  receipt_number TEXT UNIQUE NOT NULL,
  location_id UUID NOT NULL REFERENCES locations(id),
  unit_id UUID NOT NULL REFERENCES locations(id),
  shift_id UUID REFERENCES cashier_shifts(id),
  device_id UUID REFERENCES devices(id),
  sale_type TEXT NOT NULL DEFAULT 'OTC' CHECK (sale_type IN ('OTC', 'PRESCRIPTION', 'CREDIT', 'INSURANCE')),
  patient_id UUID,
  customer_name TEXT NOT NULL DEFAULT 'Walk-in Customer',
  prescription_id UUID,
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  discount_reason TEXT NOT NULL DEFAULT '',
  total_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  change_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  balance_due NUMERIC(14,2) NOT NULL DEFAULT 0,
  price_list_version TEXT NOT NULL DEFAULT '',
  is_offline_sale BOOLEAN NOT NULL DEFAULT FALSE,
  offline_exception BOOLEAN NOT NULL DEFAULT FALSE,
  policy_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  cashier_user_id UUID NOT NULL REFERENCES users(id),
  idempotency_key TEXT UNIQUE,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sales_loc_date ON sales(location_id, completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_shift ON sales(shift_id);

-- Completed sales are strictly immutable (no role may edit or delete)
DROP TRIGGER IF EXISTS trg_sales_immutable ON sales;
CREATE TRIGGER trg_sales_immutable
  BEFORE UPDATE OR DELETE ON sales
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

CREATE TABLE IF NOT EXISTS sale_lines (
  id UUID PRIMARY KEY,
  sale_id UUID NOT NULL REFERENCES sales(id),
  product_id UUID NOT NULL REFERENCES products(id),
  pack_id UUID REFERENCES product_packs(id),
  pack_conversion_used NUMERIC(14,4) NOT NULL DEFAULT 1,
  quantity_sold NUMERIC(14,4) NOT NULL CHECK (quantity_sold > 0),
  quantity_base NUMERIC(14,4) NOT NULL CHECK (quantity_base > 0),
  price_version_id UUID REFERENCES price_versions(id),
  unit_price NUMERIC(14,2) NOT NULL,
  line_subtotal NUMERIC(14,2) NOT NULL,
  line_discount NUMERIC(14,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(14,2) NOT NULL
);

DROP TRIGGER IF EXISTS trg_sale_lines_immutable ON sale_lines;
CREATE TRIGGER trg_sale_lines_immutable
  BEFORE UPDATE OR DELETE ON sale_lines
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

CREATE TABLE IF NOT EXISTS sale_line_batches (
  id UUID PRIMARY KEY,
  sale_line_id UUID NOT NULL REFERENCES sale_lines(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  qty_base NUMERIC(14,4) NOT NULL CHECK (qty_base > 0),
  unit_cost_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  movement_id UUID NOT NULL REFERENCES stock_movement(id)
);

DROP TRIGGER IF EXISTS trg_sale_line_batches_immutable ON sale_line_batches;
CREATE TRIGGER trg_sale_line_batches_immutable
  BEFORE UPDATE OR DELETE ON sale_line_batches
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY,
  payment_ref TEXT UNIQUE NOT NULL,
  sale_id UUID NOT NULL REFERENCES sales(id),
  shift_id UUID REFERENCES cashier_shifts(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  method TEXT NOT NULL CHECK (method IN ('CASH', 'CARD', 'TRANSFER', 'INSURANCE', 'CREDIT')),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  external_reference TEXT NOT NULL DEFAULT '',
  payer_auth_code TEXT NOT NULL DEFAULT '',
  received_by UUID NOT NULL REFERENCES users(id),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payments_shift ON payments(shift_id);
CREATE INDEX IF NOT EXISTS idx_payments_sale ON payments(sale_id);

DROP TRIGGER IF EXISTS trg_payments_immutable ON payments;
CREATE TRIGGER trg_payments_immutable
  BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

CREATE TABLE IF NOT EXISTS sale_returns_refunds (
  id UUID PRIMARY KEY,
  refund_number TEXT UNIQUE NOT NULL,
  sale_id UUID NOT NULL REFERENCES sales(id),
  shift_id UUID REFERENCES cashier_shifts(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  reason TEXT NOT NULL,
  refund_method TEXT NOT NULL CHECK (refund_method IN ('CASH', 'CARD', 'TRANSFER', 'CREDIT_NOTE')),
  refund_amount NUMERIC(14,2) NOT NULL CHECK (refund_amount > 0),
  status TEXT NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'COMPLETED', 'REJECTED')),
  requested_by UUID NOT NULL REFERENCES users(id),
  approved_by UUID REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sale_return_lines (
  id UUID PRIMARY KEY,
  refund_id UUID NOT NULL REFERENCES sale_returns_refunds(id) ON DELETE CASCADE,
  sale_line_id UUID NOT NULL REFERENCES sale_lines(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  qty_base NUMERIC(14,4) NOT NULL CHECK (qty_base > 0),
  refund_amount NUMERIC(14,2) NOT NULL CHECK (refund_amount >= 0),
  movement_id UUID REFERENCES stock_movement(id)
);

CREATE TABLE IF NOT EXISTS held_sales (
  id UUID PRIMARY KEY,
  hold_ref TEXT UNIQUE NOT NULL,
  location_id UUID NOT NULL REFERENCES locations(id),
  user_id UUID NOT NULL REFERENCES users(id),
  customer_name TEXT NOT NULL DEFAULT 'Walk-in Customer',
  payload JSONB NOT NULL,
  reserves_stock BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL CHECK (status IN ('HELD', 'RESUMED', 'CANCELLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS quotations (
  id UUID PRIMARY KEY,
  quote_number TEXT UNIQUE NOT NULL,
  location_id UUID NOT NULL REFERENCES locations(id),
  customer_name TEXT NOT NULL DEFAULT 'Walk-in Customer',
  total_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  valid_until DATE,
  payload JSONB NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS receivables (
  id UUID PRIMARY KEY,
  sale_id UUID UNIQUE NOT NULL REFERENCES sales(id),
  patient_id UUID,
  customer_name TEXT NOT NULL,
  location_id UUID NOT NULL REFERENCES locations(id),
  original_amount NUMERIC(14,2) NOT NULL,
  paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  balance_due NUMERIC(14,2) NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'PARTIAL', 'SETTLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

export const PHASE4_6_CONTROL_EOD_SYNC_SQL = `
-- Walk-in POS customer sex attribute
ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS customer_sex TEXT NOT NULL DEFAULT 'UNSPECIFIED'
  CHECK (customer_sex IN ('MALE', 'FEMALE', 'OTHER', 'UNSPECIFIED'));

-- Automated Dispensary -> Parent Unit End-of-Day Summary (Sales, Cash, Stock & Unit Daily Supply)
CREATE TABLE IF NOT EXISTS dispensary_eod_summaries (
  id UUID PRIMARY KEY,
  summary_number TEXT UNIQUE NOT NULL,
  dispensary_location_id UUID NOT NULL REFERENCES locations(id),
  parent_unit_id UUID NOT NULL REFERENCES locations(id),
  shift_id UUID REFERENCES cashier_shifts(id),
  business_date DATE NOT NULL,
  trigger_source TEXT NOT NULL CHECK (trigger_source IN ('SHIFT_CLOSE_AUTO', 'MANUAL_SEND')),
  sales_count INTEGER NOT NULL DEFAULT 0,
  gross_sales NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_discounts NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_refunds NUMERIC(14,2) NOT NULL DEFAULT 0,
  net_sales NUMERIC(14,2) NOT NULL DEFAULT 0,
  cash_collected NUMERIC(14,2) NOT NULL DEFAULT 0,
  card_collected NUMERIC(14,2) NOT NULL DEFAULT 0,
  transfer_collected NUMERIC(14,2) NOT NULL DEFAULT 0,
  other_collected NUMERIC(14,2) NOT NULL DEFAULT 0,
  expected_cash NUMERIC(14,2) NOT NULL DEFAULT 0,
  counted_cash NUMERIC(14,2),
  cash_variance NUMERIC(14,2),
  closing_stock_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  closing_stock_selling_value NUMERIC(14,2) NOT NULL DEFAULT 0,
  unit_supply_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  unit_supply_cost_value NUMERIC(14,2) NOT NULL DEFAULT 0,
  unit_supply_selling_value NUMERIC(14,2) NOT NULL DEFAULT 0,
  stock_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  unit_supply_lines JSONB NOT NULL DEFAULT '[]'::jsonb,
  sent_by UUID NOT NULL REFERENCES users(id),
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  acknowledged_by UUID REFERENCES users(id),
  acknowledged_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_eod_summaries_unit_date
  ON dispensary_eod_summaries(parent_unit_id, business_date DESC);
CREATE INDEX IF NOT EXISTS idx_eod_summaries_disp_date
  ON dispensary_eod_summaries(dispensary_location_id, business_date DESC);

-- M10 Stocktaking, Adjustments, Recalls & Supplier 3-Way Invoice Match
CREATE TABLE IF NOT EXISTS stock_counts (
  id UUID PRIMARY KEY,
  count_number TEXT UNIQUE NOT NULL,
  location_id UUID NOT NULL REFERENCES locations(id),
  count_type TEXT NOT NULL CHECK (count_type IN ('FULL', 'CYCLE')),
  is_blind BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL CHECK (status IN ('IN_PROGRESS', 'COUNTED', 'VERIFIED', 'APPROVED', 'POSTED', 'CANCELLED')),
  notes TEXT NOT NULL DEFAULT '',
  started_by UUID NOT NULL REFERENCES users(id),
  verified_by UUID REFERENCES users(id),
  verified_at TIMESTAMPTZ,
  approved_by UUID REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stock_count_lines (
  id UUID PRIMARY KEY,
  count_id UUID NOT NULL REFERENCES stock_counts(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  system_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  counted_qty_base NUMERIC(14,4),
  recount_qty_base NUMERIC(14,4),
  variance_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  unit_cost_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  variance_value NUMERIC(14,2) NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS stock_adjustments (
  id UUID PRIMARY KEY,
  adjustment_number TEXT UNIQUE NOT NULL,
  location_id UUID NOT NULL REFERENCES locations(id),
  stock_count_id UUID REFERENCES stock_counts(id),
  adjustment_type TEXT NOT NULL CHECK (adjustment_type IN ('STOCKTAKE_VARIANCE', 'DAMAGE_WRITEOFF', 'EXPIRY_WRITEOFF', 'MANUAL_ADJUSTMENT')),
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'POSTED', 'REJECTED')),
  total_value_impact NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_by UUID NOT NULL REFERENCES users(id),
  approved_by UUID REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stock_adjustment_lines (
  id UUID PRIMARY KEY,
  adjustment_id UUID NOT NULL REFERENCES stock_adjustments(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  source_state TEXT NOT NULL DEFAULT 'AVAILABLE',
  delta_qty_base NUMERIC(14,4) NOT NULL,
  unit_cost_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  movement_id UUID REFERENCES stock_movement(id)
);

CREATE TABLE IF NOT EXISTS batch_recalls (
  id UUID PRIMARY KEY,
  recall_number TEXT UNIQUE NOT NULL,
  batch_id UUID NOT NULL REFERENCES batches(id),
  product_id UUID NOT NULL REFERENCES products(id),
  reason TEXT NOT NULL,
  authority_ref TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'CLOSED')),
  trace_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  initiated_by UUID NOT NULL REFERENCES users(id),
  initiated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS supplier_invoices (
  id UUID PRIMARY KEY,
  invoice_number TEXT NOT NULL,
  supplier_id UUID NOT NULL REFERENCES suppliers(id),
  po_id UUID REFERENCES purchase_orders(id),
  grn_id UUID REFERENCES grns(id),
  invoice_date DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date DATE,
  invoice_amount NUMERIC(14,2) NOT NULL CHECK (invoice_amount >= 0),
  grn_expected_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  variance_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  match_status TEXT NOT NULL CHECK (match_status IN ('MATCHED', 'MISMATCH_HOLD', 'APPROVED_OVERRIDE', 'PAID')),
  paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  created_by UUID NOT NULL REFERENCES users(id),
  approved_by UUID REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (supplier_id, invoice_number)
);

CREATE TABLE IF NOT EXISTS supplier_payments (
  id UUID PRIMARY KEY,
  payment_ref TEXT UNIQUE NOT NULL,
  supplier_invoice_id UUID NOT NULL REFERENCES supplier_invoices(id),
  supplier_id UUID NOT NULL REFERENCES suppliers(id),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL,
  external_ref TEXT NOT NULL DEFAULT '',
  paid_by UUID NOT NULL REFERENCES users(id),
  paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_supplier_payments_immutable ON supplier_payments;
CREATE TRIGGER trg_supplier_payments_immutable
  BEFORE UPDATE OR DELETE ON supplier_payments
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

-- M11 Unit-to-Unit Reconciliation & Month Close Freeze
CREATE TABLE IF NOT EXISTS unit_reconciliation_statements (
  id UUID PRIMARY KEY,
  statement_number TEXT UNIQUE NOT NULL,
  unit_a_id UUID NOT NULL REFERENCES locations(id),
  unit_b_id UUID NOT NULL REFERENCES locations(id),
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('DRAFT', 'DISPUTED', 'CONFIRMED_LOCKED')),
  unit_a_confirmed_by UUID REFERENCES users(id),
  unit_a_confirmed_at TIMESTAMPTZ,
  unit_b_confirmed_by UUID REFERENCES users(id),
  unit_b_confirmed_at TIMESTAMPTZ,
  dispute_reason TEXT NOT NULL DEFAULT '',
  net_balance_a_to_b NUMERIC(14,2) NOT NULL DEFAULT 0,
  statement_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  prepared_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stock_periods (
  id UUID PRIMARY KEY,
  period_key TEXT UNIQUE NOT NULL, -- YYYY-MM
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'CLOSED')),
  closed_by UUID REFERENCES users(id),
  closed_at TIMESTAMPTZ,
  reopened_by UUID REFERENCES users(id),
  reopened_at TIMESTAMPTZ,
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS period_balances (
  id UUID PRIMARY KEY,
  period_id UUID NOT NULL REFERENCES stock_periods(id) ON DELETE CASCADE,
  location_id UUID NOT NULL REFERENCES locations(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  opening_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  received_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  transfers_in_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  returns_in_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  sales_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  transfers_out_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  returns_out_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  writeoffs_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  adjustments_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  closing_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  unit_cost_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  closing_cost_value NUMERIC(14,2) NOT NULL DEFAULT 0,
  UNIQUE (period_id, location_id, product_id, batch_id)
);

-- M12 Offline Synchronisation & Conflict Exception Queue
CREATE TABLE IF NOT EXISTS sync_operations (
  id UUID PRIMARY KEY,
  idempotency_key TEXT UNIQUE NOT NULL,
  device_id UUID NOT NULL REFERENCES devices(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  operation_type TEXT NOT NULL CHECK (operation_type IN ('POS_SALE', 'DRAFT_REQUISITION')),
  client_created_at TIMESTAMPTZ NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('APPLIED', 'APPLIED_WITH_EXCEPTION', 'REJECTED')),
  result_entity_id UUID,
  error_message TEXT NOT NULL DEFAULT '',
  processed_by UUID REFERENCES users(id),
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sync_operations_device ON sync_operations(device_id, processed_at DESC);

CREATE TABLE IF NOT EXISTS sync_conflicts (
  id UUID PRIMARY KEY,
  sync_operation_id UUID NOT NULL REFERENCES sync_operations(id),
  device_id UUID NOT NULL REFERENCES devices(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  conflict_type TEXT NOT NULL CHECK (conflict_type IN ('STOCK_SHORTFALL', 'PRICE_MISMATCH', 'LATE_MONTH_CLOSE', 'POLICY_VIOLATION')),
  severity TEXT NOT NULL CHECK (severity IN ('WARNING', 'CRITICAL')),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'RESOLVED')),
  resolution_notes TEXT NOT NULL DEFAULT '',
  resolved_by UUID REFERENCES users(id),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sync_conflicts_status ON sync_conflicts(status, location_id);
`;

const PHASE4_CLINICAL_CONTROLLED_SQL = `
-- M9 Clinical, Inpatient, Ward Dispensing & Controlled Drug (DDA) Register
CREATE TABLE IF NOT EXISTS patients (
  id UUID PRIMARY KEY,
  mrn TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  sex TEXT NOT NULL DEFAULT 'UNSPECIFIED' CHECK (sex IN ('MALE', 'FEMALE', 'OTHER', 'UNSPECIFIED')),
  date_of_birth DATE,
  phone_enc TEXT NOT NULL DEFAULT '',
  address_enc TEXT NOT NULL DEFAULT '',
  national_id_enc TEXT NOT NULL DEFAULT '',
  encryption_key_id TEXT NOT NULL DEFAULT 'k1',
  admission_status TEXT NOT NULL DEFAULT 'OUTPATIENT' CHECK (admission_status IN ('OUTPATIENT', 'INPATIENT', 'DISCHARGED')),
  ward_location_id UUID REFERENCES locations(id),
  bed_number TEXT NOT NULL DEFAULT '',
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_patients_name ON patients(full_name);
CREATE INDEX IF NOT EXISTS idx_patients_ward ON patients(ward_location_id, admission_status);

CREATE TABLE IF NOT EXISTS patient_allergies (
  id UUID PRIMARY KEY,
  patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  allergen_name TEXT NOT NULL,
  generic_id UUID REFERENCES generics(id),
  severity TEXT NOT NULL DEFAULT 'MODERATE' CHECK (severity IN ('MILD', 'MODERATE', 'SEVERE', 'ANAPHYLAXIS')),
  reaction TEXT NOT NULL DEFAULT '',
  recorded_by UUID NOT NULL REFERENCES users(id),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_patient_allergies_patient ON patient_allergies(patient_id);

CREATE TABLE IF NOT EXISTS prescriptions (
  id UUID PRIMARY KEY,
  rx_number TEXT UNIQUE NOT NULL,
  patient_id UUID NOT NULL REFERENCES patients(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  prescriber_name TEXT NOT NULL,
  prescriber_licence TEXT NOT NULL DEFAULT '',
  rx_type TEXT NOT NULL DEFAULT 'OUTPATIENT' CHECK (rx_type IN ('OUTPATIENT', 'INPATIENT', 'EMERGENCY')),
  status TEXT NOT NULL CHECK (status IN ('DRAFT', 'PENDING_VERIFICATION', 'VERIFIED', 'REJECTED', 'PAID_RESERVED', 'DISPENSED', 'CANCELLED')),
  verified_by UUID REFERENCES users(id),
  verified_at TIMESTAMPTZ,
  verification_notes TEXT NOT NULL DEFAULT '',
  override_reason TEXT NOT NULL DEFAULT '',
  sale_id UUID REFERENCES sales(id),
  policy_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_prescriptions_loc_status ON prescriptions(location_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_prescriptions_patient ON prescriptions(patient_id, created_at DESC);

CREATE TABLE IF NOT EXISTS prescription_lines (
  id UUID PRIMARY KEY,
  prescription_id UUID NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  pack_id UUID REFERENCES product_packs(id),
  quantity_base NUMERIC(14,4) NOT NULL CHECK (quantity_base > 0),
  dispensed_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  directions TEXT NOT NULL DEFAULT '',
  frequency TEXT NOT NULL DEFAULT '',
  duration_days INTEGER,
  allergy_overridden BOOLEAN NOT NULL DEFAULT FALSE,
  duplicate_overridden BOOLEAN NOT NULL DEFAULT FALSE,
  override_reason TEXT NOT NULL DEFAULT '',
  reservation_id UUID REFERENCES stock_reservations(id)
);

CREATE TABLE IF NOT EXISTS medication_orders (
  id UUID PRIMARY KEY,
  order_number TEXT UNIQUE NOT NULL,
  patient_id UUID NOT NULL REFERENCES patients(id),
  ward_location_id UUID NOT NULL REFERENCES locations(id),
  supplying_location_id UUID NOT NULL REFERENCES locations(id),
  prescriber_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ORDERED', 'PHARMACIST_REVIEWED', 'DISPENSED', 'PARTIALLY_RETURNED', 'COMPLETED', 'CANCELLED')),
  reviewed_by UUID REFERENCES users(id),
  reviewed_at TIMESTAMPTZ,
  review_notes TEXT NOT NULL DEFAULT '',
  policy_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_med_orders_ward ON medication_orders(ward_location_id, status);

CREATE TABLE IF NOT EXISTS medication_order_lines (
  id UUID PRIMARY KEY,
  medication_order_id UUID NOT NULL REFERENCES medication_orders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  quantity_base NUMERIC(14,4) NOT NULL CHECK (quantity_base > 0),
  dispensed_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  administered_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  returned_qty_base NUMERIC(14,4) NOT NULL DEFAULT 0,
  directions TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS dispenses (
  id UUID PRIMARY KEY,
  dispense_number TEXT UNIQUE NOT NULL,
  dispense_type TEXT NOT NULL CHECK (dispense_type IN ('OUTPATIENT_RX', 'INPATIENT_ORDER')),
  patient_id UUID NOT NULL REFERENCES patients(id),
  prescription_id UUID REFERENCES prescriptions(id),
  medication_order_id UUID REFERENCES medication_orders(id),
  sale_id UUID REFERENCES sales(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  destination_ward_id UUID REFERENCES locations(id),
  dispensed_by UUID NOT NULL REFERENCES users(id),
  witness_user_id UUID REFERENCES users(id),
  override_reason TEXT NOT NULL DEFAULT '',
  dispensed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dispenses_patient ON dispenses(patient_id, dispensed_at DESC);
CREATE INDEX IF NOT EXISTS idx_dispenses_loc ON dispenses(location_id, dispensed_at DESC);

DROP TRIGGER IF EXISTS trg_dispenses_immutable ON dispenses;
CREATE TRIGGER trg_dispenses_immutable
  BEFORE UPDATE OR DELETE ON dispenses
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

CREATE TABLE IF NOT EXISTS dispense_lines (
  id UUID PRIMARY KEY,
  dispense_id UUID NOT NULL REFERENCES dispenses(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  quantity_base NUMERIC(14,4) NOT NULL CHECK (quantity_base > 0),
  stock_movement_id UUID NOT NULL REFERENCES stock_movement(id),
  directions TEXT NOT NULL DEFAULT ''
);

DROP TRIGGER IF EXISTS trg_dispense_lines_immutable ON dispense_lines;
CREATE TRIGGER trg_dispense_lines_immutable
  BEFORE UPDATE OR DELETE ON dispense_lines
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

CREATE TABLE IF NOT EXISTS medication_administrations (
  id UUID PRIMARY KEY,
  medication_order_id UUID NOT NULL REFERENCES medication_orders(id),
  medication_order_line_id UUID NOT NULL REFERENCES medication_order_lines(id),
  patient_id UUID NOT NULL REFERENCES patients(id),
  ward_location_id UUID NOT NULL REFERENCES locations(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  qty_administered_base NUMERIC(14,4) NOT NULL CHECK (qty_administered_base > 0),
  stock_movement_id UUID NOT NULL REFERENCES stock_movement(id),
  administered_by UUID NOT NULL REFERENCES users(id),
  administered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notes TEXT NOT NULL DEFAULT ''
);

DROP TRIGGER IF EXISTS trg_med_admin_immutable ON medication_administrations;
CREATE TRIGGER trg_med_admin_immutable
  BEFORE UPDATE OR DELETE ON medication_administrations
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

CREATE TABLE IF NOT EXISTS inpatient_returns (
  id UUID PRIMARY KEY,
  return_number TEXT UNIQUE NOT NULL,
  medication_order_id UUID NOT NULL REFERENCES medication_orders(id),
  medication_order_line_id UUID NOT NULL REFERENCES medication_order_lines(id),
  patient_id UUID NOT NULL REFERENCES patients(id),
  ward_location_id UUID NOT NULL REFERENCES locations(id),
  pharmacy_location_id UUID NOT NULL REFERENCES locations(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  qty_returned_base NUMERIC(14,4) NOT NULL CHECK (qty_returned_base > 0),
  quarantine_movement_id UUID NOT NULL REFERENCES stock_movement(id),
  status TEXT NOT NULL CHECK (status IN ('QUARANTINED', 'RESTOCKED', 'DESTROYED')),
  disposition_movement_id UUID REFERENCES stock_movement(id),
  returned_by UUID NOT NULL REFERENCES users(id),
  inspected_by UUID REFERENCES users(id),
  witness_user_id UUID REFERENCES users(id),
  inspection_notes TEXT NOT NULL DEFAULT '',
  returned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  inspected_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS ward_consumptions (
  id UUID PRIMARY KEY,
  consumption_number TEXT UNIQUE NOT NULL,
  ward_location_id UUID NOT NULL REFERENCES locations(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  qty_base NUMERIC(14,4) NOT NULL CHECK (qty_base > 0),
  stock_movement_id UUID NOT NULL REFERENCES stock_movement(id),
  recorded_by UUID NOT NULL REFERENCES users(id),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notes TEXT NOT NULL DEFAULT ''
);

DROP TRIGGER IF EXISTS trg_ward_consumptions_immutable ON ward_consumptions;
CREATE TRIGGER trg_ward_consumptions_immutable
  BEFORE UPDATE OR DELETE ON ward_consumptions
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();

-- Controlled Drug (DDA) Running Register: strictly append-only
CREATE TABLE IF NOT EXISTS controlled_drug_register (
  seq BIGSERIAL PRIMARY KEY,
  id UUID UNIQUE NOT NULL,
  entry_number TEXT UNIQUE NOT NULL,
  location_id UUID NOT NULL REFERENCES locations(id),
  product_id UUID NOT NULL REFERENCES products(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  stock_movement_id UUID NOT NULL REFERENCES stock_movement(id),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('RECEIPT', 'DISPENSE', 'ISSUE', 'RETURN', 'DESTRUCTION', 'ADJUSTMENT')),
  patient_id UUID REFERENCES patients(id),
  reference_number TEXT NOT NULL DEFAULT '',
  qty_in_base NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (qty_in_base >= 0),
  qty_out_base NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (qty_out_base >= 0),
  balance_after_base NUMERIC(14,4) NOT NULL,
  pharmacist_user_id UUID NOT NULL REFERENCES users(id),
  witness_user_id UUID REFERENCES users(id),
  notes TEXT NOT NULL DEFAULT '',
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dda_register_loc_prod ON controlled_drug_register(location_id, product_id, seq DESC);

DROP TRIGGER IF EXISTS trg_dda_register_immutable ON controlled_drug_register;
CREATE TRIGGER trg_dda_register_immutable
  BEFORE UPDATE OR DELETE ON controlled_drug_register
  FOR EACH ROW EXECUTE FUNCTION prevent_row_mutation();
`;

export const MIGRATIONS: readonly MigrationSpec[] = [
  {
    version: '0001',
    name: 'phase0_foundation',
    sql: PHASE0_FOUNDATION_SQL,
  },
  {
    version: '0002',
    name: 'phase1_catalogue_ledger',
    sql: PHASE1_CATALOGUE_LEDGER_SQL,
  },
  {
    version: '0003',
    name: 'phase2_store_ordering',
    sql: PHASE2_STORE_ORDERING_SQL,
  },
  {
    version: '0004',
    name: 'phase3_pricing_pos',
    sql: PHASE3_PRICING_POS_SQL,
  },
  {
    version: '0005',
    name: 'walkin_eod_control_sync',
    sql: PHASE4_6_CONTROL_EOD_SYNC_SQL,
  },
  {
    version: '0006',
    name: 'phase4_clinical_controlled',
    sql: PHASE4_CLINICAL_CONTROLLED_SQL,
  },
];
