import { Module } from '@nestjs/common';
import { ClinicalService } from './clinical.service';
import { ClinicalController } from './clinical.controller';
import { OrganisationModule } from '../organisation/organisation.module';
import { LedgerModule } from '../ledger/ledger.module';

@Module({
  imports: [OrganisationModule, LedgerModule],
  providers: [ClinicalService],
  controllers: [ClinicalController],
  exports: [ClinicalService],
})
export class ClinicalModule {}
