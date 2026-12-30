import { Global, Module } from '@nestjs/common';
import { IdentityService } from './identity.service';
import { IdentityController } from './identity.controller';
import { SegregationOfDutiesService } from './segregation.service';

@Global()
@Module({
  controllers: [IdentityController],
  providers: [IdentityService, SegregationOfDutiesService],
  exports: [IdentityService, SegregationOfDutiesService],
})
export class IdentityModule {}
