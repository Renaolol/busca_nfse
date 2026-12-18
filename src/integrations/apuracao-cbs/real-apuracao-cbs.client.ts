import { Injectable } from '@nestjs/common';
import {
  ApuracaoCBSAmbiente,
  ApuracaoCBSApiTipo,
  ApuracaoCBSClient,
  ApuracaoCBSError,
  ApuracaoCBSDownloadResult,
  ApuracaoCBSSolicitacaoParams,
  ApuracaoCBSSolicitacaoResult,
  ApuracaoCBSStatusParams,
  ApuracaoCBSStatusResult,
  ApuracaoCBSTokenParams
} from './apuracao-cbs.types';

interface TokenCacheEntry {
  token: string;
  expiresAt: number;
}

@Injectable()
export class RealApuracaoCBSClient implements ApuracaoCBSClient {
  private readonly timeoutMs = this.parsePositiveInteger(process.env.APURACAO_CBS_TIMEOUT_MS, 30_000);
  private readonly tokenCache = new Map<string, TokenCacheEntry>();
  private readonly urls: Record<ApuracaoCBSAmbiente, string> = {
    producao: 'https://api.receitafederal.gov.br/apuracao-cbs/v2',
    producao_restrita: 'https://api.receitafederal.gov.br/prr-apuracao-cbs/v2'
  };

