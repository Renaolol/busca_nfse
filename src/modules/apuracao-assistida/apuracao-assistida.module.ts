import { Module } from '@nestjs/common';
import { ApuracaoCBSModule } from '../../integrations/apuracao-cbs/apuracao-cbs.module';
import { SharedModule } from '../shared/shared.module';
import { StorageModule } from '../storage/storage.module';
import { ApuracaoAssistidaController } from './apuracao-assistida.controller';
import { ApuracaoAssistidaService } from './apuracao-assistida.service';

@Module({
  imports: [ApuracaoCBSModule, SharedModule, StorageModule],
  controllers: [ApuracaoAssistidaController],
  providers: [ApuracaoAssistidaService],
  exports: [ApuracaoAssistidaService]
})
export class ApuracaoAssistidaModule {}
