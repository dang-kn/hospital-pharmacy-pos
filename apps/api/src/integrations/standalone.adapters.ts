import { Injectable } from '@nestjs/common';
import {
  ExternalPatientRecord,
  PatientDirectoryPort,
  PayerClaimPort,
  PayerClaimResult,
  PayerClaimSubmission,
  PaymentTerminalPort,
  TerminalPaymentRequest,
  TerminalPaymentResult,
} from './ports';

/**
 * Default standalone adapters used when operating independently without live HIS/EFTPOS/HMO links.
 * Replace providers in IntegrationsModule with HL7/FHIR, EFTPOS, or HMO REST adapters when integrating.
 */
@Injectable()
export class StandalonePatientDirectoryAdapter implements PatientDirectoryPort {
  readonly adapterName = 'standalone-local-register';
  async isConnected(): Promise<boolean> {
    return false;
  }
  async lookupByMrn(_mrn: string): Promise<ExternalPatientRecord | null> {
    return null;
  }
}

@Injectable()
export class StandalonePaymentTerminalAdapter implements PaymentTerminalPort {
  readonly adapterName = 'standalone-manual-pos';
  async isConnected(): Promise<boolean> {
    return false;
  }
  async requestCardPayment(req: TerminalPaymentRequest): Promise<TerminalPaymentResult> {
    return {
      approved: true,
      externalReference: req.reference,
      authCode: 'MANUAL-POS',
      message: 'Standalone mode: confirm card settlement manually on counter EFTPOS terminal.',
    };
  }
}

@Injectable()
export class StandalonePayerClaimAdapter implements PayerClaimPort {
  readonly adapterName = 'standalone-hmo-manual';
  async isConnected(): Promise<boolean> {
    return false;
  }
  async verifyAuthorization(_payerCode: string, authCode: string) {
    const valid = Boolean(authCode?.trim());
    return {
      valid,
      message: valid ? 'Manual HMO authorisation code recorded.' : 'Authorisation code is required.',
    };
  }
  async submitClaim(claim: PayerClaimSubmission): Promise<PayerClaimResult> {
    return {
      accepted: true,
      claimReference: `LOCAL-CLM-${claim.receiptNumber}`,
      message: 'Recorded locally for batch HMO billing submission.',
    };
  }
}
