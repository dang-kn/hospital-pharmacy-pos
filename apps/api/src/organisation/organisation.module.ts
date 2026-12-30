import { Global, Module } from '@nestjs/common';
import { OrganisationService } from './organisation.service';
import { NumberingService } from './numbering.service';
import { SeedService } from './seed.service';
import { OrganisationController } from './organisation.controller';

@Global()
@Module({
  controllers: [OrganisationController],
  providers: [OrganisationService, NumberingService, SeedService],
  exports: [OrganisationService, NumberingService, SeedService],
})
export class OrganisationModule {}
