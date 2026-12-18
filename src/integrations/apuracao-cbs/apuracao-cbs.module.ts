import { Module } from '@nestjs/common';
import { APURACAO_CBS_CLIENT } from './apuracao-cbs.types';
import { FakeApuracaoCBSClient } from './fake-apuracao-cbs.client';
import { RealApuracaoCBSClient } from './real-apuracao-cbs.client';

@Module({
  providers: [
    FakeApuracaoCBSClient,
    RealApuracaoCBSClient,
    {
      provide: APURACAO_CBS_CLIENT,
      useFactory: (fakeClient: FakeApuracaoCBSClient, realClient: RealApuracaoCBSClient) => {
        const nodeEnv = process.env.NODE_ENV?.trim().toLowerCase();
        const mode = process.env.APURACAO_CBS_CLIENT_MODE?.trim().toLowerCase();
        const useRealClient = nodeEnv !== 'test' && (nodeEnv === 'production' || mode === 'real');
        return useRealClient ? realClient : fakeClient;
      },
      inject: [FakeApuracaoCBSClient, RealApuracaoCBSClient]
    }
  ],
  exports: [APURACAO_CBS_CLIENT]
})
export class ApuracaoCBSModule {}
