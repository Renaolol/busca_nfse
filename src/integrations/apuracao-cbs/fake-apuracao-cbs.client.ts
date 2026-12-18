import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  ApuracaoCBSClient,
  ApuracaoCBSDownloadResult,
  ApuracaoCBSSolicitacaoParams,
  ApuracaoCBSSolicitacaoResult,
  ApuracaoCBSStatusParams,
  ApuracaoCBSStatusResult
} from './apuracao-cbs.types';

@Injectable()
export class FakeApuracaoCBSClient implements ApuracaoCBSClient {
  private readonly solicitacoesPorTiquete = new Map<string, ApuracaoCBSSolicitacaoParams>();

  async obterToken(): Promise<string> {
    return 'token-de-teste';
  }

  async iniciarSolicitacao(params: ApuracaoCBSSolicitacaoParams): Promise<ApuracaoCBSSolicitacaoResult> {
    const tiqueteSolicitacao = `fake-${randomUUID()}`;
    this.solicitacoesPorTiquete.set(tiqueteSolicitacao, params);
    return { tiqueteSolicitacao, tempoEstimadoSegundos: 1 };
  }

  async consultarSituacao(): Promise<ApuracaoCBSStatusResult> {
    return { situacao: 'CONCLUIDA' };
  }

  async obterUrlDownload(params: ApuracaoCBSStatusParams): Promise<ApuracaoCBSDownloadResult> {
    return { urlAssinada: `mock://apuracao-cbs/${params.tiqueteSolicitacao}`, urlAssinadaExpiraEm: null };
  }

  async baixarArquivo(urlAssinada: string): Promise<Buffer> {
    const tiqueteSolicitacao = urlAssinada.split('/').at(-1) ?? '';
    const solicitacao = this.solicitacoesPorTiquete.get(tiqueteSolicitacao);
    const tipo = solicitacao?.tipo ?? 'debitos';
    const pa = '12/2026';
    const apuracao =
      tipo === 'debitos'
        ? [{ pa, debitos: [{ origem: 0, documento: 55, chave: '35261200000000000000550010000000011000000010', cbs: { apurado: 100, saldoDevedor: 80 } }] }]
        : tipo === 'creditos'
          ? [{ pa, creditos: [{ origem: 0, documento: 55, chave: '35261200000000000000550010000000011000000010', cbs: { apurado: 20, apropriacao: { apropriado: 20, utilizacao: { naoUtilizado: { saldoCredor: 20 } } } } }] }]
          : [{ dataArrecadacao: '2026-12-18', pagamentos: [{ numeroDARF: '20261218000000001', tipo: 2, composicao: [{ sequencial: 1, pa, vencimento: '2027-01-20', principal: 20, multa: 0, juros: 0, total: 20 }] }] }];
    return Buffer.from(JSON.stringify({ tiqueteSolicitacao, ni: solicitacao?.cnpjBase ?? '12345678', niConsumidor: `${solicitacao?.cnpjBase ?? '12345678'}000199`, geradoEm: new Date().toISOString(), apuracao }), 'utf8');
  }

  limparToken(): void {}
}
