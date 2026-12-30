export type RoleCode =
  | 'SA'
  | 'PD'
  | 'CP'
  | 'PH'
  | 'SM'
  | 'SO'
  | 'UH'
  | 'DP'
  | 'DO'
  | 'WO'
  | 'CA'
  | 'AU'
  | 'FO'
  | 'RM';

export interface RoleDefinition {
  code: RoleCode;
  name: string;
  description: string;
  isSystemRole: boolean;
}

export const ROLE_DEFINITIONS: readonly RoleDefinition[] = [
  { code: 'SA', name: 'System Administrator', description: 'Manages accounts, devices, and system/sync configuration; no dispensing or cash rights.', isSystemRole: true },
  { code: 'PD', name: 'Pharmacy Director', description: 'Executive oversight, approvals, month close, settings governance, and audit review.', isSystemRole: true },
  { code: 'CP', name: 'Chief Pharmacist', description: 'Clinical governance, catalogue, pricing approvals, controlled drugs, and threshold approvals.', isSystemRole: true },
  { code: 'PH', name: 'Pharmacist', description: 'Prescription verification, dispensing, controlled drugs, and ward order approval.', isSystemRole: true },
  { code: 'SM', name: 'Main Store Manager', description: 'Main Store procurement, GRN approval, issue approval, adjustments, and month close prep.', isSystemRole: true },
  { code: 'SO', name: 'Store Officer', description: 'Main Store receiving, picking, issuing, stock counts, and procurement requests.', isSystemRole: true },
  { code: 'UH', name: 'Unit Head', description: 'Pharmacy unit management, unit requisitions, dispensary pricing, transfers, and reconciliation.', isSystemRole: true },
  { code: 'DP', name: 'Departmental Pharmacy Officer', description: 'Unit stock operations, issuing to dispensaries, receipts, counts, and transfers.', isSystemRole: true },
  { code: 'DO', name: 'Dispensary Officer', description: 'Dispensary requisitions, receipts, dispensing, POS sales, and shift operations.', isSystemRole: true },
  { code: 'WO', name: 'Ward Officer', description: 'Ward stock requisitions and ward receipt confirmations.', isSystemRole: true },
  { code: 'CA', name: 'Cashier', description: 'POS sales, payments, receipts, discounts/refunds (within rules), and cashier shifts.', isSystemRole: true },
  { code: 'AU', name: 'Inventory Auditor', description: 'Independent stock count verification and tamper-evident audit log review.', isSystemRole: true },
  { code: 'FO', name: 'Finance Officer', description: 'Supplier invoices/payments, cash/shift reconciliation, refunds above limit, and month close.', isSystemRole: true },
  { code: 'RM', name: 'Read-only Management', description: 'Consolidated management dashboards and read-only report access.', isSystemRole: true },
] as const;

