import { Global, Module } from '@nestjs/common';
import { ControlService } from './control.service';
import { ControlController } from './control.controller';

@Global()
@Module({
  controllers: [ControlController],
  providers: [ControlService],
  exports: [ControlService],
})
export class ControlModule {}
