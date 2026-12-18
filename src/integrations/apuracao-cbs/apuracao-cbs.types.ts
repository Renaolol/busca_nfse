export type ApuracaoCBSApiTipo = 'debitos' | 'creditos' | 'pagamentos' | 'recolhimentos';
export type ApuracaoCBSAmbiente = 'producao' | 'producao_restrita';
export type ApuracaoCBSSituacao = 'PENDENTE' | 'EM_PROCESSAMENTO' | 'CONCLUIDA' | 'ERRO' | 'EXPIRADA';

export interface ApuracaoCBSTokenParams {
  configuracaoId: string;
  clientId: string;
  clientSecret: string;
}

export interface ApuracaoCBSSolicitacaoParams {
  ambiente: ApuracaoCBSAmbiente;
  tipo: ApuracaoCBSApiTipo;
  cnpjBase: string;
  token: string;
}

export interface ApuracaoCBSSolicitacaoResult {
  tiqueteSolicitacao: string;
  tempoEstimadoSegundos: number | null;
}

export interface ApuracaoCBSStatusParams {
  ambiente: ApuracaoCBSAmbiente;
  tiqueteSolicitacao: string;
  token: string;
}

export interface ApuracaoCBSStatusResult {
  situacao: ApuracaoCBSSituacao;
  codigoErro?: string;
  mensagemErro?: string;
}

export interface ApuracaoCBSDownloadResult {
  urlAssinada: string;
  urlAssinadaExpiraEm: string | null;
}

export interface ApuracaoCBSClient {
  obterToken(params: ApuracaoCBSTokenParams): Promise<string>;
  iniciarSolicitacao(params: ApuracaoCBSSolicitacaoParams): Promise<ApuracaoCBSSolicitacaoResult>;
  consultarSituacao(params: ApuracaoCBSStatusParams): Promise<ApuracaoCBSStatusResult>;
  obterUrlDownload(params: ApuracaoCBSStatusParams): Promise<ApuracaoCBSDownloadResult>;
  baixarArquivo(urlAssinada: string): Promise<Buffer>;
  limparToken(configuracaoId: string): void;
}

export class ApuracaoCBSError extends Error {
  constructor(
    message: string,
    readonly codigo: string,
    readonly httpStatus?: number
  ) {
    super(message);
    this.name = 'ApuracaoCBSError';
  }
}

export const APURACAO_CBS_CLIENT = Symbol('APURACAO_CBS_CLIENT');
