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
  ApuracaoCBSTokenParams,
  ApuracaoCBSEtapa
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
    const cached = this.tokenCache.get(params.credentialFingerprint);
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
    }, 'autenticacao');
    const token = this.readString(response.access_token);
    if (!token) {
      throw new ApuracaoCBSError('Autenticacao do token: a Receita Federal nao retornou access_token.', 'TOKEN_AUSENTE', undefined, 'autenticacao');
    }

    const expiresIn = this.toPositiveInteger(response.expires_in, 3600);
    this.tokenCache.set(params.credentialFingerprint, { token, expiresAt: Date.now() + expiresIn * 1000 });
    return token;
  }

  async iniciarSolicitacao(params: ApuracaoCBSSolicitacaoParams): Promise<ApuracaoCBSSolicitacaoResult> {
    const url = `${this.baseUrl(params.ambiente)}/${this.apiPath(params.tipo)}/${encodeURIComponent(params.cnpjBase)}`;
    const response = await this.fetchJson(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${params.token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ urlRetorno: '' })
    }, 'solicitacao');
    const tiqueteSolicitacao = this.readString(response.tiqueteSolicitacao);
    if (!tiqueteSolicitacao) {
      throw this.providerError(response, 'A Receita Federal nao retornou o tiquete da solicitacao.', undefined, 'solicitacao');
    }

    return {
      tiqueteSolicitacao,
      tempoEstimadoSegundos: this.toNullableInteger(response.tEASegundos)
    };
  }

  async consultarSituacao(params: ApuracaoCBSStatusParams): Promise<ApuracaoCBSStatusResult> {
    const response = await this.fetchJson(
      `${this.baseUrl(params.ambiente)}/situacao/${encodeURIComponent(params.tiqueteSolicitacao)}`,
      { method: 'GET', headers: { Authorization: `Bearer ${params.token}`, Accept: 'application/json' } },
      'status'
    );
    const situacao = this.readString(response.situacao)?.toUpperCase();
    if (!['PENDENTE', 'EM_PROCESSAMENTO', 'CONCLUIDA', 'ERRO', 'EXPIRADA'].includes(situacao ?? '')) {
      throw this.providerError(response, 'A Receita Federal retornou uma situacao desconhecida.', undefined, 'status');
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
      { method: 'GET', headers: { Authorization: `Bearer ${params.token}`, Accept: 'application/json' } },
      'download'
    );
    const urlAssinada = this.readString(response.urlAssinada);
    if (!urlAssinada) {
      throw this.providerError(response, 'A Receita Federal nao retornou a URL assinada do arquivo.', undefined, 'download');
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
      throw new ApuracaoCBSError('Download do resultado: a Receita Federal retornou uma URL de download invalida.', 'URL_DOWNLOAD_INVALIDA', undefined, 'download');
    }
    if (parsedUrl.protocol !== 'https:' || (!this.isAwsHost(parsedUrl.hostname) && !this.isGovBrHost(parsedUrl.hostname))) {
      throw new ApuracaoCBSError('Download do resultado: a URL assinada usa um host HTTPS nao autorizado.', 'URL_DOWNLOAD_HOST_NAO_AUTORIZADO', undefined, 'download');
    }

    let response: Response;
    try {
      response = await fetch(parsedUrl, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) {
      throw new ApuracaoCBSError(`Download do resultado: ${this.toSafeMessage(error)}`, 'DOWNLOAD_INDISPONIVEL', undefined, 'download');
    }
    if (!response.ok) {
      throw new ApuracaoCBSError(`Download do resultado: falha ao baixar o arquivo de apuracao (HTTP ${response.status}).`, 'DOWNLOAD_FALHOU', response.status, 'download');
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length) {
      throw new ApuracaoCBSError('Download do resultado: o arquivo de apuracao recebido esta vazio.', 'ARQUIVO_VAZIO', undefined, 'download');
    }
    return bytes;
  }

  limparToken(credentialFingerprint: string): void {
    this.tokenCache.delete(credentialFingerprint);
  }

  private async fetchJson(url: string, init: RequestInit, etapa: ApuracaoCBSEtapa): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) {
      throw new ApuracaoCBSError(`${this.etapaLabel(etapa)}: ${this.toSafeMessage(error)}`, 'SERVICO_INDISPONIVEL', undefined, etapa);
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
          throw new ApuracaoCBSError(`${this.etapaLabel(etapa)}: a Receita Federal retornou uma resposta JSON invalida.`, 'RESPOSTA_INVALIDA', response.status, etapa);
        }
      }
    }
    if (!response.ok) {
      throw this.providerError(
        payload,
        `A Receita Federal respondeu com HTTP ${response.status}.`,
        response.status,
        etapa,
        this.retryAfterMs(response)
      );
    }
    return payload;
  }

  private providerError(
    payload: Record<string, unknown>,
    fallback: string,
    httpStatus: number | undefined,
    etapa: ApuracaoCBSEtapa,
    retryAfterMs?: number
  ): ApuracaoCBSError {
    const codigo = this.readString(payload.codigoErro) ?? this.readString(payload.error) ?? 'ERRO_RECEITA_FEDERAL';
    const mensagem = this.readString(payload.mensagemErro)
      ?? this.readString(payload.error_description)
      ?? this.readString(payload.message)
      ?? fallback;
    return new ApuracaoCBSError(
      `${this.etapaLabel(etapa)}: ${mensagem}${httpStatus ? ` (HTTP ${httpStatus})` : ''}`.slice(0, 500),
      codigo.slice(0, 100),
      httpStatus,
      etapa,
      retryAfterMs
    );
  }

  private retryAfterMs(response: Response): number | undefined {
    const retryAfter = response.headers.get('retry-after')?.trim();
    if (!retryAfter) {
      return undefined;
    }
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.round(seconds * 1000);
    }
    const retryAt = Date.parse(retryAfter);
    return Number.isFinite(retryAt) ? Math.max(0, retryAt - Date.now()) : undefined;
  }

  private etapaLabel(etapa: ApuracaoCBSEtapa): string {
    return ({
      autenticacao: 'Autenticacao do token',
      solicitacao: 'Abertura da consulta',
      status: 'Consulta do status',
      download: 'Obtencao da URL de download'
    })[etapa];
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

  private isGovBrHost(hostname: string): boolean {
    const normalized = hostname.toLowerCase();
    return normalized === 'gov.br' || normalized.endsWith('.gov.br');
  }
}
