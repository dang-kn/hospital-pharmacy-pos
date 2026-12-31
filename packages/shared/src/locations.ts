export type LocationType =
  | 'HOSPITAL'
  | 'MAIN_STORE'
  | 'UNIT'
  | 'DISPENSARY'
  | 'WARD'
  | 'VIRTUAL_SUPPLIER'
  | 'VIRTUAL_PATIENT'
  | 'VIRTUAL_IN_TRANSIT'
  | 'VIRTUAL_WASTAGE'
  | 'VIRTUAL_ADJUSTMENT';

export const PHYSICAL_LOCATION_TYPES: readonly LocationType[] = [
  'HOSPITAL',
  'MAIN_STORE',
  'UNIT',
  'DISPENSARY',
  'WARD',
];

export const VIRTUAL_LOCATION_TYPES: readonly LocationType[] = [
  'VIRTUAL_SUPPLIER',
  'VIRTUAL_PATIENT',
  'VIRTUAL_IN_TRANSIT',
  'VIRTUAL_WASTAGE',
  'VIRTUAL_ADJUSTMENT',
];

export type StockState =
  | 'AVAILABLE'
  | 'RESERVED'
  | 'IN_TRANSIT'
  | 'QUARANTINED'
  | 'RECALLED'
  | 'EXPIRED'
  | 'DAMAGED';

export const STOCK_STATES: readonly StockState[] = [
  'AVAILABLE',
  'RESERVED',
  'IN_TRANSIT',
  'QUARANTINED',
  'RECALLED',
  'EXPIRED',
  'DAMAGED',
];

export type DocumentTypeCode =
  | 'PR'
  | 'PO'
  | 'GRN'
  | 'SRET'
  | 'REQ'
  | 'ISS'
  | 'REC'
  | 'TRF'
  | 'INV'
  | 'CN'
  | 'SAL'
  | 'PAY'
  | 'REF'
  | 'SHF'
  | 'RX'
  | 'DSP'
  | 'PT'
  | 'IPO'
  | 'IPR'
  | 'WCS'
  | 'DDA'
  | 'CNT'
  | 'ADJ'
  | 'RCL';
