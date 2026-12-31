import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DatabaseModule } from './database/database.module';
import { AuditModule } from './audit/audit.module';
import { ConfigModule } from './config/config.module';
import { IdentityModule } from './identity/identity.module';
import { OrganisationModule } from './organisation/organisation.module';
import { CatalogueModule } from './catalogue/catalogue.module';
import { LedgerModule } from './ledger/ledger.module';
import { ProcurementModule } from './procurement/procurement.module';
import { OrderingModule } from './ordering/ordering.module';
import { PricingModule } from './pricing/pricing.module';
import { PosModule } from './pos/pos.module';
import { PrintModule } from './print/print.module';
import { ControlModule } from './control/control.module';
import { ReportsModule } from './reports/reports.module';
import { SyncModule } from './sync/sync.module';
import { ClinicalModule } from './clinical/clinical.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { AuthRbacGuard } from './identity/auth.guard';
import { RateLimitGuard } from './common/rate-limit.guard';
import { IdempotencyInterceptor } from './common/idempotency.interceptor';

@Module({
  imports: [
    DatabaseModule,
    AuditModule,
    ConfigModule,
    IdentityModule,
    OrganisationModule,
    CatalogueModule,
    LedgerModule,
    ProcurementModule,
    OrderingModule,
    PricingModule,
    PosModule,
    PrintModule,
    ControlModule,
    ReportsModule,
    SyncModule,
    ClinicalModule,
    IntegrationsModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: AuthRbacGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
})
export class AppModule {}
