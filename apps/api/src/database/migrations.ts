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
];
