import { Module } from '@nestjs/common';
import {
  PATIENT_DIRECTORY_PORT,
  PAYER_CLAIM_PORT,
  PAYMENT_TERMINAL_PORT,
} from './ports';
import {
  StandalonePatientDirectoryAdapter,
  StandalonePayerClaimAdapter,
  StandalonePaymentTerminalAdapter,
} from './standalone.adapters';

@Module({
  providers: [
    { provide: PATIENT_DIRECTORY_PORT, useClass: StandalonePatientDirectoryAdapter },
    { provide: PAYMENT_TERMINAL_PORT, useClass: StandalonePaymentTerminalAdapter },
    { provide: PAYER_CLAIM_PORT, useClass: StandalonePayerClaimAdapter },
  ],
  exports: [PATIENT_DIRECTORY_PORT, PAYMENT_TERMINAL_PORT, PAYER_CLAIM_PORT],
})
export class IntegrationsModule {}
