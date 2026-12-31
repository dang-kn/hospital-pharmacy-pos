import { Global, Module } from '@nestjs/common';
import { PosService } from './pos.service';
import { PosController } from './pos.controller';

@Global()
@Module({
  controllers: [PosController],
  providers: [PosService],
  exports: [PosService],
})
export class PosModule {}
