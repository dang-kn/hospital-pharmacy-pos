/**
 * Clean hexagonal integration ports decoupling future HIS/EMR (HL7/FHIR),
 * EFTPOS payment terminals, and HMO/Insurance claim gateways from core pharmacy modules.
 */

export const PATIENT_DIRECTORY_PORT = Symbol('PATIENT_DIRECTORY_PORT');
export const PAYMENT_TERMINAL_PORT = Symbol('PAYMENT_TERMINAL_PORT');
export const PAYER_CLAIM_PORT = Symbol('PAYER_CLAIM_PORT');

export interface ExternalPatientRecord {
  externalId: string;
  mrn: string;
  fullName: string;
  sex: 'MALE' | 'FEMALE' | 'OTHER' | 'UNSPECIFIED';
  dateOfBirth?: string | null;
  wardCode?: string | null;
}

export interface PatientDirectoryPort {
  readonly adapterName: string;
  isConnected(): Promise<boolean>;
  lookupByMrn(mrn: string): Promise<ExternalPatientRecord | null>;
}

export interface TerminalPaymentRequest {
  reference: string;
  amount: string;
  currency: string;
  terminalId?: string;
}

export interface TerminalPaymentResult {
  approved: boolean;
  externalReference: string;
  authCode: string;
  message: string;
}

export interface PaymentTerminalPort {
  readonly adapterName: string;
  isConnected(): Promise<boolean>;
  requestCardPayment(req: TerminalPaymentRequest): Promise<TerminalPaymentResult>;
}

export interface PayerClaimSubmission {
  payerCode: string;
  policyNumber: string;
  authCode: string;
  receiptNumber: string;
  amount: string;
}

export interface PayerClaimResult {
  accepted: boolean;
  claimReference: string;
  message: string;
}

export interface PayerClaimPort {
  readonly adapterName: string;
  isConnected(): Promise<boolean>;
  verifyAuthorization(payerCode: string, authCode: string): Promise<{ valid: boolean; message: string }>;
  submitClaim(claim: PayerClaimSubmission): Promise<PayerClaimResult>;
}