export const PERMISSIONS = {
  // M1 Identity & Access
  USERS_VIEW: 'users.view',
  USERS_MANAGE: 'users.manage',
  USERS_APPROVE: 'users.approve',
  ROLES_VIEW: 'roles.view',
  ROLES_MANAGE: 'roles.manage',
  DEVICES_VIEW: 'devices.view',
  DEVICES_REGISTER: 'devices.register',
  DEVICES_APPROVE: 'devices.approve',
  AUDIT_VIEW: 'audit.view',
  AUDIT_VERIFY: 'audit.verify',

  // M2 Organisation & Settings
  LOCATIONS_VIEW: 'locations.view',
  LOCATIONS_MANAGE: 'locations.manage',
  SETTINGS_VIEW: 'settings.view',
  SETTINGS_EDIT_GENERAL: 'settings.edit.general',
  SETTINGS_EDIT_WORKFLOW: 'settings.edit.workflow',
  SETTINGS_EDIT_INVENTORY: 'settings.edit.inventory',
  SETTINGS_EDIT_POS_FINANCE: 'settings.edit.pos_finance',
  SETTINGS_EDIT_SYNC: 'settings.edit.sync',
  SETTINGS_EDIT_TRANSFERS_PRINT: 'settings.edit.transfers_print',
  SETTINGS_APPROVE: 'settings.approve',
  NUMBERING_MANAGE: 'numbering.manage',

  // M3 Product Catalogue
  CATALOGUE_VIEW: 'catalogue.view',
  CATALOGUE_MANAGE: 'catalogue.manage',
  CATALOGUE_APPROVE: 'catalogue.approve',

  // M4 Inventory Ledger
  INVENTORY_VIEW: 'inventory.view',
  INVENTORY_OPENING_IMPORT: 'inventory.opening_import',
  INVENTORY_REBUILD_VERIFY: 'inventory.rebuild_verify',
  INVENTORY_RECALL: 'inventory.recall',

  // M5 Procurement
  PROCUREMENT_SUPPLIERS_MANAGE: 'procurement.suppliers.manage',
  PROCUREMENT_PR_CREATE: 'procurement.pr.create',
  PROCUREMENT_PO_CREATE: 'procurement.po.create',
  PROCUREMENT_PO_APPROVE: 'procurement.po.approve',
  PROCUREMENT_GRN_CREATE: 'procurement.grn.create',
  PROCUREMENT_GRN_APPROVE: 'procurement.grn.approve',
  PROCUREMENT_INVOICE_MANAGE: 'procurement.invoice.manage',
  PROCUREMENT_INVOICE_APPROVE: 'procurement.invoice.approve',
  PROCUREMENT_RETURN_MANAGE: 'procurement.return.manage',

  // M6 Ordering & Transfers
  ORDER_UNIT_TO_STORE_CREATE: 'order.unit_to_store.create',
  ORDER_UNIT_TO_STORE_APPROVE: 'order.unit_to_store.approve',
  ORDER_DISPENSARY_CREATE: 'order.dispensary.create',
  ORDER_DISPENSARY_APPROVE: 'order.dispensary.approve',
  ORDER_WARD_CREATE: 'order.ward.create',
  ORDER_WARD_APPROVE: 'order.ward.approve',
  ORDER_STORE_PICK_ISSUE: 'order.store.pick_issue',
  ORDER_STORE_ISSUE_APPROVE: 'order.store.issue_approve',
  ORDER_UNIT_ISSUE: 'order.unit.issue',
  ORDER_UNIT_ISSUE_APPROVE: 'order.unit.issue_approve',
  ORDER_RECEIPT_CONFIRM: 'order.receipt.confirm',
  ORDER_DISCREPANCY_RESOLVE: 'order.discrepancy.resolve',
  TRANSFER_UNIT_CREATE: 'transfer.unit.create',
  TRANSFER_UNIT_APPROVE: 'transfer.unit.approve',
  TRANSFER_RECON_PREPARE: 'transfer.recon.prepare',
  TRANSFER_RECON_CONFIRM: 'transfer.recon.confirm',

  // M7 Pricing
  PRICING_VIEW: 'pricing.view',
  PRICING_SET_UNIT: 'pricing.set_unit',
  PRICING_APPROVE: 'pricing.approve',

  // M8 POS & Finance
  POS_SALE_CREATE: 'pos.sale.create',
  POS_DISCOUNT_APPLY: 'pos.discount.apply',
  POS_DISCOUNT_APPROVE: 'pos.discount.approve',
  POS_REFUND_REQUEST: 'pos.refund.request',
  POS_REFUND_APPROVE: 'pos.refund.approve',
  POS_REFUND_APPROVE_HIGH: 'pos.refund.approve_high',
  POS_SHIFT_OPERATE: 'pos.shift.operate',
  POS_SHIFT_RECONCILE: 'pos.shift.reconcile',
  POS_FEFO_OVERRIDE: 'pos.fefo.override',
  FINANCE_RECONCILE: 'finance.reconcile',
  FINANCE_RECEIVABLES: 'finance.receivables',

  // M9 Patients & Dispensing
  PATIENTS_VIEW: 'patients.view',
  PATIENTS_MANAGE: 'patients.manage',
  PRESCRIPTION_VERIFY: 'prescription.verify',
  DISPENSE_PERFORM: 'dispense.perform',
  CONTROLLED_DRUG_OPERATE: 'controlled_drug.operate',
  CONTROLLED_DRUG_WITNESS: 'controlled_drug.witness',

  // M10 Stocktaking & Quality
  STOCKCOUNT_ENTER: 'stockcount.enter',
  STOCKCOUNT_VERIFY: 'stockcount.verify',
  ADJUSTMENT_CREATE: 'adjustment.create',
  ADJUSTMENT_APPROVE: 'adjustment.approve',
  ADJUSTMENT_APPROVE_HIGH: 'adjustment.approve_high',
  QUARANTINE_MANAGE: 'quarantine.manage',

  // M11 Reports & Month Close
  REPORTS_VIEW: 'reports.view',
  REPORTS_EXPORT: 'reports.export',
  MONTH_CLOSE_PREPARE: 'month_close.prepare',
  MONTH_CLOSE_APPROVE: 'month_close.approve',

  // M12 Synchronisation
  SYNC_EXECUTE: 'sync.execute',
  SYNC_MONITOR: 'sync.monitor',
  SYNC_CONFLICT_RESOLVE: 'sync.conflict.resolve',
} as const;

