import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit
} from '@nestjs/common';
import { ApuracaoCBSApiTipo, ApuracaoCBSAmbiente, ApuracaoCBSStatusLote, ApuracaoCBSStatusSolicitacao, Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { AuthenticatedUser } from '../auth/auth.types';
import { CryptoService } from '../shared/crypto.service';
import { LocalStorageService } from '../storage/storage.service';
import { PrismaService } from '../../prisma/prisma.service';
import { APURACAO_CBS_CLIENT, ApuracaoCBSClient, ApuracaoCBSError, ApuracaoCBSApiTipo as ApiTipo } from '../../integrations/apuracao-cbs/apuracao-cbs.types';
import { SaveApuracaoCBSConfiguracaoDto } from './dto/save-apuracao-cbs-configuracao.dto';
import { SaveApuracaoCBSCredencialDto } from './dto/save-apuracao-cbs-credencial.dto';
import { StartApuracaoCBSLoteDto } from './dto/start-apuracao-cbs-lote.dto';

const API_TIPOS: ApuracaoCBSApiTipo[] = ['debitos', 'creditos', 'pagamentos', 'recolhimentos'];
const ATIVOS = ['aguardando', 'processando'] as const;
const TERMINAIS = ['concluida', 'erro', 'expirada', 'limite_diario'] as const;
const COTA_DIARIA_POR_API = 4;
const MAX_TENTATIVAS_STATUS = 80;

interface PeriodoResumo {
  pa: string;
  quantidadeRegistros: number;
  totalApurado: number | null;
  saldoDevedor: number | null;
  saldoCredor: number | null;
  totalPago: number | null;
}

interface ResumoArquivo {
  geradoEm: string | null;
  quantidadePeriodos: number;
  quantidadeRegistros: number;
  periodos: PeriodoResumo[];
}

@Injectable()
export class ApuracaoAssistidaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ApuracaoAssistidaService.name);
  private readonly workerIntervalMs = this.parsePositiveInteger(process.env.APURACAO_CBS_WORKER_INTERVAL_MS, 30_000);
  private workerTimer?: ReturnType<typeof setInterval>;
  private workerRunning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly storage: LocalStorageService,
    @Inject(APURACAO_CBS_CLIENT) private readonly cbsClient: ApuracaoCBSClient
  ) {}

  onModuleInit(): void {
    if ((process.env.NODE_ENV ?? '').trim().toLowerCase() === 'test') {
      return;
    }
    this.workerTimer = setInterval(() => void this.processPending().catch(() => undefined), this.workerIntervalMs);
    this.workerTimer.unref?.();
    setTimeout(() => void this.processPending().catch(() => undefined), 0).unref?.();
  }

  onModuleDestroy(): void {
    if (this.workerTimer) {
      clearInterval(this.workerTimer);
      this.workerTimer = undefined;
    }
  }

  async listConfiguracoes(clienteId?: string) {
    const items = await this.prisma.apuracaoCBSConfiguracao.findMany({
      where: clienteId ? { clienteId } : {},
      include: {
        cliente: { select: { id: true, razaoSocial: true, cnpj: true } },
        credencial: { select: { id: true, nome: true, ativo: true, ambiente: true } }
      },
      orderBy: [{ cliente: { razaoSocial: 'asc' } }]
    });
    return items.map((item) => this.mapConfiguracao(item));
  }

  async listCredenciais() {
    const items = await this.prisma.apuracaoCBSCredencial.findMany({
      include: { _count: { select: { configuracoes: true } } },
      orderBy: [{ nome: 'asc' }]
    });
    return items.map((item) => this.mapCredencial(item));
  }

  async saveCredencial(id: string | null, dto: SaveApuracaoCBSCredencialDto) {
    const existente = id ? await this.prisma.apuracaoCBSCredencial.findUnique({ where: { id } }) : null;
    if (id && !existente) {
      throw new NotFoundException('Perfil de credencial CBS nao encontrado.');
    }
    const nome = dto.nome.trim();
    if (!nome) {
      throw new BadRequestException('Informe um nome para o perfil de credencial compartilhado.');
    }
    if (existente && existente.ambiente !== dto.ambiente) {
      const empresasAssociadas = await this.prisma.apuracaoCBSConfiguracao.count({ where: { credencialId: existente.id } });
      if (empresasAssociadas > 0) {
        throw new BadRequestException('Desassocie as empresas antes de alterar o ambiente deste perfil compartilhado.');
      }
    }

    const clientId = this.normalizeSecret(dto.clientId);
    const clientSecret = this.normalizeSecret(dto.clientSecret);
    if (Boolean(clientId) !== Boolean(clientSecret)) {
      throw new BadRequestException('Informe Client ID e Client Secret juntos para substituir a credencial.');
    }
    if (!existente && (!clientId || !clientSecret)) {
      throw new BadRequestException('Informe Client ID e Client Secret para criar o perfil compartilhado.');
    }

    const previousFingerprint = existente
      ? this.credentialFingerprint(
          this.crypto.decrypt(existente.clientIdCriptografado).toString('utf8'),
          this.crypto.decrypt(existente.clientSecretCriptografado).toString('utf8')
        )
      : null;
    const data: Prisma.ApuracaoCBSCredencialUncheckedCreateInput = {
      nome,
      ambiente: dto.ambiente,
      ativo: dto.ativo ?? existente?.ativo ?? true,
      clientIdCriptografado: clientId ? this.crypto.encrypt(clientId) : existente!.clientIdCriptografado,
      clientSecretCriptografado: clientSecret ? this.crypto.encrypt(clientSecret) : existente!.clientSecretCriptografado
    };
    const saved = existente
      ? await this.prisma.apuracaoCBSCredencial.update({
          where: { id: existente.id },
          data,
          include: { _count: { select: { configuracoes: true } } }
        })
      : await this.prisma.apuracaoCBSCredencial.create({
          data,
          include: { _count: { select: { configuracoes: true } } }
        });
    if (previousFingerprint) this.cbsClient.limparToken(previousFingerprint);
    this.cbsClient.limparToken(this.credentialFingerprint(clientId ?? this.crypto.decrypt(saved.clientIdCriptografado).toString('utf8'), clientSecret ?? this.crypto.decrypt(saved.clientSecretCriptografado).toString('utf8')));
    return this.mapCredencial(saved);
  }

  async saveConfiguracao(clienteId: string, dto: SaveApuracaoCBSConfiguracaoDto, authUser: AuthenticatedUser) {
    const cliente = await this.prisma.cliente.findUnique({
      where: { id: clienteId },
      select: { id: true, razaoSocial: true, cnpj: true }
    });
    if (!cliente) {
      throw new NotFoundException('Cliente nao encontrado.');
    }

    const cnpjBase = this.getCnpjBase(cliente.cnpj);
    const existente = await this.prisma.apuracaoCBSConfiguracao.findUnique({ where: { clienteId } });
    const clientId = this.normalizeSecret(dto.clientId);
    const clientSecret = this.normalizeSecret(dto.clientSecret);
    if (Boolean(clientId) !== Boolean(clientSecret)) {
      throw new BadRequestException('Informe Client ID e Client Secret juntos para configurar a integracao.');
    }
    const credencialId = dto.credencialId !== undefined ? dto.credencialId || null : existente?.credencialId ?? null;
    let credencialCompartilhada: { id: string; nome: string; ativo: boolean; ambiente: ApuracaoCBSAmbiente; clientIdCriptografado: string; clientSecretCriptografado: string } | null = null;
    let clientIdCriptografado: string | null = null;
    let clientSecretCriptografado: string | null = null;

    if (credencialId) {
      if (authUser.role === 'cliente') {
        throw new ForbiddenException('Somente usuarios internos podem associar um perfil de credencial compartilhado.');
      }
      if (clientId || clientSecret) {
        throw new BadRequestException('Ao usar um perfil compartilhado, nao envie Client ID ou Client Secret no cadastro da empresa.');
      }
      credencialCompartilhada = await this.prisma.apuracaoCBSCredencial.findUnique({ where: { id: credencialId } });
      if (!credencialCompartilhada) {
        throw new NotFoundException('Perfil de credencial CBS nao encontrado.');
      }
      if (!credencialCompartilhada.ativo) {
        throw new BadRequestException('O perfil de credencial CBS selecionado esta pausado.');
      }
      if (credencialCompartilhada.ambiente !== dto.ambiente) {
        throw new BadRequestException('O ambiente da empresa deve ser igual ao ambiente do perfil de credencial compartilhado.');
      }
    } else if (clientId && clientSecret) {
      clientIdCriptografado = this.crypto.encrypt(clientId);
      clientSecretCriptografado = this.crypto.encrypt(clientSecret);
    } else if (existente && !existente.credencialId && existente.clientIdCriptografado && existente.clientSecretCriptografado) {
      clientIdCriptografado = existente.clientIdCriptografado;
      clientSecretCriptografado = existente.clientSecretCriptografado;
    } else {
      throw new BadRequestException('Informe um perfil compartilhado ou Client ID e Client Secret para configurar a integracao.');
    }

    const data: Prisma.ApuracaoCBSConfiguracaoUncheckedCreateInput = {
      clienteId,
      cnpjBase,
      credencialId,
      ambiente: dto.ambiente,
      ativo: dto.ativo ?? existente?.ativo ?? true,
      clientIdCriptografado,
      clientSecretCriptografado
    };

    const saved = await this.prisma.apuracaoCBSConfiguracao.upsert({
      where: { clienteId },
      create: data,
      update: {
        cnpjBase,
        credencialId,
        ambiente: data.ambiente,
        ativo: data.ativo,
        clientIdCriptografado: data.clientIdCriptografado,
        clientSecretCriptografado: data.clientSecretCriptografado
      },
      include: {
        cliente: { select: { id: true, razaoSocial: true, cnpj: true } },
        credencial: { select: { id: true, nome: true, ativo: true, ambiente: true } }
      }
    });
    if (existente && !existente.credencialId && existente.clientIdCriptografado && existente.clientSecretCriptografado) {
      this.cbsClient.limparToken(this.credentialFingerprint(
        this.crypto.decrypt(existente.clientIdCriptografado).toString('utf8'),
        this.crypto.decrypt(existente.clientSecretCriptografado).toString('utf8')
      ));
    }
    if (clientId && clientSecret) this.cbsClient.limparToken(this.credentialFingerprint(clientId, clientSecret));
    if (credencialCompartilhada) {
      this.cbsClient.limparToken(this.credentialFingerprint(
        this.crypto.decrypt(credencialCompartilhada.clientIdCriptografado).toString('utf8'),
        this.crypto.decrypt(credencialCompartilhada.clientSecretCriptografado).toString('utf8')
      ));
    }
    return this.mapConfiguracao(saved);
  }

  async startBatch(dto: StartApuracaoCBSLoteDto, authUser: AuthenticatedUser) {
    const requestedIds = [...new Set((dto.clienteIds ?? []).filter(Boolean))];
    let clienteIds: string[] | undefined;
    if (authUser.role === 'cliente') {
      const ownClientId = authUser.clienteId;
      if (!ownClientId) {
        throw new ForbiddenException('Usuario sem cliente vinculado.');
      }
      if (requestedIds.some((id) => id !== ownClientId) || (dto.clienteId && dto.clienteId !== ownClientId)) {
        throw new ForbiddenException('O lote so pode incluir a empresa vinculada ao usuario.');
      }
      clienteIds = [ownClientId];
    } else if (requestedIds.length) {
      clienteIds = requestedIds;
    } else if (dto.clienteId) {
      clienteIds = [dto.clienteId];
    }

    const configuracoesEncontradas = await this.prisma.apuracaoCBSConfiguracao.findMany({
      where: {
        ativo: true,
        cliente: { ativo: true, ...(clienteIds ? { id: { in: clienteIds } } : {}) }
      },
      include: {
        cliente: { select: { id: true, razaoSocial: true, cnpj: true } },
        credencial: { select: { id: true, nome: true, ativo: true, ambiente: true } }
      },
      orderBy: [{ cliente: { razaoSocial: 'asc' } }]
    });
    const configuracoes = configuracoesEncontradas.filter((item) => item.credencialId
      ? Boolean(item.credencial?.ativo)
      : Boolean(item.clientIdCriptografado && item.clientSecretCriptografado));

    if (clienteIds && configuracoes.length !== clienteIds.length) {
      throw new BadRequestException('Uma ou mais empresas selecionadas nao possuem configuracao CBS ativa.');
    }
    if (!configuracoes.length) {
      throw new BadRequestException('Nao ha empresas ativas com credenciais da CBS configuradas.');
    }

    const configuracaoIds = configuracoes.map((item) => item.id);
    const pendente = await this.prisma.apuracaoCBSSolicitacao.findFirst({
      where: { configuracaoId: { in: configuracaoIds }, status: { in: [...ATIVOS] } },
      include: { configuracao: { include: { cliente: { select: { razaoSocial: true } } } } }
    });
    if (pendente) {
      throw new ConflictException(`Ja existe uma consulta CBS em andamento para ${pendente.configuracao.cliente.razaoSocial}.`);
    }

    const lote = await this.prisma.apuracaoCBSLote.create({
      data: { usuarioId: authUser.userId, totalEmpresas: configuracoes.length }
    });
    await this.prisma.apuracaoCBSSolicitacao.createMany({
      data: configuracoes.flatMap((config) =>
        API_TIPOS.map((tipo) => ({ loteId: lote.id, configuracaoId: config.id, tipo, status: 'aguardando' as const }))
      )
    });

    setTimeout(() => void this.processPending().catch(() => undefined), 0).unref?.();
    return this.getLote(lote.id, authUser.role === 'cliente' ? authUser.clienteId : undefined);
  }

  async listLotes(clienteId?: string, limit = 30) {
    const lots = await this.prisma.apuracaoCBSLote.findMany({
      where: clienteId ? { solicitacoes: { some: { configuracao: { clienteId } } } } : {},
      orderBy: { createdAt: 'desc' },
      take: this.parseLimit(limit),
      include: this.loteInclude()
    });
    return { items: lots.map((lote) => this.mapLote(lote, clienteId)) };
  }

  async getLote(id: string, clienteId?: string) {
    const lote = await this.prisma.apuracaoCBSLote.findUnique({ where: { id }, include: this.loteInclude() });
    if (!lote) {
      throw new NotFoundException('Lote de apuracao CBS nao encontrado.');
    }
    if (clienteId && !lote.solicitacoes.some((item) => item.configuracao.clienteId === clienteId)) {
      throw new NotFoundException('Lote de apuracao CBS nao encontrado.');
    }
    return this.mapLote(lote, clienteId);
  }

  async getResultado(solicitacaoId: string, clienteId?: string) {
    const solicitacao = await this.prisma.apuracaoCBSSolicitacao.findUnique({
      where: { id: solicitacaoId },
      include: { configuracao: true }
    });
    if (!solicitacao || (clienteId && solicitacao.configuracao.clienteId !== clienteId)) {
      throw new NotFoundException('Resultado de apuracao nao encontrado.');
    }
    if (!solicitacao.arquivoStorageKey) {
      throw new NotFoundException('O arquivo de retorno ainda nao esta disponivel.');
    }
    const content = await this.storage.getObject(solicitacao.arquivoStorageKey);
    try {
      return JSON.parse(content.toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new NotFoundException('O arquivo de retorno nao pode ser lido.');
    }
  }

  async processPending(): Promise<void> {
    if (this.workerRunning) {
      return;
    }
    this.workerRunning = true;
    try {
      const now = new Date();
      const candidates = await this.prisma.apuracaoCBSSolicitacao.findMany({
        where: {
          AND: [
            {
              OR: [
                { status: 'aguardando' },
                { status: 'processando', proximaConsultaEm: { lte: now } },
                {
                  status: 'erro',
                  tiqueteSolicitacao: { not: null },
                  OR: [
                    { codigoErro: 'URL_DOWNLOAD_INVALIDA' },
                    { codigoErro: 'CONTRIBUINTE_DIVERGENTE' },
                    { codigoErro: 'CNPJ_BASE_RETORNO_DIVERGENTE' },
                    { codigoErro: 'ERRO_RECEITA_FEDERAL', mensagemErro: { contains: 'HTTP 429' } }
                  ]
                }
              ]
            },
            { OR: [{ leaseAte: null }, { leaseAte: { lt: now } }] }
          ]
        },
        orderBy: [{ solicitadoEm: 'asc' }],
        take: 20
      });

      for (const candidate of candidates) {
        const leaseId = randomUUID();
        const claimed = await this.prisma.apuracaoCBSSolicitacao.updateMany({
          where: {
            id: candidate.id,
            status: candidate.status,
            OR: [{ leaseAte: null }, { leaseAte: { lt: now } }]
          },
          data: { leaseId, leaseAte: new Date(Date.now() + 120_000) }
        });
        if (claimed.count !== 1) {
          continue;
        }
        await this.processSolicitacao(candidate.id, leaseId);
      }
    } catch (error) {
      this.logger.warn(`Falha no ciclo do worker CBS: ${this.safeErrorCode(error)}`);
    } finally {
      this.workerRunning = false;
    }
  }

  private async processSolicitacao(id: string, leaseId: string): Promise<void> {
    let tentativasConsulta = 0;
    try {
      const request = await this.prisma.apuracaoCBSSolicitacao.findUnique({
        where: { id },
        include: { configuracao: { include: { credencial: true } } }
      });
      if (!request || request.leaseId !== leaseId) {
        return;
      }
      tentativasConsulta = request.tentativasConsulta;
      const podeRetomarErroRecuperavel = request.status === 'erro'
        && Boolean(request.tiqueteSolicitacao)
        && (request.codigoErro === 'URL_DOWNLOAD_INVALIDA'
          || request.codigoErro === 'CONTRIBUINTE_DIVERGENTE'
          || request.codigoErro === 'CNPJ_BASE_RETORNO_DIVERGENTE'
          || (request.codigoErro === 'ERRO_RECEITA_FEDERAL' && request.mensagemErro?.includes('HTTP 429')));
      if (request.status === 'erro' && !podeRetomarErroRecuperavel) {
        return;
      }

      const credencial = request.configuracao.credencial;
      if (credencial && !credencial.ativo) {
        throw new ApuracaoCBSError('O perfil de credencial compartilhado foi pausado.', 'CREDENCIAL_INATIVA');
      }
      const clientIdCriptografado = credencial?.clientIdCriptografado ?? request.configuracao.clientIdCriptografado;
      const clientSecretCriptografado = credencial?.clientSecretCriptografado ?? request.configuracao.clientSecretCriptografado;
      if (!clientIdCriptografado || !clientSecretCriptografado) {
        throw new ApuracaoCBSError('A empresa nao possui credenciais CBS configuradas.', 'CREDENCIAL_AUSENTE');
      }
      const clientId = this.crypto.decrypt(clientIdCriptografado).toString('utf8');
      const clientSecret = this.crypto.decrypt(clientSecretCriptografado).toString('utf8');
      const credentialFingerprint = this.credentialFingerprint(clientId, clientSecret);
      const token = await this.cbsClient.obterToken({
        credentialFingerprint,
        clientId,
        clientSecret
      });

      if (request.status === 'aguardando') {
        const reserved = await this.reserveQuota(credentialFingerprint, request.tipo);
        if (!reserved) {
          await this.prisma.apuracaoCBSSolicitacao.update({
            where: { id },
            data: {
              status: 'limite_diario',
              codigoErro: 'LIMITE_DIARIO_LOCAL',
              mensagemErro: 'As quatro chamadas diarias desta API ja foram usadas para a credencial.',
              concluidoEm: new Date()
            }
          });
          return;
        }

        const submitted = await this.cbsClient.iniciarSolicitacao({
          ambiente: request.configuracao.ambiente as ApuracaoCBSAmbiente,
          tipo: request.tipo as ApiTipo,
          cnpjBase: request.configuracao.cnpjBase,
          token
        });
        const estimatedSeconds = submitted.tempoEstimadoSegundos;
        const pollAfterSeconds = estimatedSeconds && estimatedSeconds > 0 ? Math.min(Math.max(estimatedSeconds, 30), 300) : 60;
        await this.prisma.apuracaoCBSSolicitacao.update({
          where: { id },
          data: {
            status: 'processando',
            tiqueteSolicitacao: submitted.tiqueteSolicitacao,
            tempoEstimadoSegundos: estimatedSeconds,
            enviadoEm: new Date(),
            proximaConsultaEm: new Date(Date.now() + pollAfterSeconds * 1000),
            codigoErro: null,
            mensagemErro: null
          }
        });
        return;
      }

      if ((request.status !== 'processando' && !podeRetomarErroRecuperavel) || !request.tiqueteSolicitacao) {
        return;
      }
      if (request.enviadoEm && Date.now() - request.enviadoEm.getTime() > 4 * 60 * 60 * 1000) {
        await this.prisma.apuracaoCBSSolicitacao.update({
          where: { id },
          data: { status: 'expirada', codigoErro: 'EXPIRADA', mensagemErro: 'A solicitacao excedeu quatro horas de processamento.', concluidoEm: new Date() }
        });
        return;
      }

      const status = await this.cbsClient.consultarSituacao({
        ambiente: request.configuracao.ambiente as ApuracaoCBSAmbiente,
        tiqueteSolicitacao: request.tiqueteSolicitacao,
        token
      });
      const checkedAt = new Date();
      if (status.situacao === 'PENDENTE' || status.situacao === 'EM_PROCESSAMENTO') {
        const attempts = request.tentativasConsulta + 1;
        if (attempts >= MAX_TENTATIVAS_STATUS) {
          await this.prisma.apuracaoCBSSolicitacao.update({
            where: { id },
            data: {
              status: 'erro',
              codigoErro: 'LIMITE_CONSULTAS_STATUS',
              mensagemErro: 'O limite local de consultas de status foi atingido.',
              tentativasConsulta: attempts,
              ultimaConsultaEm: checkedAt,
              concluidoEm: checkedAt
            }
          });
          return;
        }
        await this.prisma.apuracaoCBSSolicitacao.update({
          where: { id },
          data: {
            status: 'processando',
            tentativasConsulta: attempts,
            ultimaConsultaEm: checkedAt,
            proximaConsultaEm: new Date(Date.now() + Math.min(60_000 * Math.max(attempts, 1), 15 * 60_000)),
            codigoErro: null,
            mensagemErro: null,
            concluidoEm: null
          }
        });
        return;
      }

      if (status.situacao === 'ERRO' || status.situacao === 'EXPIRADA') {
        await this.prisma.apuracaoCBSSolicitacao.update({
          where: { id },
          data: {
            status: status.situacao === 'EXPIRADA' ? 'expirada' : 'erro',
            codigoErro: status.codigoErro ?? status.situacao,
            mensagemErro: status.mensagemErro?.slice(0, 1000) ?? 'A Receita Federal encerrou a solicitacao com erro.',
            ultimaConsultaEm: checkedAt,
            concluidoEm: checkedAt
          }
        });
        return;
      }

      const signedDownload = await this.cbsClient.obterUrlDownload({
        ambiente: request.configuracao.ambiente as ApuracaoCBSAmbiente,
        tiqueteSolicitacao: request.tiqueteSolicitacao,
        token
      });
      if (signedDownload.urlAssinadaExpiraEm && Date.parse(signedDownload.urlAssinadaExpiraEm) <= Date.now()) {
        throw new ApuracaoCBSError('A URL de download retornada ja expirou.', 'URL_ASSINADA_EXPIRADA');
      }
      const fileBytes = await this.cbsClient.baixarArquivo(signedDownload.urlAssinada);
      const storageKey = `apuracao-assistida/cbs/${request.configuracao.cnpjBase}/${id}.json`;
      const payload = this.parsePayload(fileBytes);
      const retornoNi = this.normalizeCnpj(payload.ni);
      const retornoCnpjBase = retornoNi.length === 14 ? retornoNi.slice(0, 8) : retornoNi;
      if (retornoCnpjBase.length !== 8 || retornoCnpjBase !== request.configuracao.cnpjBase) {
        const retornoLabel = retornoCnpjBase || 'ausente ou invalido';
        throw new ApuracaoCBSError(
          `CNPJ base no retorno (${retornoLabel}) diverge do cadastrado (${request.configuracao.cnpjBase}).`,
          'CNPJ_BASE_RETORNO_DIVERGENTE_CONFIRMADO'
        );
      }
      if (this.toText(payload.tiqueteSolicitacao) !== request.tiqueteSolicitacao) {
        throw new ApuracaoCBSError('O tiquete do arquivo de retorno diverge da solicitacao.', 'TIQUETE_DIVERGENTE');
      }
      const resumo = this.summarize(request.tipo, payload);
      await this.storage.putObject(storageKey, fileBytes);
      await this.prisma.apuracaoCBSSolicitacao.update({
        where: { id },
        data: {
          status: 'concluida',
          arquivoStorageKey: storageKey,
          resumo: resumo as unknown as Prisma.InputJsonValue,
          ultimaConsultaEm: checkedAt,
          concluidoEm: checkedAt,
          proximaConsultaEm: null,
          codigoErro: null,
          mensagemErro: null
        }
      });
    } catch (error) {
      const code = this.safeErrorCode(error);
      const message = error instanceof ApuracaoCBSError ? error.message : 'Falha ao processar a solicitacao CBS.';
      this.logger.warn(`Solicitacao CBS ${id} falhou: ${code}`);
      if (error instanceof ApuracaoCBSError && error.httpStatus === 429 && (error.etapa === 'status' || error.etapa === 'download')) {
        const attempts = tentativasConsulta + 1;
        const retryAfterMs = error.retryAfterMs
          ?? Math.min(5 * 60_000 * (2 ** Math.min(tentativasConsulta, 4)), 60 * 60_000);
        const retryDelayMs = Math.min(Math.max(retryAfterMs, 30_000), 4 * 60 * 60_000);
        const retryAt = new Date(Date.now() + retryDelayMs);
        await this.prisma.apuracaoCBSSolicitacao.updateMany({
          where: { id, leaseId },
          data: {
            status: 'processando',
            codigoErro: 'RATE_LIMIT_RETRY',
            mensagemErro: `A Receita Federal limitou a consulta (HTTP 429). Nova tentativa agendada para ${retryAt.toLocaleString('pt-BR')}.`,
            tentativasConsulta: attempts,
            ultimaConsultaEm: new Date(),
            proximaConsultaEm: retryAt,
            concluidoEm: null
          }
        });
        return;
      }
      await this.prisma.apuracaoCBSSolicitacao.updateMany({
        where: { id, leaseId },
        data: {
          status: 'erro',
          codigoErro: code.slice(0, 100),
          mensagemErro: message.slice(0, 1000),
          concluidoEm: new Date(),
          proximaConsultaEm: null
        }
      });
    } finally {
      await this.prisma.apuracaoCBSSolicitacao.updateMany({
        where: { id, leaseId },
        data: { leaseId: null, leaseAte: null }
      });
      const request = await this.prisma.apuracaoCBSSolicitacao.findUnique({ where: { id }, select: { loteId: true } });
      if (request) {
        await this.refreshLoteStatus(request.loteId);
      }
    }
  }

  private async reserveQuota(credentialFingerprint: string, tipo: ApuracaoCBSApiTipo): Promise<boolean> {
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const existing = await this.prisma.apuracaoCBSQuota.findUnique({
        where: { credentialFingerprint_tipo_dia: { credentialFingerprint, tipo, dia: day } }
      });
      if (!existing) {
        try {
          await this.prisma.apuracaoCBSQuota.create({ data: { credentialFingerprint, tipo, dia: day, chamadas: 1 } });
          return true;
        } catch (error) {
          if (!this.isUniqueConstraintError(error)) {
            throw error;
          }
          continue;
        }
      }
      const reserved = await this.prisma.apuracaoCBSQuota.updateMany({
        where: { id: existing.id, chamadas: { lt: COTA_DIARIA_POR_API } },
        data: { chamadas: { increment: 1 } }
      });
      return reserved.count === 1;
    }
    return false;
  }

  private async refreshLoteStatus(loteId: string): Promise<void> {
    const requests = await this.prisma.apuracaoCBSSolicitacao.findMany({ where: { loteId }, select: { status: true } });
    const statuses = requests.map((request) => request.status);
    let status: ApuracaoCBSStatusLote = 'processando';
    if (statuses.length && statuses.every((item) => TERMINAIS.includes(item as (typeof TERMINAIS)[number]))) {
      const errors = statuses.filter((item) => item !== 'concluida').length;
      const successes = statuses.filter((item) => item === 'concluida').length;
      status = errors === 0 ? 'concluido' : successes > 0 ? 'concluido_com_erro' : 'erro';
    }
    await this.prisma.apuracaoCBSLote.update({ where: { id: loteId }, data: { status } });
  }

  private loteInclude() {
    return {
      solicitacoes: {
        include: {
          configuracao: { include: { cliente: { select: { id: true, razaoSocial: true, cnpj: true } } } }
        },
        orderBy: [{ configuracao: { cliente: { razaoSocial: 'asc' } } }, { tipo: 'asc' }]
      }
    } satisfies Prisma.ApuracaoCBSLoteInclude;
  }

  private mapConfiguracao(item: {
    clienteId: string;
    cnpjBase: string;
    ambiente: ApuracaoCBSAmbiente;
    ativo: boolean;
    updatedAt: Date;
    cliente: { id: string; razaoSocial: string; cnpj: string };
    credencialId?: string | null;
    clientIdCriptografado?: string | null;
    clientSecretCriptografado?: string | null;
    credencial?: { id: string; nome: string; ativo: boolean; ambiente: ApuracaoCBSAmbiente } | null;
  }) {
    return {
      clienteId: item.clienteId,
      razaoSocial: item.cliente.razaoSocial,
      cnpj: item.cliente.cnpj,
      cnpjBase: item.cnpjBase,
      ambiente: item.ambiente,
      ativo: item.ativo,
      tipoCredencial: item.credencialId ? 'compartilhada' : 'empresa',
      credencialId: item.credencial?.id ?? null,
      credencialNome: item.credencial?.nome ?? null,
      credencialAtiva: item.credencial ? item.credencial.ativo : true,
      credenciaisConfiguradas: Boolean(item.credencialId || (item.clientIdCriptografado && item.clientSecretCriptografado)),
      atualizadoEm: item.updatedAt.toISOString()
    };
  }

  private mapCredencial(item: {
    id: string;
    nome: string;
    ambiente: ApuracaoCBSAmbiente;
    ativo: boolean;
    updatedAt: Date;
    _count: { configuracoes: number };
  }) {
    return {
      id: item.id,
      nome: item.nome,
      ambiente: item.ambiente,
      ativo: item.ativo,
      empresasAssociadas: item._count.configuracoes,
      atualizadoEm: item.updatedAt.toISOString()
    };
  }

  private mapLote(
    lote: {
      id: string;
      status: ApuracaoCBSStatusLote;
      totalEmpresas: number;
      createdAt: Date;
      solicitacoes: Array<{
        id: string;
        tipo: ApuracaoCBSApiTipo;
        status: ApuracaoCBSStatusSolicitacao;
        tempoEstimadoSegundos: number | null;
        codigoErro: string | null;
        mensagemErro: string | null;
        resumo: Prisma.JsonValue | null;
        solicitadoEm: Date;
        enviadoEm: Date | null;
        concluidoEm: Date | null;
        configuracao: {
          clienteId: string;
          cnpjBase: string;
          cliente: { id: string; razaoSocial: string; cnpj: string };
        };
      }>;
    },
    clienteId?: string
  ) {
    const solicitacoes = lote.solicitacoes
      .filter((item) => !clienteId || item.configuracao.clienteId === clienteId)
      .map((item) => this.mapSolicitacao(item));
    const concluidas = solicitacoes.filter((item) => item.status === 'concluida').length;
    const pendentes = solicitacoes.filter((item) => ATIVOS.includes(item.status as (typeof ATIVOS)[number])).length;
    const erros = solicitacoes.length - concluidas - pendentes;
    const status: ApuracaoCBSStatusLote = pendentes
      ? 'processando'
      : erros === 0
        ? 'concluido'
        : concluidas > 0
          ? 'concluido_com_erro'
          : 'erro';
    const totalEmpresas = new Set(solicitacoes.map((item) => item.clienteId)).size || lote.totalEmpresas;
    return {
      id: lote.id,
      status,
      totalEmpresas,
      totalSolicitacoes: solicitacoes.length,
      concluidas,
      pendentes,
      erros,
      solicitacoes,
      criadoEm: lote.createdAt.toISOString()
    };
  }

  private mapSolicitacao(item: {
    id: string;
    tipo: ApuracaoCBSApiTipo;
    status: ApuracaoCBSStatusSolicitacao;
    tempoEstimadoSegundos: number | null;
    codigoErro: string | null;
    mensagemErro: string | null;
    resumo: Prisma.JsonValue | null;
    solicitadoEm: Date;
    enviadoEm: Date | null;
    concluidoEm: Date | null;
    configuracao: { clienteId: string; cnpjBase: string; cliente: { id: string; razaoSocial: string; cnpj: string } };
  }) {
    const summary = item.resumo && typeof item.resumo === 'object' && !Array.isArray(item.resumo) ? item.resumo as Record<string, unknown> : {};
    return {
      id: item.id,
      clienteId: item.configuracao.clienteId,
      razaoSocial: item.configuracao.cliente.razaoSocial,
      cnpj: item.configuracao.cliente.cnpj,
      cnpjBase: item.configuracao.cnpjBase,
      tipo: item.tipo,
      status: item.status,
      tempoEstimadoSegundos: item.tempoEstimadoSegundos,
      codigoErro: item.codigoErro,
      mensagemErro: item.mensagemErro,
      periodos: Array.isArray(summary.periodos) ? summary.periodos : [],
      solicitadoEm: item.solicitadoEm.toISOString(),
      enviadoEm: item.enviadoEm?.toISOString() ?? null,
      concluidoEm: item.concluidoEm?.toISOString() ?? null
    };
  }

  private summarize(tipo: ApuracaoCBSApiTipo, payload: Record<string, unknown>): ResumoArquivo {
    const apuracoes = Array.isArray(payload.apuracao) ? payload.apuracao : [];
    const periods = new Map<string, PeriodoResumo>();
    for (const rawEntry of apuracoes) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        continue;
      }
      const entry = rawEntry as Record<string, unknown>;
      if (tipo === 'debitos' || tipo === 'creditos') {
        const field = tipo === 'debitos' ? 'debitos' : 'creditos';
        const rows = Array.isArray(entry[field]) ? entry[field] as unknown[] : [];
        const period = this.getOrCreatePeriodo(periods, this.toText(entry.pa) ?? 'Sem competencia');
        period.quantidadeRegistros += rows.length;
        for (const row of rows) {
          const cbs = this.readObject(row, 'cbs');
          if (tipo === 'debitos') {
            period.totalApurado = this.add(period.totalApurado, this.readNumber(cbs.apurado));
            period.saldoDevedor = this.add(period.saldoDevedor, this.readNumber(cbs.saldoDevedor));
          } else {
            period.totalApurado = this.add(period.totalApurado, this.readNumber(cbs.apurado));
            const apropriacao = this.readObject(cbs, 'apropriacao');
            const naoUtilizado = this.readObject(this.readObject(apropriacao, 'utilizacao'), 'naoUtilizado');
            period.saldoCredor = this.add(period.saldoCredor, this.readNumber(naoUtilizado.saldoCredor));
          }
        }
        continue;
      }

      const payments = Array.isArray(entry.pagamentos) ? entry.pagamentos as unknown[] : [];
      for (const rawPayment of payments) {
        const payment = rawPayment && typeof rawPayment === 'object' && !Array.isArray(rawPayment) ? rawPayment as Record<string, unknown> : {};
        const paymentType = this.readNumber(payment.tipo);
        if (tipo === 'pagamentos' && paymentType !== 2) {
          continue;
        }
        if (tipo === 'recolhimentos' && paymentType !== 1) {
          continue;
        }
        const composition = Array.isArray(payment.composicao) ? payment.composicao as unknown[] : [];
        for (const rawItem of composition) {
          const compositionItem = rawItem && typeof rawItem === 'object' && !Array.isArray(rawItem) ? rawItem as Record<string, unknown> : {};
          const period = this.getOrCreatePeriodo(periods, this.toText(compositionItem.pa) ?? this.toText(entry.dataArrecadacao) ?? 'Sem competencia');
          period.quantidadeRegistros += 1;
          period.totalPago = this.add(period.totalPago, this.readNumber(compositionItem.total));
        }
      }
    }

    const periodos = [...periods.values()].sort((a, b) => a.pa.localeCompare(b.pa));
    return {
      geradoEm: this.toText(payload.geradoEm),
      quantidadePeriodos: periodos.length,
      quantidadeRegistros: periodos.reduce((sum, period) => sum + period.quantidadeRegistros, 0),
      periodos
    };
  }

  private getOrCreatePeriodo(periods: Map<string, PeriodoResumo>, pa: string): PeriodoResumo {
    const existing = periods.get(pa);
    if (existing) {
      return existing;
    }
    const created: PeriodoResumo = { pa, quantidadeRegistros: 0, totalApurado: null, saldoDevedor: null, saldoCredor: null, totalPago: null };
    periods.set(pa, created);
    return created;
  }

  private readObject(source: unknown, key: string): Record<string, unknown> {
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      return {};
    }
    const value = (source as Record<string, unknown>)[key];
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  }

  private readNumber(value: unknown): number | null {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  private add(current: number | null, value: number | null): number | null {
    if (value === null) {
      return current;
    }
    return (current ?? 0) + value;
  }

  private toText(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private parsePayload(bytes: Buffer): Record<string, unknown> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new ApuracaoCBSError('O arquivo de retorno nao e um JSON valido.', 'ARQUIVO_JSON_INVALIDO');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray((parsed as Record<string, unknown>).apuracao)) {
      throw new ApuracaoCBSError('A estrutura do arquivo de retorno CBS e invalida.', 'ARQUIVO_ESTRUTURA_INVALIDA');
    }
    return parsed as Record<string, unknown>;
  }

  private normalizeSecret(value?: string): string | null {
    const normalized = value?.trim();
    return normalized || null;
  }

  private credentialFingerprint(clientId: string, clientSecret: string): string {
    return createHash('sha256').update(clientId).update('\0').update(clientSecret).digest('hex');
  }

  private getCnpjBase(cnpj: string): string {
    const normalized = this.normalizeCnpj(cnpj);
    if (normalized.length < 8) {
      throw new BadRequestException('O CNPJ do cliente nao permite formar uma raiz de oito caracteres.');
    }
    return normalized.slice(0, 8);
  }

  private normalizeCnpj(value: unknown): string {
    return typeof value === 'string' ? value.replace(/[^0-9a-z]/gi, '').toUpperCase() : '';
  }

  private parseLimit(value: number): number {
    return Number.isInteger(value) && value > 0 ? Math.min(value, 100) : 30;
  }

  private parsePositiveInteger(value: string | undefined, fallback: number): number {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
  }

  private safeErrorCode(error: unknown): string {
    if (error instanceof ApuracaoCBSError) {
      return error.codigo;
    }
    if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
      return error.code;
    }
    return 'ERRO_APURACAO_CBS';
  }

  private isUniqueConstraintError(error: unknown): boolean {
    return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'P2002');
  }
}