  async obterToken(params: ApuracaoCBSTokenParams): Promise<string> {
    const cached = this.tokenCache.get(params.configuracaoId);
    if (cached && cached.expiresAt > Date.now() + 30_000) {
      return cached.token;
    }

    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: params.clientId,
      client_secret: params.clientSecret
    });
    const response = await this.fetchJson('https://api.receitafederal.gov.br/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body
    });
    const token = this.readString(response.access_token);
    if (!token) {
      throw new ApuracaoCBSError('A Receita Federal nao retornou access_token.', 'TOKEN_AUSENTE');
    }

    const expiresIn = this.toPositiveInteger(response.expires_in, 3600);
    this.tokenCache.set(params.configuracaoId, { token, expiresAt: Date.now() + expiresIn * 1000 });
    return token;
  }

  async iniciarSolicitacao(params: ApuracaoCBSSolicitacaoParams): Promise<ApuracaoCBSSolicitacaoResult> {
    const url = `${this.baseUrl(params.ambiente)}/${this.apiPath(params.tipo)}/${encodeURIComponent(params.cnpjBase)}`;
    const response = await this.fetchJson(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${params.token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ urlRetorno: '' })
    });
    const tiqueteSolicitacao = this.readString(response.tiqueteSolicitacao);
    if (!tiqueteSolicitacao) {
      throw this.providerError(response, 'A Receita Federal nao retornou o tiquete da solicitacao.');
    }

    return {
      tiqueteSolicitacao,
      tempoEstimadoSegundos: this.toNullableInteger(response.tEASegundos)
    };
  }

  async consultarSituacao(params: ApuracaoCBSStatusParams): Promise<ApuracaoCBSStatusResult> {
    const response = await this.fetchJson(
      `${this.baseUrl(params.ambiente)}/situacao/${encodeURIComponent(params.tiqueteSolicitacao)}`,
      { method: 'GET', headers: { Authorization: `Bearer ${params.token}`, Accept: 'application/json' } }
    );
    const situacao = this.readString(response.situacao)?.toUpperCase();
    if (!['PENDENTE', 'EM_PROCESSAMENTO', 'CONCLUIDA', 'ERRO', 'EXPIRADA'].includes(situacao ?? '')) {
      throw this.providerError(response, 'A Receita Federal retornou uma situacao desconhecida.');
    }

    return {
      situacao: situacao as ApuracaoCBSStatusResult['situacao'],
      ...(this.readString(response.codigoErro) ? { codigoErro: this.readString(response.codigoErro)! } : {}),
      ...(this.readString(response.mensagemErro) ? { mensagemErro: this.readString(response.mensagemErro)! } : {})
    };
  }

  async obterUrlDownload(params: ApuracaoCBSStatusParams): Promise<ApuracaoCBSDownloadResult> {
    const response = await this.fetchJson(
      `${this.baseUrl(params.ambiente)}/download/${encodeURIComponent(params.tiqueteSolicitacao)}`,
      { method: 'GET', headers: { Authorization: `Bearer ${params.token}`, Accept: 'application/json' } }
    );
    const urlAssinada = this.readString(response.urlAssinada);
    if (!urlAssinada) {
      throw this.providerError(response, 'A Receita Federal nao retornou a URL assinada do arquivo.');
    }

    return {
      urlAssinada,
      urlAssinadaExpiraEm: this.readString(response.urlAssinadaExpiraEm) ?? null
    };
  }

  async baixarArquivo(urlAssinada: string): Promise<Buffer> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(urlAssinada);
    } catch {
      throw new ApuracaoCBSError('A Receita Federal retornou uma URL de download invalida.', 'URL_DOWNLOAD_INVALIDA');
    }
    if (parsedUrl.protocol !== 'https:' || !this.isAwsHost(parsedUrl.hostname)) {
      throw new ApuracaoCBSError('A URL assinada de download nao pertence ao storage HTTPS esperado.', 'URL_DOWNLOAD_INVALIDA');
    }

    let response: Response;
    try {
      response = await fetch(parsedUrl, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) {
      throw new ApuracaoCBSError(this.toSafeMessage(error), 'DOWNLOAD_INDISPONIVEL');
    }
    if (!response.ok) {
      throw new ApuracaoCBSError(`Falha ao baixar o arquivo de apuracao (HTTP ${response.status}).`, 'DOWNLOAD_FALHOU', response.status);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length) {
      throw new ApuracaoCBSError('O arquivo de apuracao recebido esta vazio.', 'ARQUIVO_VAZIO');
    }
    return bytes;
  }

  limparToken(configuracaoId: string): void {
    this.tokenCache.delete(configuracaoId);
  }

  private async fetchJson(url: string, init: RequestInit): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) {
      throw new ApuracaoCBSError(this.toSafeMessage(error), 'SERVICO_INDISPONIVEL');
    }
    const text = await response.text();
    let payload: Record<string, unknown> = {};
    if (text) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        if (response.ok) {
          throw new ApuracaoCBSError('A Receita Federal retornou uma resposta JSON invalida.', 'RESPOSTA_INVALIDA', response.status);
        }
      }
    }
    if (!response.ok) {
      throw this.providerError(payload, `A Receita Federal respondeu com HTTP ${response.status}.`, response.status);
    }
    return payload;
  }

  private providerError(payload: Record<string, unknown>, fallback: string, httpStatus?: number): ApuracaoCBSError {
    return new ApuracaoCBSError(
      this.readString(payload.mensagemErro)?.slice(0, 500) ?? fallback,
      this.readString(payload.codigoErro)?.slice(0, 100) ?? 'ERRO_RECEITA_FEDERAL',
      httpStatus
    );
  }

  private baseUrl(ambiente: ApuracaoCBSAmbiente): string {
    return this.urls[ambiente];
  }

  private apiPath(tipo: ApuracaoCBSApiTipo): string {
    return tipo;
  }

  private readString(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private toNullableInteger(value: unknown): number | null {
    const parsed = Number(value);
    return Number.isInteger(parsed) ? parsed : null;
  }

  private toPositiveInteger(value: unknown, fallback: number): number {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
  }

  private parsePositiveInteger(value: string | undefined, fallback: number): number {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
  }

  private toSafeMessage(error: unknown): string {
    if (error instanceof Error && error.name === 'TimeoutError') {
      return 'A chamada da Receita Federal excedeu o tempo limite.';
    }
    return 'Falha de comunicacao com a Receita Federal.';
  }

  private isAwsHost(hostname: string): boolean {
    const normalized = hostname.toLowerCase();
    return normalized === 'amazonaws.com' || normalized.endsWith('.amazonaws.com');
  }
}