export type PermissionCode = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export interface PermissionMeta {
  code: PermissionCode;
  module: string;
  description: string;
}

export const PERMISSION_CATALOG: readonly PermissionMeta[] = Object.entries(PERMISSIONS).map(
  ([key, code]) => ({
    code,
    module: code.split('.')[0] ?? 'core',
    description: key.replace(/_/g, ' ').toLowerCase(),
  }),
);

/**
 * Default starting permissions per role from Specification Section 5 (Pages 13-14).
 * Enforced on the server; editable by authorised administrators via Roles & Permissions.
 * Note strict SoD: SA has NO dispensing or cash rights.
 */
export const DEFAULT_ROLE_PERMISSIONS: Record<RoleCode, readonly PermissionCode[]> = {
  SA: [
    PERMISSIONS.USERS_VIEW,
    PERMISSIONS.USERS_MANAGE,
    PERMISSIONS.ROLES_VIEW,
    PERMISSIONS.ROLES_MANAGE,
    PERMISSIONS.DEVICES_VIEW,
    PERMISSIONS.DEVICES_REGISTER,
    PERMISSIONS.DEVICES_APPROVE,
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.LOCATIONS_MANAGE,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.SETTINGS_EDIT_GENERAL,
    PERMISSIONS.SETTINGS_EDIT_SYNC,
    PERMISSIONS.NUMBERING_MANAGE,
    PERMISSIONS.SYNC_MONITOR,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.INVENTORY_VIEW,
  ],
  PD: [
    PERMISSIONS.USERS_VIEW,
    PERMISSIONS.USERS_APPROVE,
    PERMISSIONS.ROLES_VIEW,
    PERMISSIONS.DEVICES_VIEW,
    PERMISSIONS.DEVICES_APPROVE,
    PERMISSIONS.AUDIT_VIEW,
    PERMISSIONS.AUDIT_VERIFY,
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.LOCATIONS_MANAGE,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.SETTINGS_EDIT_GENERAL,
    PERMISSIONS.SETTINGS_EDIT_WORKFLOW,
    PERMISSIONS.SETTINGS_EDIT_POS_FINANCE,
    PERMISSIONS.SETTINGS_EDIT_TRANSFERS_PRINT,
    PERMISSIONS.SETTINGS_APPROVE,
    PERMISSIONS.NUMBERING_MANAGE,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.INVENTORY_REBUILD_VERIFY,
    PERMISSIONS.PROCUREMENT_PO_APPROVE,
    PERMISSIONS.PROCUREMENT_INVOICE_APPROVE,
    PERMISSIONS.PRICING_VIEW,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.REPORTS_EXPORT,
    PERMISSIONS.MONTH_CLOSE_APPROVE,
    PERMISSIONS.SYNC_MONITOR,
    PERMISSIONS.SYNC_CONFLICT_RESOLVE,
  ],
  CP: [
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.SETTINGS_EDIT_WORKFLOW,
    PERMISSIONS.SETTINGS_EDIT_INVENTORY,
    PERMISSIONS.SETTINGS_EDIT_TRANSFERS_PRINT,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.CATALOGUE_MANAGE,
    PERMISSIONS.CATALOGUE_APPROVE,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.INVENTORY_OPENING_IMPORT,
    PERMISSIONS.INVENTORY_RECALL,
    PERMISSIONS.PROCUREMENT_PO_APPROVE,
    PERMISSIONS.ORDER_UNIT_TO_STORE_APPROVE,
    PERMISSIONS.PRICING_VIEW,
    PERMISSIONS.PRICING_APPROVE,
    PERMISSIONS.PATIENTS_VIEW,
    PERMISSIONS.PRESCRIPTION_VERIFY,
    PERMISSIONS.CONTROLLED_DRUG_OPERATE,
    PERMISSIONS.CONTROLLED_DRUG_WITNESS,
    PERMISSIONS.ADJUSTMENT_APPROVE_HIGH,
    PERMISSIONS.QUARANTINE_MANAGE,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.REPORTS_EXPORT,
  ],
  PH: [
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.PRICING_VIEW,
    PERMISSIONS.ORDER_WARD_APPROVE,
    PERMISSIONS.PATIENTS_VIEW,
    PERMISSIONS.PATIENTS_MANAGE,
    PERMISSIONS.PRESCRIPTION_VERIFY,
    PERMISSIONS.DISPENSE_PERFORM,
    PERMISSIONS.CONTROLLED_DRUG_OPERATE,
    PERMISSIONS.CONTROLLED_DRUG_WITNESS,
    PERMISSIONS.POS_FEFO_OVERRIDE,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.SYNC_EXECUTE,
  ],
  SM: [
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.CATALOGUE_MANAGE,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.INVENTORY_OPENING_IMPORT,
    PERMISSIONS.PROCUREMENT_SUPPLIERS_MANAGE,
    PERMISSIONS.PROCUREMENT_PR_CREATE,
    PERMISSIONS.PROCUREMENT_PO_CREATE,
    PERMISSIONS.PROCUREMENT_GRN_APPROVE,
    PERMISSIONS.PROCUREMENT_RETURN_MANAGE,
    PERMISSIONS.ORDER_STORE_ISSUE_APPROVE,
    PERMISSIONS.ORDER_DISCREPANCY_RESOLVE,
    PERMISSIONS.ADJUSTMENT_APPROVE,
    PERMISSIONS.QUARANTINE_MANAGE,
    PERMISSIONS.MONTH_CLOSE_PREPARE,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.REPORTS_EXPORT,
  ],
  SO: [
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.PROCUREMENT_PR_CREATE,
    PERMISSIONS.PROCUREMENT_PO_CREATE,
    PERMISSIONS.PROCUREMENT_GRN_CREATE,
    PERMISSIONS.ORDER_STORE_PICK_ISSUE,
    PERMISSIONS.STOCKCOUNT_ENTER,
    PERMISSIONS.ADJUSTMENT_CREATE,
    PERMISSIONS.REPORTS_VIEW,
  ],
  UH: [
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.ORDER_UNIT_TO_STORE_CREATE,
    PERMISSIONS.ORDER_UNIT_TO_STORE_APPROVE,
    PERMISSIONS.ORDER_DISPENSARY_APPROVE,
    PERMISSIONS.ORDER_UNIT_ISSUE_APPROVE,
    PERMISSIONS.ORDER_DISCREPANCY_RESOLVE,
    PERMISSIONS.TRANSFER_UNIT_CREATE,
    PERMISSIONS.TRANSFER_UNIT_APPROVE,
    PERMISSIONS.TRANSFER_RECON_CONFIRM,
    PERMISSIONS.PRICING_VIEW,
    PERMISSIONS.PRICING_SET_UNIT,
    PERMISSIONS.POS_DISCOUNT_APPROVE,
    PERMISSIONS.POS_REFUND_APPROVE,
    PERMISSIONS.POS_SHIFT_RECONCILE,
    PERMISSIONS.STOCKCOUNT_VERIFY,
    PERMISSIONS.ADJUSTMENT_APPROVE,
    PERMISSIONS.SYNC_CONFLICT_RESOLVE,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.REPORTS_EXPORT,
  ],
  DP: [
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.ORDER_UNIT_TO_STORE_CREATE,
    PERMISSIONS.ORDER_DISPENSARY_APPROVE,
    PERMISSIONS.ORDER_UNIT_ISSUE,
    PERMISSIONS.ORDER_RECEIPT_CONFIRM,
    PERMISSIONS.TRANSFER_UNIT_CREATE,
    PERMISSIONS.TRANSFER_RECON_PREPARE,
    PERMISSIONS.PRICING_VIEW,
    PERMISSIONS.STOCKCOUNT_ENTER,
    PERMISSIONS.ADJUSTMENT_CREATE,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.SYNC_EXECUTE,
  ],
  DO: [
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.PRICING_VIEW,
    PERMISSIONS.ORDER_DISPENSARY_CREATE,
    PERMISSIONS.ORDER_RECEIPT_CONFIRM,
    PERMISSIONS.POS_SALE_CREATE,
    PERMISSIONS.POS_DISCOUNT_APPLY,
    PERMISSIONS.POS_REFUND_REQUEST,
    PERMISSIONS.POS_SHIFT_OPERATE,
    PERMISSIONS.PATIENTS_VIEW,
    PERMISSIONS.DISPENSE_PERFORM,
    PERMISSIONS.STOCKCOUNT_ENTER,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.SYNC_EXECUTE,
  ],
  WO: [
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.ORDER_WARD_CREATE,
    PERMISSIONS.ORDER_RECEIPT_CONFIRM,
    PERMISSIONS.REPORTS_VIEW,
  ],
  CA: [
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.PRICING_VIEW,
    PERMISSIONS.POS_SALE_CREATE,
    PERMISSIONS.POS_DISCOUNT_APPLY,
    PERMISSIONS.POS_REFUND_REQUEST,
    PERMISSIONS.POS_SHIFT_OPERATE,
    PERMISSIONS.PATIENTS_VIEW,
    PERMISSIONS.SYNC_EXECUTE,
  ],
  AU: [
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.INVENTORY_REBUILD_VERIFY,
    PERMISSIONS.AUDIT_VIEW,
    PERMISSIONS.AUDIT_VERIFY,
    PERMISSIONS.STOCKCOUNT_VERIFY,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.REPORTS_EXPORT,
  ],
  FO: [
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.SETTINGS_EDIT_POS_FINANCE,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.PRICING_VIEW,
    PERMISSIONS.PROCUREMENT_INVOICE_MANAGE,
    PERMISSIONS.POS_DISCOUNT_APPROVE,
    PERMISSIONS.POS_REFUND_APPROVE,
    PERMISSIONS.POS_REFUND_APPROVE_HIGH,
    PERMISSIONS.POS_SHIFT_RECONCILE,
    PERMISSIONS.FINANCE_RECONCILE,
    PERMISSIONS.FINANCE_RECEIVABLES,
    PERMISSIONS.TRANSFER_RECON_PREPARE,
    PERMISSIONS.MONTH_CLOSE_PREPARE,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.REPORTS_EXPORT,
  ],
  RM: [
    PERMISSIONS.LOCATIONS_VIEW,
    PERMISSIONS.SETTINGS_VIEW,
    PERMISSIONS.CATALOGUE_VIEW,
    PERMISSIONS.INVENTORY_VIEW,
    PERMISSIONS.PRICING_VIEW,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.REPORTS_EXPORT,
  ],
};
