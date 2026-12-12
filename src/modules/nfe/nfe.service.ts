import { BadRequestException, forwardRef, Inject, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  Certificado,
  NfeAmbiente,
  NfeDocumentoOrigem,
  NfeSyncControle,
  NfeSyncStatus,
  NfeTipoRelacao,
  Prisma
} from '@prisma/client';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { DANFE_PDF_GENERATOR, DanfePdfGenerator } from '../../integrations/danfe/danfe.types';
import {
  DOMINIO_NFE_XML_SOURCE,
  DominioNfeCatalogRecord,
  DominioNfeXmlSource
} from '../../integrations/dominio-nfe/dominio-nfe.types';
import { LocalStorageService } from '../storage/storage.service';
import { PrismaService } from '../../prisma/prisma.service';
import { NfseService } from '../nfse/nfse.service';
import { CteService } from '../cte/cte.service';
import {
  NFE_DISTRIBUICAO_CLIENT,
  NfeDistribuicaoClient,
  NfeDistribuicaoDocument,
  NfeDistribuicaoResult
} from '../../integrations/nfe-distribuicao/nfe-distribuicao.types';
import { DashboardNfeStatsQueryDto } from './dto/dashboard-stats.dto';
import { Cst060AnalysisResponseDto, QueryCst060AnalysisDto } from './dto/cst-060-analysis.dto';
import { GetDominioNfeXmlDto } from './dto/dominio-xml.dto';
import { ImportNfeFromDominioDto } from './dto/import-dominio.dto';
import { EnableAllNfeSyncDto } from './dto/enable-all-sync.dto';
import { EnableNfeSyncDto } from './dto/enable-sync.dto';
import { DownloadLoteDto } from './dto/download-lote.dto';
import { ImportNfeXmlDto } from './dto/import-xml.dto';
import { PauseNfeSyncDto } from './dto/pause-sync.dto';
import { PreviewDominioDocumentsDto } from './dto/preview-dominio-documents.dto';
import { QueryNfeByChaveDto } from './dto/query-by-chave.dto';
import { QueryNfeByNsuDto } from './dto/query-by-nsu.dto';
import { QueryNfeDto } from './dto/query-nfe.dto';
import { RunNfeSyncDto } from './dto/run-sync.dto';
import { RunSefazCpfImportDto } from './dto/run-sefaz-cpf-import.dto';
import { ExecuteSefazDiagnosticDto, StartSefazDiagnosticDto } from './dto/sefaz-diagnostic.dto';
import { SincronizarNfeEventosDto } from './dto/sincronizar-eventos.dto';
import { StartNfeSyncDto } from './dto/start-sync.dto';
import { UpdateNfeSchedulerSettingsDto } from './dto/update-scheduler-settings.dto';
import { MonofasicoAliquotaPeriodoDto, UpdateMonofasicoAliquotasDto } from './dto/update-monofasico-aliquotas.dto';
import { NfeXmlParserService, ParsedCst060Item, ParsedDfeEvento, ParsedNfe } from './nfe-xml-parser.service';
import { NfeManifestacaoService } from './nfe-manifestacao.service';

type NfeNightlySweepConfigFile = {
  enabled?: boolean;
  activeSlots?: string[];
  scheduleVersion?: number;
};

type NfeMonofasicoAliquotasConfigFile = {
  periodos?: MonofasicoAliquotaPeriodoDto[];
};

type SefazDiagnosticModeState = {
  controlId: string;
  clienteId: string;
  estabelecimentoId: string;
  certificadoId: string;
  actorHash: string;
  ambiente: NfeAmbiente;
  actorType: 'CPF' | 'CNPJ';
  expiresAt: string;
};

type SefazDfeQueryMethod = 'distNSU' | 'consNSU' | 'consChNFe';

type SefazPointQueryQuotaEntry = {
  timestamps: number[];
  blockedUntil?: number;
};

type NfeNightlySweepSlot = {
  time: string;
  hour: number;
  minute: number;
};

type NfeSyncSourceMode = 'distribuicao' | 'dominio' | 'dominio_chave';

type SefazCpfHistoricalBackfill = {
  nextNsu: bigint;
  maxNsu: bigint;
  dataInicio: string;
  dataFim: string;
  certificateId?: string;
};

type SefazCpfHistoricalDiagnostics = {
  method: 'consNSU';
  status: 'concluida' | 'parcial' | 'aguardando_sefaz' | 'falha' | 'sem_documentos';
  cStat: string | null;
  xMotivo: string | null;
  dataEmissaoInicio: string;
  dataEmissaoFim: string;
  consultasExecutadas: number;
  nsuAtual: string | null;
  proximoNsu: string | null;
  disponivelApos: string | null;
  documentosRetornados: number;
  xmlsCompletos: number;
  resumos: number;
  eventos: number;
  foraDoPeriodo: number;
  documentosImportados: number;
  descartadosComFalha: number;
};

type SefazDfeRunDiagnostic = {
  controlId?: string;
  estabelecimentoId?: string;
  method: 'distNSU' | 'consNSU' | 'consChNFe';
  clientMode: 'real' | 'mock';
  actorType: 'CPF' | 'CNPJ';
  ambiente: NfeAmbiente;
  httpStatus: number | null;
  cStat: string | null;
  xMotivo: string | null;
  ultNsu: string | null;
  maxNsu: string | null;
  documentsReceived: number;
  documentsDecoded: number;
  docZipDiscarded: number;
  schemaCounts: Record<string, number>;
  documentsFiltered: number;
  documentsAttempted: number;
  documentsProcessed: number;
  documentsNew: number;
  documentsUpdated: number;
  documentsDuplicates: number;
  documentsFailed: number;
  documentsNotAttempted: number;
  processingResult: 'concluido' | 'sem_documentos' | 'aguardando_sefaz' | 'falha';
  failureStage: 'before_response' | 'sefaz_response' | 'docZip_decode' | 'document_parse_or_persist' | 'cursor_update' | null;
};

type NfeSyncRunFailureDetail = {
  kind: 'documento' | 'controle';
  status:
    | 'persistido'
    | 'ignorado_sem_vinculo'
    | 'ignorado_xml_nao_fiscal'
    | 'ignorado_xml_cte'
    | 'ignorado_ja_completo'
    | 'ignorado_chave_invalida'
    | 'ignorado_chave_cte'
    | 'falha';
  clientId: string;
  estabelecimentoId: string;
  ambiente: NfeAmbiente;
  cnpjConsulta: string;
  catalogoId?: number;
  chaveAcesso?: string;
  numeroNfe?: string;
  serie?: string;
  modelo?: string;
  mensagem: string;
};

type NfeSyncRunResult = {
  processed: number;
  documentsSaved: number;
  documentsNew?: number;
  documentsUpdated?: number;
  documentsDuplicates?: number;
  failures: number;
  executionDetails: NfeSyncRunFailureDetail[];
  failureDetails: NfeSyncRunFailureDetail[];
  cpfDiagnostics?: SefazCpfHistoricalDiagnostics;
  sefazDiagnostics?: SefazDfeRunDiagnostic[];
};

type NfePersistedDocument = Prisma.NfeDocumentoGetPayload<Record<string, never>> & {
  persistenceAction?: 'novo' | 'atualizado' | 'duplicado';
};

type NfeSyncActivationResult = {
  clienteId: string;
  ambiente: NfeAmbiente;
  controlesCriadosOuReativados: number;
  controlesInicializados: number;
  controlesReativados: number;
  falhas: number;
  detalhes: Array<{
    estabelecimentoId: string;
    cnpjConsulta: string;
    status: 'inicializado' | 'reativado' | 'falha';
    mensagem: string;
  }>;
};

type DominioImportCategory =
  | 'nfe_documento'
  | 'nfe_evento'
  | 'cte_documento'
  | 'cte_evento'
  | 'nfse_documento'
  | 'outro_documento';

type DominioImportSummary = {
  nfeDocumentos: number;
  nfeEventos: number;
  cteDocumentos: number;
  cteEventos: number;
  nfseDocumentos: number;
  outrosDocumentos: number;
  totalDocumentosPrincipais: number;
  totalEventos: number;
  totalXmlsImportados: number;
};

type NfeDownloadByKeyPreviewRow = {
  kind: 'documento' | 'controle';
  clientId: string;
  estabelecimentoId: string;
  ambiente: NfeAmbiente;
  cnpjConsulta: string;
  catalogoId?: number;
  chaveAcesso?: string;
  modelo?: string;
  mensagem: string;
};

type NfeDownloadByKeyPreviewResult = {
  processed: number;
  pendingDownloads: number;
  failures: number;
  rows: NfeDownloadByKeyPreviewRow[];
};

@Injectable()
export class NfeService implements OnModuleInit, OnModuleDestroy {
  private static readonly NIGHTLY_SWEEP_AVAILABLE_SLOTS = ['18:00', '20:00', '22:00', '23:00', '00:00', '02:00', '04:00', '06:00'];
  private static readonly SEFAZ_DFE_COOLDOWN_MS = 60 * 60 * 1000;
  private static readonly SEFAZ_CPF_HISTORICAL_NSUS_PER_RUN = 15;
  private static readonly activeSefazActorQueries = new Set<string>();
  private static readonly NIGHTLY_SWEEP_CONFIG_STORAGE_KEY = 'settings/nfe-nightly-sweep.json';
  private static readonly SEFAZ_DIAGNOSTIC_MODE_STORAGE_KEY = 'settings/nfe-sefaz-diagnostic-mode.json';
  private static readonly SEFAZ_POINT_QUERY_QUOTA_STORAGE_KEY = 'settings/nfe-sefaz-point-query-quota.json';
  private static readonly SEFAZ_DIAGNOSTIC_MODE_TTL_MS = 30 * 60 * 1000;
  private static readonly SEFAZ_POINT_QUERY_QUOTA_WINDOW_MS = 60 * 60 * 1000;
  private static readonly SEFAZ_POINT_QUERY_MAX_PER_HOUR = 20;
  private static readonly activeSefazPointQueryQuotaActors = new Set<string>();
  private static readonly DOMINIO_CHAVE_DATA_EMISSAO_INICIO = '2026-01-02';
  private static readonly MONOFASICO_ALIQUOTAS_STORAGE_KEY = 'settings/nfe-monofasico-aliquotas.json';
  private static readonly MONOFASICO_ALIQUOTAS_DEFAULT: MonofasicoAliquotaPeriodoDto[] = [
    { aliquota: 1.12, dataInicio: '2000-01-01', dataFim: '2026-02-05' },
    { aliquota: 1.17, dataInicio: '2026-02-06', dataFim: null }
  ];
  private readonly logger = new Logger(NfeService.name);
  private autoSyncTimer: NodeJS.Timeout | null = null;
  private nightlySweepTimer: NodeJS.Timeout | null = null;
  private autoSyncRunning = false;
  private nightlySweepRunning = false;
  private lastNightlySweepExecutionKey: string | null = null;
  private readonly executedNightlySweepKeys = new Set<string>();
  private readonly autoSyncEnabled = process.env.NFE_SYNC_AUTO_RUN_ENABLED !== 'false';
  private readonly autoSyncIntervalMs = this.parsePositiveNumberEnv('NFE_SYNC_AUTO_RUN_INTERVAL_MS', 5 * 60 * 1000);
  private readonly autoSyncStartupDelayMs = this.parsePositiveNumberEnv('NFE_SYNC_AUTO_RUN_STARTUP_DELAY_MS', 15000);
  private nightlySweepEnabled = process.env.NFE_SYNC_NIGHTLY_SWEEP_ENABLED !== 'false';
  private readonly nightlySweepCheckIntervalMs = this.parsePositiveNumberEnv('NFE_SYNC_NIGHTLY_SWEEP_CHECK_INTERVAL_MS', 60000);
  private readonly nightlySweepHour = this.parseBoundedIntegerEnv('NFE_SYNC_NIGHTLY_SWEEP_HOUR', 23, 0, 23);
  private readonly nightlySweepMinute = this.parseBoundedIntegerEnv('NFE_SYNC_NIGHTLY_SWEEP_MINUTE', 0, 0, 59);
  private nightlySweepActiveSlots = this.resolveInitialNightlySweepSlots();
  private readonly nightlySweepTimezoneOffsetMinutes = this.parseBoundedIntegerEnv(
    'NFE_SYNC_NIGHTLY_SWEEP_TIMEZONE_OFFSET_MINUTES',
    -180,
    -720,
    840
  );
  private monofasicoAliquotas: MonofasicoAliquotaPeriodoDto[] = NfeService.MONOFASICO_ALIQUOTAS_DEFAULT;
  private sefazDiagnosticMode: SefazDiagnosticModeState | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly parser: NfeXmlParserService,
    private readonly nfseService: NfseService,
    private readonly storage: LocalStorageService,
    @Inject(DANFE_PDF_GENERATOR) private readonly danfePdfGenerator: DanfePdfGenerator,
    @Inject(forwardRef(() => CteService)) private readonly cteService: CteService,
    @Inject(NFE_DISTRIBUICAO_CLIENT) private readonly distribuicaoClient: NfeDistribuicaoClient,
    @Inject(DOMINIO_NFE_XML_SOURCE) private readonly dominioXmlSource: DominioNfeXmlSource,
    private readonly nfeManifestacaoService: NfeManifestacaoService
  ) {}

  async onModuleInit(): Promise<void> {
    await this.loadNightlySweepConfig();
    await this.loadMonofasicoAliquotasConfig();
    await this.loadSefazDiagnosticMode();

    if (this.autoSyncEnabled) {
      this.autoSyncTimer = setInterval(() => {
        void this.runAutomaticSyncCycle();
      }, this.autoSyncIntervalMs);
      this.autoSyncTimer.unref?.();

      const autoSyncStartupTimer = setTimeout(() => {
        void this.runAutomaticSyncCycle();
      }, this.autoSyncStartupDelayMs);
      autoSyncStartupTimer.unref?.();

      this.logger.log(`Execucao automatica de NF-e habilitada a cada ${this.autoSyncIntervalMs}ms`);
    } else {
      this.logger.log('Execucao automatica de NF-e desativada (NFE_SYNC_AUTO_RUN_ENABLED=false)');
    }

    this.refreshNightlySweepTimer();
  }

  onModuleDestroy(): void {
    if (this.autoSyncTimer) {
      clearInterval(this.autoSyncTimer);
      this.autoSyncTimer = null;
    }

    if (this.nightlySweepTimer) {
      clearInterval(this.nightlySweepTimer);
      this.nightlySweepTimer = null;
    }
  }

  schedulerStatus(): {
    sourceMode: NfeSyncSourceMode;
    autoSync: {
      enabled: boolean;
      running: boolean;
      intervalMs: number;
      startupDelayMs: number;
    };
    nightlySweep: {
      enabled: boolean;
      running: boolean;
      hour: number;
      minute: number;
      activeSlots: string[];
      availableSlots: string[];
      timezoneOffsetMinutes: number;
      checkIntervalMs: number;
      lastRunExecutionKey: string | null;
      nextRunAt: string | null;
    };
  } {
    return {
      sourceMode: this.getSyncSourceMode(),
      autoSync: {
        enabled: this.autoSyncEnabled,
        running: this.autoSyncRunning,
        intervalMs: this.autoSyncIntervalMs,
        startupDelayMs: this.autoSyncStartupDelayMs
      },
      nightlySweep: {
        enabled: this.nightlySweepEnabled,
        running: this.nightlySweepRunning,
        hour: this.getReferenceNightlySweepSlot().hour,
        minute: this.getReferenceNightlySweepSlot().minute,
        activeSlots: [...this.nightlySweepActiveSlots],
        availableSlots: [...NfeService.NIGHTLY_SWEEP_AVAILABLE_SLOTS],
        timezoneOffsetMinutes: this.nightlySweepTimezoneOffsetMinutes,
        checkIntervalMs: this.nightlySweepCheckIntervalMs,
        lastRunExecutionKey: this.lastNightlySweepExecutionKey,
        nextRunAt: this.nightlySweepEnabled ? this.resolveNextNightlySweepAt(new Date())?.toISOString() ?? null : null
      }
    };
  }

  async updateSchedulerSettings(params: UpdateNfeSchedulerSettingsDto) {
    if (typeof params.enabled === 'boolean') {
      this.nightlySweepEnabled = params.enabled;
    }

    if (params.activeSlots) {
      this.nightlySweepActiveSlots = this.normalizeNightlySweepSlots(params.activeSlots);
    }

    await this.saveNightlySweepConfig();
    this.refreshNightlySweepTimer();
    return this.schedulerStatus();
  }

  getMonofasicoAliquotas(): { periodos: MonofasicoAliquotaPeriodoDto[] } {
    return {
      periodos: this.sortMonofasicoAliquotaPeriodos(this.monofasicoAliquotas)
    };
  }

  async updateMonofasicoAliquotas(dto: UpdateMonofasicoAliquotasDto): Promise<{ periodos: MonofasicoAliquotaPeriodoDto[] }> {
    const periodos = this.sortMonofasicoAliquotaPeriodos(
      dto.periodos.map((periodo) => ({
        aliquota: periodo.aliquota,
        dataInicio: periodo.dataInicio,
        dataFim: periodo.dataFim ?? null
      }))
    );

    this.validateMonofasicoAliquotaPeriodos(periodos);

    this.monofasicoAliquotas = periodos;
    await this.saveMonofasicoAliquotasConfig();
    return this.getMonofasicoAliquotas();
  }

  private sortMonofasicoAliquotaPeriodos(periodos: MonofasicoAliquotaPeriodoDto[]): MonofasicoAliquotaPeriodoDto[] {
    return [...periodos].sort(
      (left, right) => this.toDateStringTimestamp(left.dataInicio) - this.toDateStringTimestamp(right.dataInicio)
    );
  }

  private toDateStringTimestamp(value?: string | null): number {
    if (!value) {
      return NaN;
    }

    return Date.parse(value);
  }

  private parseDateFilterBoundary(value?: string | null, endOfDay = false): Date | undefined {
    const text = String(value || '').trim();
    if (!text) {
      return undefined;
    }

    // Datas sem horario representam um dia do calendario. Ja timestamps completos
    // devem preservar o instante e seu fuso para nao deslocar o limite do filtro.
    const dateMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dateMatch) {
      const year = Number(dateMatch[1]);
      const month = Number(dateMatch[2]);
      const day = Number(dateMatch[3]);
      if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
        return endOfDay
          ? new Date(year, month - 1, day, 23, 59, 59, 999)
          : new Date(year, month - 1, day, 0, 0, 0, 0);
      }
    }

    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }

  private validateMonofasicoAliquotaPeriodos(periodosOrdenados: MonofasicoAliquotaPeriodoDto[]): void {
    periodosOrdenados.forEach((periodo, index) => {
      const inicio = this.toDateStringTimestamp(periodo.dataInicio);
      if (!Number.isFinite(inicio)) {
        throw new BadRequestException(`Data de inicio invalida no periodo ${index + 1}.`);
      }

      if (!(periodo.aliquota > 0)) {
        throw new BadRequestException(`Aliquota invalida no periodo ${index + 1}: informe um valor maior que zero.`);
      }

      if (periodo.dataFim) {
        const fim = this.toDateStringTimestamp(periodo.dataFim);
        if (!Number.isFinite(fim)) {
          throw new BadRequestException(`Data final invalida no periodo ${index + 1}.`);
        }

        if (fim < inicio) {
          throw new BadRequestException(`A data final do periodo ${index + 1} nao pode ser anterior a data de inicio.`);
        }
      }

      const anterior = periodosOrdenados[index - 1];
      if (anterior) {
        if (!anterior.dataFim) {
          throw new BadRequestException(
            `O periodo iniciado em ${anterior.dataInicio} precisa de uma data final antes do periodo seguinte comecar.`
          );
        }

        if (this.toDateStringTimestamp(anterior.dataFim) >= inicio) {
          throw new BadRequestException(
            `Os periodos com inicio em ${anterior.dataInicio} e ${periodo.dataInicio} estao se sobrepondo.`
          );
        }
      }
    });
  }

  async ativarSyncNoNsuAtual(
    dto: EnableNfeSyncDto
  ): Promise<NfeSyncActivationResult> {
    if (this.usesDominioSyncSource()) {
      const ambiente = dto.ambiente ?? NfeAmbiente.producao;
      const establishments = await this.resolveTargetEstablishments(dto.clienteId);
      const dominioResults: NfeSyncActivationResult[] = [];
      const distribuicaoEstablishments = establishments.filter((item) => this.isCpf(item.cnpj));

      for (const establishment of establishments.filter((item) => this.isCnpj(item.cnpj))) {
        dominioResults.push(
          await this.prepareDominioControls({
            clienteId: dto.clienteId,
            estabelecimentoId: establishment.id,
            ambiente
          })
        );
      }

      const distribuicaoResult = await this.ativarSyncNoNsuAtualViaDistribuicao(dto, distribuicaoEstablishments);
      return this.mergeActivationResults(dto.clienteId, ambiente, [...dominioResults, distribuicaoResult]);
    }

    return this.ativarSyncNoNsuAtualViaDistribuicao(dto);
  }

  private async ativarSyncNoNsuAtualViaDistribuicao(
    dto: EnableNfeSyncDto,
    targetEstablishments?: Awaited<ReturnType<NfeService['resolveTargetEstablishments']>>
  ): Promise<NfeSyncActivationResult> {

    await this.ensureClientEligibleForNfeSync(dto.clienteId);
    const ambiente = dto.ambiente ?? NfeAmbiente.producao;
    const resolvedEstablishments = targetEstablishments ?? (await this.resolveTargetEstablishments(dto.clienteId));
    const establishmentsByActor = new Map<string, (typeof resolvedEstablishments)[number]>();
    for (const establishment of resolvedEstablishments) {
      const actor = this.normalizeCnpj(establishment.cnpj) || establishment.cnpj;
      if (!establishmentsByActor.has(actor)) establishmentsByActor.set(actor, establishment);
    }
    const establishments = Array.from(establishmentsByActor.values());
    const detalhes: Array<{
      estabelecimentoId: string;
      cnpjConsulta: string;
      status: 'inicializado' | 'reativado' | 'falha';
      mensagem: string;
    }> = [];
    let controlesInicializados = 0;
    let controlesReativados = 0;
    let falhas = 0;

    for (const establishment of establishments) {
      const cnpjConsulta = establishment.cnpj;

      try {
        const certificate = await this.findActiveCertificateOrThrow(dto.clienteId, establishment.id, cnpjConsulta);
        const existing = await this.prisma.nfeSyncControle.findFirst({
          where: {
            clienteId: dto.clienteId,
            estabelecimentoId: establishment.id,
            cnpjConsulta,
            ambiente
          }
        });
        const wasDominioControl = String(existing?.ultimaMensagem || '').toLowerCase().includes('banco dominio');
        const shouldRecaptureBase = existing
          ? (existing.ultimoNsuConsultado === 0n && existing.maxNsu === 0n) || wasDominioControl
          : false;

        if (existing && !shouldRecaptureBase) {
          await this.prisma.nfeSyncControle.update({
            where: { id: existing.id },
            data: {
              status: NfeSyncStatus.ativo,
              ultimaMensagem: 'Busca de NF-e reativada mantendo o NSU base existente'
            }
          });
          controlesReativados += 1;
          detalhes.push({
            estabelecimentoId: establishment.id,
            cnpjConsulta,
            status: 'reativado',
            mensagem: 'Controle existente reativado'
          });
          continue;
        }

        const cUfAutor = this.resolveCUfAutorFromEstablishment(establishment);
        const currentNsuResult = await this.distribuicaoClient.distribuirPorNsu({
          cnpjConsulta,
          cUfAutor,
          ultNsu: 0n,
          ambiente,
          certificateId: certificate.id
        });

        if (currentNsuResult.statusCode !== 200) {
          throw new BadRequestException(
            currentNsuResult.xMotivo ?? `Falha ao consultar NSU atual da NF-e. HTTP ${currentNsuResult.statusCode}.`
          );
        }

        this.assertInitialCaptureResult(currentNsuResult, cnpjConsulta);

        if (existing && shouldRecaptureBase) {
          await this.prisma.nfeSyncControle.update({
            where: { id: existing.id },
            data: {
              ultimoNsuConsultado: currentNsuResult.maxNsu,
              maxNsu: currentNsuResult.maxNsu,
              status: NfeSyncStatus.ativo,
              ultimaExecucao: new Date(),
              ultimaMensagem: `Busca de NF-e via SEFAZ reativada e posicionada no NSU atual ${currentNsuResult.maxNsu.toString()}`
            }
          });
          controlesReativados += 1;
          detalhes.push({
            estabelecimentoId: establishment.id,
            cnpjConsulta,
            status: 'reativado',
            mensagem: `Controle existente reposicionado no NSU atual ${currentNsuResult.maxNsu.toString()}`
          });
          continue;
        }

        await this.prisma.nfeSyncControle.create({
          data: {
            clienteId: dto.clienteId,
            estabelecimentoId: establishment.id,
            cnpjConsulta,
            ambiente,
            ultimoNsuConsultado: currentNsuResult.maxNsu,
            maxNsu: currentNsuResult.maxNsu,
            status: NfeSyncStatus.ativo,
            ultimaExecucao: new Date(),
            ultimaMensagem: `Busca de NF-e via SEFAZ habilitada a partir do NSU atual ${currentNsuResult.maxNsu.toString()}`
          }
        });
        controlesInicializados += 1;
        detalhes.push({
          estabelecimentoId: establishment.id,
          cnpjConsulta,
          status: 'inicializado',
          mensagem: `Controle criado no NSU atual ${currentNsuResult.maxNsu.toString()}`
        });
      } catch (error) {
        falhas += 1;
        detalhes.push({
          estabelecimentoId: establishment.id,
          cnpjConsulta,
          status: 'falha',
          mensagem: this.toErrorMessage(error)
        });
      }
    }

    return {
      clienteId: dto.clienteId,
      ambiente,
      controlesCriadosOuReativados: controlesInicializados + controlesReativados,
      controlesInicializados,
      controlesReativados,
      falhas,
      detalhes
    };
  }

  async ativarSyncNoNsuAtualParaTodos(
    dto: EnableAllNfeSyncDto = {}
  ): Promise<{
    ambiente: NfeAmbiente;
    clientesProcessados: number;
    clientesComSucesso: number;
    controlesCriadosOuReativados: number;
    controlesInicializados: number;
    controlesReativados: number;
    falhas: number;
    detalhes: Array<{ clienteId: string; sucesso: boolean; mensagem: string }>;
  }> {
    const ambiente = dto.ambiente ?? NfeAmbiente.producao;
    const clients = await this.prisma.cliente.findMany({
      where: {
        ativo: true,
        nfeHabilitado: true
      },
      orderBy: { createdAt: 'asc' }
    });
    const detalhes: Array<{ clienteId: string; sucesso: boolean; mensagem: string }> = [];
    let clientesComSucesso = 0;
    let controlesCriadosOuReativados = 0;
    let controlesInicializados = 0;
    let controlesReativados = 0;
    let falhas = 0;

    for (const client of clients) {
      try {
        const result = await this.ativarSyncNoNsuAtual({
          clienteId: client.id,
          ambiente
        });
        const activated = result.controlesCriadosOuReativados;
        const hasSuccess = activated > 0 && result.falhas < result.detalhes.length;
        if (hasSuccess) {
          clientesComSucesso += 1;
        }
        controlesCriadosOuReativados += result.controlesCriadosOuReativados;
        controlesInicializados += result.controlesInicializados;
        controlesReativados += result.controlesReativados;
        falhas += result.falhas;
        detalhes.push({
          clienteId: client.id,
          sucesso: hasSuccess,
          mensagem: `${result.controlesCriadosOuReativados} controle(s) preparados; ${result.falhas} falha(s)`
        });
      } catch (error) {
        falhas += 1;
        detalhes.push({
          clienteId: client.id,
          sucesso: false,
          mensagem: this.toErrorMessage(error)
        });
      }
    }

    return {
      ambiente,
      clientesProcessados: clients.length,
      clientesComSucesso,
      controlesCriadosOuReativados,
      controlesInicializados,
      controlesReativados,
      falhas,
      detalhes
    };
  }

  async findAll(query: QueryNfeDto) {
    const where = this.buildBaseWhere(query);
    const cnpjConsulta = this.normalizeCnpj(query.cnpjConsulta);
    const andConditions = this.getAndConditions(where);
    const { page, pageSize, skip } = this.resolvePagination(query);

    if (query.somenteResumos) {
      andConditions.push({ resumoDisponivel: true });
    } else if (query.somenteXmlCompleto !== false) {
      andConditions.push({ xmlCompletoDisponivel: true });
    }

    if (cnpjConsulta) {
      const tipoRelacao = query.tipoRelacao ?? 'ambas';

      if (tipoRelacao === 'emitidas') {
        andConditions.push({ cnpjEmitente: cnpjConsulta });
      } else if (tipoRelacao === 'recebidas') {
        andConditions.push({ cnpjDestinatario: cnpjConsulta });
      } else {
        andConditions.push({
          OR: [{ cnpjEmitente: cnpjConsulta }, { cnpjDestinatario: cnpjConsulta }]
        });
      }
    }

    const [total, rawItems] = await Promise.all([
      this.prisma.nfeDocumento.count({ where }),
      this.findManyDocumentosWithEventos({
        where,
        orderBy: [{ dataEmissao: 'desc' }, { createdAt: 'desc' }],
        ...(query.all ? {} : { skip, take: pageSize })
      }, query.clienteId)
    ]);
    const tenantItems = query.clienteId
      ? rawItems.map((item) => this.toTenantDocument(item, query.clienteId!))
      : rawItems;
    const { items, duplicatesRemoved } = this.deduplicateDocumentosForList(tenantItems);
    if (duplicatesRemoved > 0) {
      this.logger.warn(`Listagem de NF-e ocultou ${duplicatesRemoved} duplicata(s) legada(s) por ambiente + chave_acesso.`);
    }

    const effectiveTotal = query.all ? items.length : total;
    const effectivePageSize = query.all ? items.length : pageSize;
    const effectiveTotalPages = query.all ? (items.length ? 1 : 0) : Math.max(1, Math.ceil(total / pageSize));

    return {
      items,
      total: effectiveTotal,
      page,
      pageSize: effectivePageSize,
      totalPages: effectiveTotalPages
    };
  }

  async analyzeCst060(query: QueryCst060AnalysisDto): Promise<Cst060AnalysisResponseDto> {
    const documents = await this.prisma.nfeDocumento.findMany({
      where: {
        OR: [
          { clienteId: query.clienteId, tipoRelacao: 'recebida' },
          { vinculos: { some: { clienteId: query.clienteId, tipoRelacao: 'recebida' } } }
        ],
        dataEmissao: { gte: new Date(`${query.dataInicial}T00:00:00.000Z`), lte: new Date(`${query.dataFinal}T23:59:59.999Z`) },
        xmlCompletoPath: { not: null }
      },
      orderBy: { dataEmissao: 'desc' }
    });
    const rows = await this.mapWithConcurrency(documents, 8, async (document) => {
      try {
        const xml = (await this.storage.getObject(document.xmlCompletoPath!)).toString('utf8');
        return this.parser.extractCst060Items(xml).map((item) => this.toCst060AnalysisItem(document, item, query.aliquotaInterna));
      } catch {
        this.logger.warn('CST 060: nao foi possivel ler XML da NF-e.');
        return [];
      }
    });
    const seenItems = new Set<string>();
    const items = rows
      .flat()
      .filter((item) => {
        const key = `${item.chaveAcesso}:${item.itemNumero}`;
        if (seenItems.has(key)) {
          this.logger.warn('CST 060: item duplicado ignorado.');
          return false;
        }
        seenItems.add(key);
        return true;
      });
    const notasComCst060 = new Set(items.map((item) => item.nfeId)).size;
    const sum = (key: keyof (typeof items)[number]) =>
      this.roundMoney(items.reduce((total, item) => total + (Number(item[key]) || 0), 0));

    return {
      notasAnalisadas: new Set(documents.map((document) => document.chaveAcesso)).size,
      notasComCst060,
      itensCst060: items.length,
      totalValorProdutos: sum('valorProduto'),
      totalDescontos: sum('desconto'),
      totalBaseCalculada: sum('baseCalculada'),
      totalIcmsStXml: sum('icmsStXml'),
      totalIcmsCalculado: sum('icmsCalculado'),
      totalDiferenca: sum('diferenca'),
      items
    };
  }

  private toCst060AnalysisItem(document: any, item: ParsedCst060Item, aliquotaInterna: number) {
    const isPneu = this.isCst060Pneu(item);
    const aliquotaXml = item.pST;
    const temAliquotaXml = aliquotaXml != null && Number.isFinite(aliquotaXml);
    const aliquotaAplicada = temAliquotaXml && aliquotaXml != null ? aliquotaXml : isPneu ? 4 : aliquotaInterna;
    const baseMercadoriaLiquida = Math.max(0, item.valorProduto - item.desconto);
    const baseXml = item.vBCSTRet;
    const baseCalculada = this.roundMoney(
      baseXml == null
        ? baseMercadoriaLiquida
        : Math.min(Math.max(0, baseXml), baseMercadoriaLiquida)
    );
    // Sem ICMS ST retido no XML, nao ha credito a aproveitar no CST 060.
    const icmsCalculado = item.vICMSSTRet === 0
      ? 0
      : this.roundMoney(baseCalculada * (aliquotaAplicada / 100));
    const diferenca = this.roundMoney(item.vICMSSTRet - icmsCalculado);
    return {
      nfeId: document.id,
      chaveAcesso: document.chaveAcesso,
      numeroNfe: document.numeroNfe ?? undefined,
      serie: document.serie ?? undefined,
      dataEmissao: document.dataEmissao?.toISOString() ?? '',
      itemNumero: item.itemNumero,
      codigoProduto: item.codigoProduto,
      descricaoProduto: item.descricaoProduto,
      ncm: item.ncm,
      cest: item.cest,
      cfop: item.cfop,
      unidade: item.unidade,
      quantidade: item.quantidade,
      valorUnitario: item.valorUnitario,
      valorProduto: item.valorProduto,
      desconto: item.desconto,
      baseCalculada,
      aliquotaInterna: aliquotaAplicada,
      origemAliquota: !temAliquotaXml && isPneu ? 'regra-pneu' as const : 'informada' as const,
      icmsStXml: item.vICMSSTRet,
      icmsCalculado,
      diferenca,
      diferencaAbsoluta: this.roundMoney(Math.abs(diferenca)),
      status: Math.abs(diferenca) <= 0.01 ? 'OK' as const : 'Divergente' as const,
      vBCSTRet: item.vBCSTRet,
      pST: item.pST,
      vICMSSubstituto: item.vICMSSubstituto,
      origemMercadoria: item.origemMercadoria,
      cnpjEmitente: document.cnpjEmitente ?? undefined,
      razaoSocialEmitente: document.razaoSocialEmitente ?? undefined,
      cnpjDestinatario: document.cnpjDestinatario ?? undefined,
      razaoSocialDestinatario: document.razaoSocialDestinatario ?? undefined
    };
  }

  private isCst060Pneu(item: ParsedCst060Item): boolean {
    const description = String(item.descricaoProduto || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase();
    return /\bPNEU(?:S|MATICO|MATICOS)?\b/.test(description);
  }

  private async mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let nextIndex = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex++;
        results[index] = await worker(items[index]);
      }
    }));
    return results;
  }

  private roundMoney(value: number): number {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  async getDashboardStats(query: DashboardNfeStatsQueryDto) {
    const where: Prisma.NfeDocumentoWhereInput = {
      NOT: this.getCteSchemaDocFilters()
    };
    if (query.clienteId) {
      where.OR = [
        { clienteId: query.clienteId },
        { vinculos: { some: { clienteId: query.clienteId } } }
      ];
    }

    const xmlCompletoWhere: Prisma.NfeDocumentoWhereInput = {
      ...where,
      xmlCompletoDisponivel: true
    };

    const [totalNfe, xmlsCompletos, totalByClientRows, completosByClientRows] = await Promise.all([
      this.prisma.nfeDocumento.count({ where }),
      this.prisma.nfeDocumento.count({ where: xmlCompletoWhere }),
      this.prisma.nfeDocumento.groupBy({
        by: ['clienteId'],
        where,
        _count: { _all: true }
      }),
      this.prisma.nfeDocumento.groupBy({
        by: ['clienteId'],
        where: xmlCompletoWhere,
        _count: { _all: true }
      })
    ]);

    if (query.clienteId) {
      return {
        totalNfe,
        xmlsCompletos,
        byClient: [{ clienteId: query.clienteId, totalNfe, xmlsCompletos }]
      };
    }

    const byClient = new Map<string, { clienteId: string; totalNfe: number; xmlsCompletos: number }>();

    totalByClientRows.forEach((row) => {
      byClient.set(row.clienteId, {
        clienteId: row.clienteId,
        totalNfe: row._count._all,
        xmlsCompletos: 0
      });
    });

    completosByClientRows.forEach((row) => {
      const current = byClient.get(row.clienteId) ?? {
        clienteId: row.clienteId,
        totalNfe: 0,
        xmlsCompletos: 0
      };
      current.xmlsCompletos = row._count._all;
      byClient.set(row.clienteId, current);
    });

    return {
      totalNfe,
      xmlsCompletos,
      byClient: Array.from(byClient.values()).sort(
        (left, right) =>
          right.totalNfe - left.totalNfe ||
          right.xmlsCompletos - left.xmlsCompletos ||
          left.clienteId.localeCompare(right.clienteId)
      )
    };
  }

  async findOne(id: string, clienteId: string) {
    const found = await this.findUniqueDocumentoWithEventos({ where: { id } }, clienteId);
    if (!found) {
      throw new NotFoundException('NF-e nao encontrada');
    }
    if (found.modelo === '57' || this.isCteSchemaDoc(found.schemaDoc)) {
      throw new NotFoundException('NF-e nao encontrada');
    }
    return this.toTenantDocument(found, clienteId);
  }

  async sincronizarEventos(dto: SincronizarNfeEventosDto) {
    return this.sincronizarEventosDocumentos({
      clienteId: dto.clienteId,
      documentoIds: dto.documentoIds,
      somenteSemEventos: dto.somenteSemEventos,
      limit: dto.limit,
      filtro: 'nfe'
    });
  }

  async getXml(id: string, clienteId: string) {
    const doc = await this.findOne(id, clienteId);
    const key = doc.xmlCompletoPath ?? doc.xmlResumoPath;
    if (!key) {
      throw new NotFoundException('XML nao disponivel para esta NF-e');
    }

    const xmlBuffer = await this.storage.getObject(key);
    const xml = xmlBuffer.toString('utf8');

    return {
      id: doc.id,
      chaveAcesso: doc.chaveAcesso,
      fileName: `NFE-${doc.chaveAcesso}.xml`,
      contentType: 'application/xml',
      contentBase64: xmlBuffer.toString('base64'),
      xml
    };
  }

  async getDanfe(id: string, clienteId: string) {
    const doc = await this.findOne(id, clienteId);
    if (!doc.xmlCompletoPath) {
      throw new BadRequestException('DANFE indisponivel porque a NF-e nao possui XML completo armazenado.');
    }

    const xmlBuffer = await this.storage.getObject(doc.xmlCompletoPath);
    const xml = xmlBuffer.toString('utf8');

    try {
      const pdfBuffer = await this.danfePdfGenerator.generateNfePdf({
        xml,
        chaveAcesso: doc.chaveAcesso
      });

      return {
        id: doc.id,
        chaveAcesso: doc.chaveAcesso,
        fileName: `DANFE-${doc.chaveAcesso}.pdf`,
        contentType: 'application/pdf',
        contentBase64: pdfBuffer.toString('base64')
      };
    } catch (error) {
      throw new BadRequestException(`Falha ao gerar DANFE da NF-e: ${this.toErrorMessage(error)}`);
    }
  }

  async downloadLote(dto: DownloadLoteDto) {
    const uniqueIds = [...new Set(dto.ids)];
    const tipoArquivo = dto.tipoArquivo ?? 'ambos';
    const docs = await this.findManyDocumentosWithEventos({
      where: {
        id: {
          in: uniqueIds
        },
        ...(dto.clienteId ? {
          OR: [
            { clienteId: dto.clienteId },
            { vinculos: { some: { clienteId: dto.clienteId } } }
          ]
        } : {})
      }
    }, dto.clienteId);

    if (docs.length === 0) {
      throw new NotFoundException('Nenhuma NF-e encontrada para os IDs informados');
    }

    const docsById = new Map(docs.map((doc) => [doc.id, doc] as const));
    const orderedDocs = uniqueIds.map((id) => docsById.get(id)).filter((doc): doc is (typeof docs)[number] => Boolean(doc));
    const idsNaoEncontrados = uniqueIds.filter((id) => !docsById.has(id));
    const erros: Array<{ id: string; erro: string }> = [];
    const zip = new JSZip();
    let totalArquivosIncluidos = 0;

    for (const doc of orderedDocs) {
      let xmlBuffer: Buffer | null = null;

      if (tipoArquivo === 'ambos' || tipoArquivo === 'xml') {
        const xmlPath = doc.xmlCompletoPath ?? doc.xmlResumoPath;
        if (!xmlPath) {
          erros.push({ id: doc.id, erro: 'XML nao disponivel para esta NF-e' });
        } else {
          try {
            xmlBuffer = await this.storage.getObject(xmlPath);
            const prefix = doc.modelo === '65' ? 'NFCE' : 'NFE';
            zip.file(`xml/${prefix}-${this.toSafeFileName(doc.chaveAcesso)}.xml`, xmlBuffer);
            totalArquivosIncluidos += 1;
          } catch (error) {
            erros.push({ id: doc.id, erro: `Falha ao ler XML: ${this.toErrorMessage(error)}` });
          }
        }

        if (doc.modelo === '65') {
          for (const evento of doc.eventos) {
            if (!evento.xmlPath) {
              continue;
            }

            try {
              const eventoXmlBuffer = await this.storage.getObject(evento.xmlPath);
              const originalFileName = (evento.xmlPath.split('/').filter(Boolean).pop() ?? 'evento').replace(/\.xml$/i, '');
              const eventFileName = `NFCE-EVENTO-${this.toSafeFileName(doc.chaveAcesso)}-${this.toSafeFileName(evento.id)}-${this.toSafeFileName(originalFileName)}.xml`;
              zip.file(`xml/${eventFileName}`, eventoXmlBuffer);
              totalArquivosIncluidos += 1;
            } catch (error) {
              erros.push({
                id: doc.id,
                erro: `Falha ao ler XML do evento ${evento.tipoEvento || evento.id}: ${this.toErrorMessage(error)}`
              });
            }
          }
        }
      }

      if (tipoArquivo === 'ambos' || tipoArquivo === 'danfe') {
        if (!doc.xmlCompletoPath) {
          erros.push({ id: doc.id, erro: 'DANFE indisponivel porque a NF-e nao possui XML completo armazenado.' });
        } else {
          try {
            const danfeXmlBuffer = xmlBuffer ?? (await this.storage.getObject(doc.xmlCompletoPath));
            const xml = danfeXmlBuffer.toString('utf8');
            const pdfBuffer = await this.danfePdfGenerator.generateNfePdf({
              xml,
              chaveAcesso: doc.chaveAcesso
            });
            zip.file(`danfe/DANFE-${this.toSafeFileName(doc.chaveAcesso)}.pdf`, pdfBuffer);
            totalArquivosIncluidos += 1;
          } catch (error) {
            erros.push({ id: doc.id, erro: `Falha ao gerar DANFE: ${this.toErrorMessage(error)}` });
          }
        }
      }
    }

    if (totalArquivosIncluidos === 0) {
      throw new NotFoundException('Nenhum arquivo disponivel para os filtros informados');
    }

    zip.file(
      'manifest.json',
      JSON.stringify(
        {
          geradoEm: new Date().toISOString(),
          tipoArquivo,
          totalSolicitados: uniqueIds.length,
          totalDocumentosEncontrados: docs.length,
          totalArquivosIncluidos,
          idsNaoEncontrados,
          erros
        },
        null,
        2
      )
    );

    const zipBuffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    });

    const fileName = `nfe-lote-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`;

    return {
      fileName,
      contentType: 'application/zip',
      contentBase64: zipBuffer.toString('base64'),
      totalSolicitados: uniqueIds.length,
      totalDocumentosEncontrados: docs.length,
      totalArquivosIncluidos,
      idsNaoEncontrados,
      erros
    };
  }

  async sincronizarEventosDocumentos(params: {
    clienteId: string;
    documentoIds?: string[];
    somenteSemEventos?: boolean;
    limit?: number;
    filtro: 'nfe' | 'cte';
  }) {
    const clienteId = await this.resolveClienteIdForEventoSync(params.clienteId, params.documentoIds);
    await this.ensureClient(clienteId);

    const limit = params.limit ?? 50;
    const where = this.buildEventoSyncWhere({
      ...params,
      clienteId
    });
    const orderBy: Prisma.NfeDocumentoOrderByWithRelationInput[] = [{ dataEmissao: 'desc' }, { createdAt: 'desc' }];
    let documents: Array<
      Prisma.NfeDocumentoGetPayload<{ include: { eventos: true } }> | (Prisma.NfeDocumentoGetPayload<Record<string, never>> & { eventos: [] })
    > = [];
    try {
      documents = await this.findManyDocumentosForEventoSync({
        where,
        include: this.nfeDocumentoInclude(),
        orderBy,
        take: limit
      });
    } catch (error) {
      this.logger.warn(`Falha ao preparar sincronizacao manual de eventos de ${params.filtro.toUpperCase()}; retornando detalhe estruturado.`);
      return this.buildFatalEventoSyncResponse({
        documentoIds: params.documentoIds,
        where,
        orderBy,
        take: limit,
        error
      });
    }

    const detalhes: Array<{
      documentoId: string;
      chaveAcesso: string;
      numeroDocumento?: string | null;
      status: 'sincronizado' | 'sem_eventos' | 'falha_api' | 'falha_certificado';
      eventosEncontrados: number;
      eventosImportados: number;
      mensagem?: string;
    }> = [];
    let documentosComEventos = 0;
    let eventosEncontrados = 0;
    let eventosImportados = 0;
    let falhas = 0;

    for (const document of documents) {
      const numeroDocumento = document.numeroNfe ?? null;

      try {
        const establishment = await this.getEstablishmentOrThrow(document.estabelecimentoId, document.clienteId);
        const cnpjConsulta = establishment.cnpj;
        const certificate = await this.findActiveCertificateOrThrow(document.clienteId, document.estabelecimentoId, cnpjConsulta);
        const cUfAutor = this.resolveCUfAutorFromEstablishment(establishment);
        const result = await this.consultarPorChaveComLimiteOficial({
          cnpjConsulta,
          cUfAutor,
          chaveAcesso: document.chaveAcesso,
          ambiente: document.ambiente,
          certificateId: certificate.id
        });

        if (result.statusCode !== 200) {
          falhas += 1;
          detalhes.push({
            documentoId: document.id,
            chaveAcesso: document.chaveAcesso,
            numeroDocumento,
            status: 'falha_api',
            eventosEncontrados: 0,
            eventosImportados: 0,
            mensagem: result.xMotivo ?? `Consulta de eventos retornou HTTP ${result.statusCode}.`
          });
          continue;
        }

        const eventDocuments = this.extractEventDocuments(result.documents, params.filtro);
        const importedBefore = eventosImportados;

        for (const eventDocument of eventDocuments) {
          await this.persistDocument({
            clienteId: document.clienteId,
            estabelecimentoId: document.estabelecimentoId,
            ambiente: document.ambiente,
            cnpjConsulta,
            document: eventDocument,
            origem: document.origem ?? NfeDocumentoOrigem.distribuicao_nsu
          });
          eventosImportados += 1;
        }

        if (eventDocuments.length > 0) {
          documentosComEventos += 1;
        }
        eventosEncontrados += eventDocuments.length;
        detalhes.push({
          documentoId: document.id,
          chaveAcesso: document.chaveAcesso,
          numeroDocumento,
          status: eventDocuments.length > 0 ? 'sincronizado' : 'sem_eventos',
          eventosEncontrados: eventDocuments.length,
          eventosImportados: eventosImportados - importedBefore,
          mensagem: eventDocuments.length > 0 ? undefined : result.xMotivo ?? 'Nenhum evento encontrado na distribuicao'
        });
      } catch (error) {
        falhas += 1;
        const message = this.toErrorMessage(error);
        detalhes.push({
          documentoId: document.id,
          chaveAcesso: document.chaveAcesso,
          numeroDocumento,
          status: message.toLowerCase().includes('certificado') ? 'falha_certificado' : 'falha_api',
          eventosEncontrados: 0,
          eventosImportados: 0,
          mensagem: message
        });
      }
    }

    return {
      documentosProcessados: documents.length,
      documentosComEventos,
      eventosEncontrados,
      eventosImportados,
      falhas,
      detalhes
    };
  }

  private async buildFatalEventoSyncResponse(params: {
    documentoIds?: string[];
    where: Prisma.NfeDocumentoWhereInput;
    orderBy: Prisma.NfeDocumentoOrderByWithRelationInput[];
    take: number;
    error: unknown;
  }) {
    const message = this.toErrorMessage(params.error);
    const fallbackDocuments = await this.findFallbackDocumentsForEventoSync({
      where: params.where,
      orderBy: params.orderBy,
      take: params.take
    }).catch(() => []);
    const requestedIds = [...new Set((params.documentoIds ?? []).filter(Boolean))];
    const detailsSource =
      fallbackDocuments.length > 0
        ? fallbackDocuments
        : requestedIds.map((id) => ({
            id,
            chaveAcesso: '',
            numeroNfe: null
          }));
    const falhas = detailsSource.length || 1;

    return {
      documentosProcessados: detailsSource.length,
      documentosComEventos: 0,
      eventosEncontrados: 0,
      eventosImportados: 0,
      falhas,
      detalhes: detailsSource.map((document) => ({
        documentoId: document.id,
        chaveAcesso: document.chaveAcesso || '',
        numeroDocumento: document.numeroNfe ?? null,
        status: 'falha_api' as const,
        eventosEncontrados: 0,
        eventosImportados: 0,
        mensagem: message
      }))
    };
  }

  async importXml(dto: ImportNfeXmlDto) {
    await this.ensureClient(dto.clienteId);
    await this.ensureEstablishment(dto.estabelecimentoId, dto.clienteId);

    const xml = Buffer.from(dto.xmlBase64, 'base64').toString('utf8');
    const persisted = await this.persistDocument({
      clienteId: dto.clienteId,
      estabelecimentoId: dto.estabelecimentoId,
      ambiente: dto.ambiente,
      cnpjConsulta: dto.cnpjConsulta,
      document: {
        schema: 'importacao_xml',
        xml
      },
      origem: NfeDocumentoOrigem.importacao_xml,
      tipoRelacaoForcada: dto.tipoRelacao
    });

    return persisted;
  }

  async persistNfceScDocument(params: {
    clienteId: string;
    estabelecimentoId: string;
    ambiente: NfeAmbiente;
    cnpjConsulta: string;
    xml: string;
  }) {
    await this.ensureClient(params.clienteId);
    await this.ensureEstablishment(params.estabelecimentoId, params.clienteId);
    const classified = this.parser.classify(params.xml);
    if (classified.contentType !== 'evento') {
      const parsed = this.parser.parse(params.xml);
      if (parsed.modelo !== '65') {
        throw new BadRequestException('O servico SEF/SC retornou um XML que nao e NFC-e modelo 65');
      }
    }
    return this.persistDocument({
      clienteId: params.clienteId,
      estabelecimentoId: params.estabelecimentoId,
      ambiente: params.ambiente,
      cnpjConsulta: params.cnpjConsulta,
      document: { schema: classified.contentType === 'evento' ? 'procEventoNFe_v1.00' : 'procNFe_v4.00', xml: params.xml },
      origem: NfeDocumentoOrigem.sef_sc_nfce
    });
  }

  async persistSefScNfeDocument(params: {
    clienteId: string;
    estabelecimentoId: string;
    ambiente: NfeAmbiente;
    cpfConsulta: string;
    xml: string;
    schema: string;
  }) {
    await this.ensureClient(params.clienteId);
    await this.ensureEstablishment(params.estabelecimentoId, params.clienteId);
    const classified = this.parser.classify(params.xml);
    if (classified.documentType !== 'nfe') {
      throw new BadRequestException('O servico SEF/SC retornou um documento que nao e NF-e');
    }

    if (classified.contentType === 'evento') {
      const parsedEvent = this.parser.parseEvento(params.xml);
      if (this.resolveDocumentoAmbiente(parsedEvent.tpAmb) !== params.ambiente) {
        throw new BadRequestException('O ambiente do evento SEF/SC diverge do controle configurado');
      }
    } else {
      const parsed = this.parser.parse(params.xml);
      if (parsed.modelo !== '55') {
        throw new BadRequestException('O servico SEF/SC retornou um XML que nao e NF-e modelo 55');
      }
      if (this.resolveDocumentoAmbiente(parsed.tpAmb) !== params.ambiente) {
        throw new BadRequestException('O ambiente da NF-e SEF/SC diverge do controle configurado');
      }
      const cpfConsulta = this.normalizeCnpj(params.cpfConsulta);
      const ieDoAtor =
        this.normalizeCnpj(parsed.cnpjEmitente) === cpfConsulta
          ? parsed.ieEmitente
          : this.normalizeCnpj(parsed.cnpjDestinatario) === cpfConsulta
            ? parsed.ieDestinatario
            : undefined;
      if (cpfConsulta && ieDoAtor) {
        const matchedEstablishment = await this.prisma.clienteEstabelecimento.findFirst({
          where: {
            clienteId: params.clienteId,
            cnpj: cpfConsulta,
            inscricaoEstadual: ieDoAtor,
            ativo: true
          },
          select: { id: true }
        });
        if (matchedEstablishment) params = { ...params, estabelecimentoId: matchedEstablishment.id };
      }
    }

    return this.persistDocument({
      clienteId: params.clienteId,
      estabelecimentoId: params.estabelecimentoId,
      ambiente: params.ambiente,
      cnpjConsulta: params.cpfConsulta,
      document: { schema: params.schema, xml: params.xml },
      origem: NfeDocumentoOrigem.sef_sc_nfe
    });
  }

  async importFromDominio(dto: ImportNfeFromDominioDto) {
    await this.ensureClient(dto.clienteId);
    return this.importFromDominioInternal({
      clienteId: dto.clienteId,
      estabelecimentoId: dto.estabelecimentoId,
      ambiente: dto.ambiente ?? NfeAmbiente.producao,
      limit: dto.limit,
      dataEmissaoInicio: dto.dataEmissaoInicio,
      dataEmissaoFim: dto.dataEmissaoFim,
      numeroDocumento: dto.numeroDocumento,
      fornecedor: dto.fornecedor,
      chavesAcesso: dto.chavesAcesso,
      catalogoIds: dto.catalogoIds
    });
  }

  async previewDominioDocuments(dto: PreviewDominioDocumentsDto) {
    const batchSize = Math.min(Math.max(1, dto.limit ?? 500), 500);
    const maxDocuments = Math.min(Math.max(1, dto.limit ?? 5000), 5000);
    const collected: Array<{
      catalogoId: number;
      chaveAcesso: string;
      numeroNfe: string;
      serie: string;
      modelo: string;
      dataEmissao: string | Date | null;
      valor: number;
      emitenteNome: string;
      emitenteCnpj: string;
      destinatarioNome: string;
      destinatarioCnpj: string;
    }> = [];
    let cursor: number | undefined;

    while (collected.length < maxDocuments) {
      const documents = await this.loadDominioDocumentsForClient({
        clienteId: dto.clienteId,
        estabelecimentoId: dto.estabelecimentoId,
        limit: Math.min(batchSize, maxDocuments - collected.length),
        dataEmissaoInicio: dto.dataEmissaoInicio,
        dataEmissaoFim: dto.dataEmissaoFim,
        numeroDocumento: dto.numeroDocumento,
        fornecedor: dto.fornecedor,
        catalogoIdMinExclusive: cursor,
        sortDirection: 'asc'
      });

      if (!documents.length) {
        break;
      }

      for (const document of documents) {
        cursor = Math.max(cursor ?? 0, document.catalogoId);

        const xml = this.decodeXml(document.xmlBase64);
        if (this.isIgnorableDominioXml(xml)) {
          continue;
        }

        const classifiedXml = this.parser.classify(xml);
        if (classifiedXml.documentType !== 'nfe' || classifiedXml.contentType === 'evento') {
          continue;
        }

        const parsed = this.parser.parse(xml);
        collected.push({
          catalogoId: document.catalogoId,
          chaveAcesso: this.normalizeChaveAcesso(document.chaveAcesso) ?? parsed.chaveAcesso,
          numeroNfe: parsed.numeroNfe ?? '',
          serie: parsed.serie ?? '',
          modelo: parsed.modelo ?? '55',
          dataEmissao: parsed.dataEmissao ?? document.dataEmissao ?? null,
          valor: Number(this.toDecimal(parsed.valorTotal)),
          emitenteNome: parsed.razaoSocialEmitente ?? '-',
          emitenteCnpj: parsed.cnpjEmitente ?? '',
          destinatarioNome: parsed.razaoSocialDestinatario ?? '-',
          destinatarioCnpj: parsed.cnpjDestinatario ?? ''
        });

        if (collected.length >= maxDocuments) {
          break;
        }
      }

      if (documents.length < batchSize) {
        break;
      }
    }

    return {
      items: collected,
      total: collected.length,
      page: 1,
      pageSize: collected.length,
      totalPages: collected.length ? 1 : 0
    };
  }

  async getDominioXml(dto: GetDominioNfeXmlDto) {
    await this.ensureClient(dto.clienteId);

    const records = await this.loadDominioDocumentsForClient({
      clienteId: dto.clienteId,
      estabelecimentoId: dto.estabelecimentoId,
      catalogoIds: [dto.catalogoId],
      limit: 10
    });
    const record = records.find((item) => item.catalogoId === dto.catalogoId);
    if (!record) {
      throw new NotFoundException('XML nao encontrado no banco Dominio para o catalogo informado');
    }

    const xml = this.decodeXml(record.xmlBase64);
    const inspected = this.parser.inspect(xml);

    return {
      catalogoId: record.catalogoId,
      chaveAcesso: this.normalizeChaveAcesso(record.chaveAcesso) ?? inspected.chaveAcesso,
      numeroNfe: inspected.numeroNfe,
      serie: inspected.serie,
      modelo: inspected.modelo,
      fileName: `DOMINIO-NFE-${record.catalogoId}.xml`,
      contentType: 'application/xml',
      contentBase64: Buffer.from(xml, 'utf8').toString('base64'),
      xml
    };
  }

  async iniciarSync(dto: StartNfeSyncDto): Promise<{ controlesCriadosOuAtualizados: number }> {
    await this.ensureClientEligibleForNfeSync(dto.clienteId);
    const ambiente = dto.ambiente ?? NfeAmbiente.producao;
    const establishments = await this.resolveTargetEstablishments(dto.clienteId, dto.estabelecimentoId);
    const dominioEstablishments = this.usesDominioSyncSource()
      ? establishments.filter((item) => this.isCnpj(dto.cnpjConsulta ?? item.cnpj))
      : [];
    const distribuicaoEstablishments = this.usesDominioSyncSource()
      ? establishments.filter((item) => this.isCpf(dto.cnpjConsulta ?? item.cnpj))
      : establishments;
    const nsuInicial = dto.nsuInicial ? BigInt(dto.nsuInicial) : 1n;
    let count = 0;

    for (const establishment of dominioEstablishments) {
      const result = await this.prepareDominioControls({
        clienteId: dto.clienteId,
        estabelecimentoId: establishment.id,
        ambiente
      });
      count += result.controlesCriadosOuReativados;
    }

    for (const establishment of distribuicaoEstablishments) {
      const cnpjConsulta = this.normalizeCnpj(dto.cnpjConsulta) ?? establishment.cnpj;
      await this.findActiveCertificateOrThrow(dto.clienteId, establishment.id, cnpjConsulta);

      await this.prisma.nfeSyncControle.upsert({
        where: {
          clienteId_cnpjConsulta_ambiente: {
            clienteId: dto.clienteId,
            cnpjConsulta,
            ambiente
          }
        },
        update: {
          status: NfeSyncStatus.ativo,
          ultimaMensagem: 'Busca de NF-e habilitada'
        },
        create: {
          clienteId: dto.clienteId,
          estabelecimentoId: establishment.id,
          cnpjConsulta,
          ambiente,
          ultimoNsuConsultado: nsuInicial > 0n ? nsuInicial - 1n : 0n,
          status: NfeSyncStatus.ativo,
          ultimaMensagem: 'Busca de NF-e habilitada'
        }
      });
      count += 1;
    }

    return { controlesCriadosOuAtualizados: count };
  }

  async pausarSync(dto: PauseNfeSyncDto): Promise<{ total: number }> {
    await this.ensureClient(dto.clienteId);
    const result = await this.prisma.nfeSyncControle.updateMany({
      where: {
        clienteId: dto.clienteId,
        ...(dto.ambiente ? { ambiente: dto.ambiente } : {})
      },
      data: {
        status: NfeSyncStatus.pausado,
        ultimaMensagem: 'Busca de NF-e pausada manualmente'
      }
    });

    return { total: result.count };
  }

  async statusSync(clienteId: string) {
    await this.ensureClient(clienteId);
    return this.prisma.nfeSyncControle.findMany({
      where: { clienteId },
      orderBy: { updatedAt: 'desc' }
    });
  }

  async runNow(dto: RunNfeSyncDto): Promise<NfeSyncRunResult> {
    await this.ensureClientEligibleForNfeSync(dto.clienteId);
    return this.runNowByConfiguredSources({
      clienteId: dto.clienteId,
      ambiente: dto.ambiente,
      estabelecimentoId: dto.estabelecimentoId,
      limitControles: dto.limitControles
    });
  }

  async runNowGlobal(): Promise<NfeSyncRunResult> {
    return this.runNowByConfiguredSources({ limitControles: 50 });
  }

  async getSefazDiagnosticModeStatus() {
    const mode = this.getActiveSefazDiagnosticMode();
    return {
      active: Boolean(mode),
      expiresAt: mode?.expiresAt ?? null,
      controlId: mode?.controlId ?? null,
      estabelecimentoId: mode?.estabelecimentoId ?? null,
      ambiente: mode?.ambiente ?? null,
      actorType: mode?.actorType ?? null,
      clientMode: process.env.NFE_DISTRIBUICAO_CLIENT_MODE === 'real' ? 'real' : 'mock',
      automaticPaused: Boolean(mode)
    };
  }

  async startSefazDiagnosticMode(dto: StartSefazDiagnosticDto) {
    if (process.env.NFE_DISTRIBUICAO_CLIENT_MODE !== 'real') {
      throw new BadRequestException('Modo de diagnostico exige NFE_DISTRIBUICAO_CLIENT_MODE=real. Nenhuma consulta foi enviada.');
    }

    const control = await this.prisma.nfeSyncControle.findFirst({
      where: {
        id: dto.controleId,
        status: { in: [NfeSyncStatus.ativo, NfeSyncStatus.erro_api] }
      }
    });
    if (!control) {
      throw new NotFoundException('Controle de sincronizacao ativo nao encontrado.');
    }

    await this.ensureClientEligibleForNfeSync(control.clienteId);
    const establishment = await this.getEstablishmentOrThrow(control.estabelecimentoId, control.clienteId);
    if (this.normalizeCnpj(establishment.cnpj) !== this.normalizeCnpj(control.cnpjConsulta)) {
      throw new BadRequestException('O identificador do controle nao corresponde ao estabelecimento selecionado.');
    }
    if (dto.ambiente && dto.ambiente !== control.ambiente) {
      throw new BadRequestException('O ambiente informado difere do ambiente salvo no controle.');
    }

    await this.findActiveCertificateOrThrow(
      control.clienteId,
      control.estabelecimentoId,
      control.cnpjConsulta,
      dto.certificadoId
    );

    const currentMode = this.getActiveSefazDiagnosticMode();
    if (currentMode && currentMode.controlId !== control.id) {
      throw new BadRequestException('Ja existe um modo de diagnostico ativo para outro controle. Encerre-o primeiro.');
    }

    const actorKey = this.getSefazActorKey(control.cnpjConsulta, control.ambiente);
    if (!this.acquireSefazActorQuery(actorKey)) {
      throw new BadRequestException('Ja existe uma consulta para este CPF/CNPJ e ambiente em andamento.');
    }

    try {
      const mode: SefazDiagnosticModeState = {
        controlId: control.id,
        clienteId: control.clienteId,
        estabelecimentoId: control.estabelecimentoId,
        certificadoId: dto.certificadoId,
        actorHash: this.getPointQueryActorHash(control.cnpjConsulta, control.ambiente),
        ambiente: control.ambiente,
        actorType: this.getDocumentTypeLabel(control.cnpjConsulta),
        expiresAt: new Date(Date.now() + NfeService.SEFAZ_DIAGNOSTIC_MODE_TTL_MS).toISOString()
      };
      await this.storage.putObject(NfeService.SEFAZ_DIAGNOSTIC_MODE_STORAGE_KEY, JSON.stringify(mode));
      this.sefazDiagnosticMode = mode;
      return this.getSefazDiagnosticModeStatus();
    } finally {
      this.releaseSefazActorQuery(actorKey);
    }
  }

  async stopSefazDiagnosticMode() {
    await this.storage.deleteObject(NfeService.SEFAZ_DIAGNOSTIC_MODE_STORAGE_KEY);
    this.sefazDiagnosticMode = null;
    return this.getSefazDiagnosticModeStatus();
  }

  async executeSefazDiagnosticQuery(dto: ExecuteSefazDiagnosticDto) {
    if (process.env.NFE_DISTRIBUICAO_CLIENT_MODE !== 'real') {
      throw new BadRequestException('Modo de diagnostico exige o cliente real da SEFAZ. Nenhuma consulta foi enviada.');
    }

    const mode = this.getActiveSefazDiagnosticMode();
    if (!mode) {
      throw new BadRequestException('Ative o modo de diagnostico para um controle antes de consultar.');
    }
    if (dto.method === 'consChNFe' && !dto.chaveAcesso) {
      throw new BadRequestException('Informe a chave de acesso para a consulta consChNFe.');
    }
    if (dto.method === 'distNSU' && dto.chaveAcesso) {
      throw new BadRequestException('A consulta distNSU nao aceita chave de acesso.');
    }

    const control = await this.prisma.nfeSyncControle.findFirst({
      where: {
        id: mode.controlId,
        clienteId: mode.clienteId,
        estabelecimentoId: mode.estabelecimentoId
      }
    });
    if (!control) {
      await this.stopSefazDiagnosticMode();
      throw new NotFoundException('O controle do modo de diagnostico nao existe mais.');
    }
    if (control.ambiente !== mode.ambiente || this.getDocumentTypeLabel(control.cnpjConsulta) !== mode.actorType) {
      throw new BadRequestException('O controle foi alterado desde a ativacao do modo de diagnostico.');
    }

    const method: SefazDfeQueryMethod = dto.method;
    const cooldownUntil = this.getSefazDfeCooldownUntil(control, method, method === 'distNSU');
    if (cooldownUntil) {
      throw new BadRequestException(this.describeSefazDfeCooldown(cooldownUntil));
    }
    const officialRestrictionUntil = await this.getOfficialPointQueryRestrictionUntil(control.cnpjConsulta, control.ambiente);
    if (officialRestrictionUntil) {
      throw new BadRequestException(`Restricao oficial SEFAZ vigente ate ${officialRestrictionUntil.toISOString()}.`);
    }

    const actorKey = this.getSefazActorKey(control.cnpjConsulta, control.ambiente);
    if (!this.acquireSefazActorQuery(actorKey)) {
      throw new BadRequestException('Ja existe uma consulta para este CPF/CNPJ e ambiente em andamento.');
    }

    const diagnostic = this.createSefazDfeFailureDiagnostic(control);
    diagnostic.method = method;
    diagnostic.clientMode = 'real';
    let result: NfeDistribuicaoResult | null = null;
    let persistenceFailure = false;
    try {
      const establishment = await this.getEstablishmentOrThrow(control.estabelecimentoId, control.clienteId);
      const certificate = await this.findActiveCertificateOrThrow(
        control.clienteId,
        control.estabelecimentoId,
        control.cnpjConsulta,
        mode.certificadoId
      );
      const cUfAutor = this.resolveCUfAutorFromEstablishment(establishment);
      result = method === 'distNSU'
        ? await this.distribuicaoClient.distribuirPorNsu({
            cnpjConsulta: control.cnpjConsulta,
            cUfAutor,
            ultNsu: control.ultimoNsuConsultado,
            ambiente: control.ambiente,
            certificateId: certificate.id
          })
        : await this.consultarPorChaveComLimiteOficial({
            cnpjConsulta: control.cnpjConsulta,
            cUfAutor,
            chaveAcesso: dto.chaveAcesso!,
            ambiente: control.ambiente,
            certificateId: certificate.id
          });

      Object.assign(diagnostic, this.createSefazDfeRunDiagnostic(control, result), { method, clientMode: 'real' });
      diagnostic.documentsAttempted = 0;
      diagnostic.documentsProcessed = 0;
      diagnostic.documentsNew = 0;
      diagnostic.documentsUpdated = 0;
      diagnostic.documentsDuplicates = 0;
      diagnostic.documentsFailed = 0;
      diagnostic.documentsNotAttempted = result.documents.length;

      const persistir = method === 'distNSU' || dto.persistir === true;
      for (const document of result.documents) {
        if (!persistir) {
          continue;
        }
        diagnostic.documentsAttempted += 1;
        diagnostic.documentsNotAttempted = Math.max(0, result.documents.length - diagnostic.documentsAttempted);
        try {
          const persisted = await this.persistDocument({
            clienteId: control.clienteId,
            estabelecimentoId: control.estabelecimentoId,
            ambiente: control.ambiente,
            cnpjConsulta: control.cnpjConsulta,
            document,
            origem: NfeDocumentoOrigem.distribuicao_nsu
          });
          diagnostic.documentsProcessed += 1;
          this.incrementPersistenceDiagnostic(diagnostic, persisted.persistenceAction);
        } catch {
          persistenceFailure = true;
          diagnostic.documentsFailed += 1;
          diagnostic.failureStage = 'document_parse_or_persist';
        }
      }

      const cStat = String(result.cStat || '').trim();
      const xMotivo = this.sanitizeSefazDiagnosticText(result.xMotivo);
      if (result.statusCode === 200 && cStat === '137') {
        if (method === 'distNSU') {
          await this.registerSefazDfeCooldown(control, '137', xMotivo ?? undefined);
        }
        diagnostic.processingResult = 'sem_documentos';
      } else if (cStat === '656') {
        await this.registerSefazDfeCooldown(control, '656', xMotivo ?? undefined);
        diagnostic.processingResult = 'aguardando_sefaz';
        diagnostic.failureStage = 'sefaz_response';
      } else if (result.statusCode !== 200 || cStat !== '138') {
        const message = `Consulta SEFAZ retornou cStat ${cStat || 'desconhecido'}: ${xMotivo || 'Sem xMotivo.'}`;
        await this.prisma.nfeSyncControle.update({
          where: { id: control.id },
          data: { status: NfeSyncStatus.erro_api, ultimaExecucao: new Date(), ultimaMensagem: message }
        });
        diagnostic.failureStage = 'sefaz_response';
        diagnostic.processingResult = 'falha';
      } else if (method === 'distNSU') {
        const hasExtractionLoss = diagnostic.docZipDiscarded > 0 ||
          diagnostic.documentsReceived !== diagnostic.documentsDecoded;
        const allDecodedProcessed = diagnostic.documentsDecoded > 0 &&
          diagnostic.documentsProcessed === diagnostic.documentsDecoded &&
          diagnostic.documentsFailed === 0;
        if (hasExtractionLoss) {
          diagnostic.failureStage = 'docZip_decode';
          await this.prisma.nfeSyncControle.update({
            where: { id: control.id },
            data: {
              status: NfeSyncStatus.erro_api,
              ultimaExecucao: new Date(),
              ultimaMensagem: `Diagnostico distNSU interrompeu o cursor: ${diagnostic.docZipDiscarded} docZip descartado(s) na extracao.`
            }
          });
        } else if (persistenceFailure) {
          await this.prisma.nfeSyncControle.update({
            where: { id: control.id },
            data: {
              status: NfeSyncStatus.erro_api,
              ultimaExecucao: new Date(),
              ultimaMensagem: 'Diagnostico distNSU: falha ao processar documento; cursor preservado.'
            }
          });
        } else if (result.ultNsu <= control.ultimoNsuConsultado) {
          const message = `Consulta SEFAZ sem avancar o NSU ${control.ultimoNsuConsultado.toString()}: ultNSU retornado ${result.ultNsu.toString()}.`;
          await this.registerSefazDfeCooldown(control, 'sem_avanco', message);
        } else if (allDecodedProcessed) {
          await this.prisma.nfeSyncControle.update({
            where: { id: control.id },
            data: {
              status: NfeSyncStatus.ativo,
              ultimoNsuConsultado: result.ultNsu,
              ultimoNsuDistribuido: result.documents.reduce(
                (highest, document) => document.nsu && document.nsu > highest ? document.nsu : highest,
                control.ultimoNsuDistribuido
              ),
              maxNsu: result.maxNsu,
              ultimaExecucao: new Date(),
              ultimaMensagem: xMotivo || 'Diagnostico distNSU processado.',
              totalDocumentosBaixados: { increment: diagnostic.documentsProcessed }
            }
          });
        } else {
          diagnostic.failureStage = 'docZip_decode';
          await this.prisma.nfeSyncControle.update({
            where: { id: control.id },
            data: {
              status: NfeSyncStatus.erro_api,
              ultimaExecucao: new Date(),
              ultimaMensagem: 'Diagnostico distNSU sem documentos decodificados; cursor preservado.'
            }
          });
        }
      } else {
        if (dto.persistir === true && diagnostic.documentsFailed === 0) {
          await this.prisma.nfeSyncControle.update({
            where: { id: control.id },
            data: {
              status: NfeSyncStatus.ativo,
              ultimaExecucao: new Date(),
              ultimaMensagem: xMotivo || 'Consulta pontual consChNFe executada.'
            }
          });
        }
      }

      if (diagnostic.documentsFailed > 0) {
        diagnostic.documentsNotAttempted = Math.max(
          0,
          diagnostic.documentsDecoded - diagnostic.documentsAttempted
        );
      }
      if (diagnostic.failureStage && diagnostic.failureStage !== 'sefaz_response') {
        diagnostic.processingResult = 'falha';
      }
      this.logSefazDfeRunDiagnostic(diagnostic);
      return {
        diagnostic,
        documentsPersisted: diagnostic.documentsProcessed,
        persistenceRequested: persistir,
        cursorAdvanced: method === 'distNSU' && diagnostic.failureStage === null &&
          result.statusCode === 200 && cStat === '138' && result.ultNsu > control.ultimoNsuConsultado
      };
    } catch (error) {
      if (!result) {
        diagnostic.failureStage = 'before_response';
      }
      diagnostic.processingResult = 'falha';
      this.logSefazDfeRunDiagnostic(diagnostic);
      throw error;
    } finally {
      this.releaseSefazActorQuery(actorKey);
    }
  }

  async runNowCpfViaSefazGlobal(dto: RunSefazCpfImportDto = {}): Promise<NfeSyncRunResult> {
    const selectedProducer = dto.controleId ? await this.getManualCpfProducerOrThrow(dto.controleId) : null;
    if (selectedProducer && this.isSefazDiagnosticModeActiveForControl(selectedProducer)) {
      throw new BadRequestException('O diagnostico esta ativo para este controle. Execute uma consulta pelo painel Diagnostico manual SEFAZ.');
    }
    const selectedCertificate = dto.certificadoId
      ? await this.getManualCpfCertificateOrThrow(dto.certificadoId, selectedProducer ?? undefined)
      : null;
    const hasStartDate = Boolean(dto.dataEmissaoInicio);
    const hasEndDate = Boolean(dto.dataEmissaoFim);
    if (hasStartDate !== hasEndDate) {
      throw new BadRequestException('Informe a data inicial e a data final da busca manual da SEFAZ.');
    }
    if ((hasStartDate || hasEndDate) && !selectedProducer) {
      throw new BadRequestException('Selecione um produtor CPF para importar NF-e por periodo.');
    }
    if (dto.controleId && !dto.certificadoId) {
      throw new BadRequestException('Selecione o certificado digital do produtor antes de iniciar a consulta SEFAZ.');
    }
    if (selectedProducer && dto.clienteId && dto.clienteId !== selectedProducer.clienteId) {
      throw new BadRequestException('O produtor selecionado nao pertence ao cliente informado.');
    }
    if (selectedProducer) {
    const cooldownUntil = this.getSefazDfeCooldownUntil(selectedProducer, hasStartDate && hasEndDate ? 'consNSU' : 'distNSU');
      if (cooldownUntil) {
        throw new BadRequestException(this.describeSefazDfeCooldown(cooldownUntil));
      }
    }
    if (
      !selectedProducer &&
      selectedCertificate?.clienteId &&
      dto.clienteId &&
      dto.clienteId !== selectedCertificate.clienteId
    ) {
      throw new BadRequestException('O certificado selecionado nao pertence ao cliente informado.');
    }

    if (selectedProducer && selectedCertificate && dto.dataEmissaoInicio && dto.dataEmissaoFim) {
      return this.runManualCpfSefazPeriod({
        producer: selectedProducer,
        certificateId: selectedCertificate.id,
        ambiente: dto.ambiente,
        dataEmissaoInicio: dto.dataEmissaoInicio,
        dataEmissaoFim: dto.dataEmissaoFim
      });
    }

    return this.runNowInternal({
      clienteId: selectedProducer?.clienteId ?? selectedCertificate?.clienteId ?? dto.clienteId,
      estabelecimentoId: selectedProducer?.estabelecimentoId ?? selectedCertificate?.estabelecimentoId ?? undefined,
      cnpjConsulta: selectedProducer?.cnpjConsulta ?? selectedCertificate?.cnpjTitular,
      certificateId: selectedCertificate?.id,
      ambiente: dto.ambiente,
      limitControles: dto.limitControles ?? 50,
      onlyCpf: true
    });
  }

  private async runManualCpfSefazPeriod(params: {
    producer: Pick<
      NfeSyncControle,
      | 'id'
      | 'clienteId'
      | 'estabelecimentoId'
      | 'cnpjConsulta'
      | 'ambiente'
      | 'ultimoNsuConsultado'
      | 'ultimoNsuDistribuido'
      | 'maxNsu'
      | 'ultimaExecucao'
      | 'ultimaMensagem'
    >;
    certificateId: string;
    ambiente?: NfeAmbiente;
    dataEmissaoInicio: string;
    dataEmissaoFim: string;
  }): Promise<NfeSyncRunResult> {
    const actorKey = this.getSefazActorKey(params.producer.cnpjConsulta, params.ambiente ?? params.producer.ambiente);
    if (!this.acquireSefazActorQuery(actorKey)) {
      throw new BadRequestException('Ja existe uma consulta SEFAZ em andamento para este CPF e ambiente. Aguarde a conclusao.');
    }

    try {
      return await this.runManualCpfSefazPeriodWithLock(params);
    } finally {
      this.releaseSefazActorQuery(actorKey);
    }
  }

  private async runManualCpfSefazPeriodWithLock(params: {
    producer: Pick<
      NfeSyncControle,
      | 'id'
      | 'clienteId'
      | 'estabelecimentoId'
      | 'cnpjConsulta'
      | 'ambiente'
      | 'ultimoNsuConsultado'
      | 'ultimoNsuDistribuido'
      | 'maxNsu'
      | 'ultimaExecucao'
      | 'ultimaMensagem'
    >;
    certificateId: string;
    ambiente?: NfeAmbiente;
    dataEmissaoInicio: string;
    dataEmissaoFim: string;
  }): Promise<NfeSyncRunResult> {
    const control = params.producer;
    const ambiente = params.ambiente ?? control.ambiente;
    if (ambiente !== control.ambiente) {
      throw new BadRequestException('O ambiente selecionado nao corresponde ao controle do produtor.');
    }

    const start = this.parseManualSefazDateBoundary(params.dataEmissaoInicio, false);
    const end = this.parseManualSefazDateBoundary(params.dataEmissaoFim, true);
    if (!start || !end || start > end) {
      throw new BadRequestException('Informe um periodo de emissao valido para a busca manual da SEFAZ.');
    }
    const previousIncrementalCooldownMessage = this.getSefazDfeIncrementalCooldownMessage(control.ultimaMensagem);
    const existingBackfill = this.parseSefazCpfHistoricalBackfill(control.ultimaMensagem);
    if (existingBackfill && (existingBackfill.dataInicio !== params.dataEmissaoInicio || existingBackfill.dataFim !== params.dataEmissaoFim)) {
      throw new BadRequestException(
        `Ja existe uma recuperacao historica em andamento para ${existingBackfill.dataInicio} a ${existingBackfill.dataFim}. Retome esse mesmo periodo primeiro.`
      );
    }
    if (existingBackfill?.certificateId && params.certificateId !== existingBackfill.certificateId) {
      throw new BadRequestException('Retome a recuperacao historica usando o mesmo certificado selecionado no inicio.');
    }
    const oldestAllowedDate = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    if (!existingBackfill && start < oldestAllowedDate) {
      throw new BadRequestException('A consulta pontual da SEFAZ so disponibiliza NF-e dos ultimos 90 dias.');
    }

    const establishment = await this.getEstablishmentOrThrow(control.estabelecimentoId, control.clienteId);
    const certificate = await this.findActiveCertificateOrThrow(
      control.clienteId,
      control.estabelecimentoId,
      control.cnpjConsulta,
      existingBackfill?.certificateId ?? params.certificateId
    );
    const cUfAutor = this.resolveCUfAutorFromEstablishment(establishment);
    const executionDetail: NfeSyncRunFailureDetail = {
      kind: 'controle',
      status: 'persistido',
      clientId: control.clienteId,
      estabelecimentoId: control.estabelecimentoId,
      ambiente,
      cnpjConsulta: control.cnpjConsulta,
      mensagem: ''
    };
    const failureDetails: NfeSyncRunFailureDetail[] = [];

    const targetNsu = existingBackfill?.maxNsu ??
      (control.maxNsu > control.ultimoNsuConsultado ? control.maxNsu : control.ultimoNsuConsultado);
    if (!existingBackfill && targetNsu > 10000n) {
      throw new BadRequestException(
        'O historico deste CPF ultrapassa 10.000 NSUs e nao pode ser varrido com seguranca pela consulta pontual. Informe as chaves de acesso para uma recuperacao direcionada.'
      );
    }
    let nextNsu = existingBackfill?.nextNsu ?? targetNsu;
    if (nextNsu > targetNsu) {
      nextNsu = targetNsu;
    }
    if (targetNsu <= 0n || nextNsu <= 0n) {
      executionDetail.mensagem = `Nao ha NSU historico disponivel para consultar no periodo ${params.dataEmissaoInicio} a ${params.dataEmissaoFim}. O cursor normal ${control.ultimoNsuConsultado.toString()} foi preservado.`;
      return {
        processed: 1,
        documentsSaved: 0,
        failures: 0,
        executionDetails: [executionDetail],
        failureDetails,
        cpfDiagnostics: {
          method: 'consNSU',
          status: 'sem_documentos',
          cStat: null,
          xMotivo: 'Nao ha NSU salvo para consultar neste controle.',
          dataEmissaoInicio: params.dataEmissaoInicio,
          dataEmissaoFim: params.dataEmissaoFim,
          consultasExecutadas: 0,
          nsuAtual: null,
          proximoNsu: null,
          disponivelApos: null,
          documentosRetornados: 0,
          xmlsCompletos: 0,
          resumos: 0,
          eventos: 0,
          foraDoPeriodo: 0,
          documentosImportados: 0,
          descartadosComFalha: 0
        }
      };
    }

    let documentsSaved = 0;
    let nsusConsultados = 0;
    let documentosRetornados = 0;
    let xmlsCompletos = 0;
    let resumos = 0;
    let eventos = 0;
    let foraDoPeriodo = 0;
    let descartadosComFalha = 0;
    let nsuAtual: bigint | null = null;
    let cStatAtual: string | null = null;
    let xMotivoAtual: string | null = null;
    let reachedOldestAvailableNsu = false;
    let encounteredConsumptionBlock = false;
    let stoppedOnError = false;
    let reachedSearchLimit = false;
    const maxNsuQueries = NfeService.SEFAZ_CPF_HISTORICAL_NSUS_PER_RUN;
    const makeBackfillMarker = (cursor: bigint) => this.formatSefazCpfHistoricalBackfill({
      nextNsu: cursor,
      maxNsu: targetNsu,
      dataInicio: params.dataEmissaoInicio,
      dataFim: params.dataEmissaoFim,
      certificateId: existingBackfill?.certificateId ?? certificate.id
    });

    await this.persistSefazCpfHistoricalBackfill(control, makeBackfillMarker(nextNsu), 'Recuperacao historica por NSU iniciada.');

    while (nextNsu > 0n && nsusConsultados < maxNsuQueries) {
      const requestedNsu = nextNsu;
      nsusConsultados += 1;
      nsuAtual = requestedNsu;
      let result: NfeDistribuicaoResult;
      try {
        result = await this.consultarPorNsuComLimiteOficial({
          cnpjConsulta: control.cnpjConsulta,
          cUfAutor,
          nsu: requestedNsu,
          ambiente,
          certificateId: certificate.id
        });
      } catch (error) {
        stoppedOnError = true;
        xMotivoAtual = this.toErrorMessage(error);
        failureDetails.push({
          ...executionDetail,
          status: 'falha',
          mensagem: `Falha ao consultar o NSU historico ${requestedNsu.toString()}: ${this.toErrorMessage(error)}`
        });
        break;
      }
      const cStat = String(result.cStat || '').trim();
      cStatAtual = cStat || null;
      xMotivoAtual = result.xMotivo ?? null;
      if (cStat === '656') {
        encounteredConsumptionBlock = true;
        const marker = makeBackfillMarker(requestedNsu);
        await this.registerSefazDfeCooldown(control, '656', result.xMotivo, marker);
        failureDetails.push({
          ...executionDetail,
          status: 'falha',
          mensagem: `A SEFAZ bloqueou temporariamente a consulta pontual por NSU. O progresso ficou salvo em ${requestedNsu.toString()} e sera retomado depois da pausa de uma hora.`
        });
        break;
      }
      if (result.statusCode !== 200 || !['137', '138', '632'].includes(cStat)) {
        stoppedOnError = true;
        const message = result.xMotivo ?? `Consulta pontual por NSU retornou cStat ${cStat || 'desconhecido'} (HTTP ${result.statusCode}).`;
        failureDetails.push({ ...executionDetail, status: 'falha', mensagem: message });
        break;
      }

      const extraction = result.documentExtraction;
      if (cStat === '138' && extraction && (
        extraction.discardedCount > 0 || extraction.docZipCount !== result.documents.length || extraction.docZipCount === 0
      )) {
        stoppedOnError = true;
        const message = `Extracao SEFAZ incompleta no NSU historico ${requestedNsu.toString()}: ${extraction.discardedCount} docZip descartado(s); cursor preservado.`;
        failureDetails.push({ ...executionDetail, status: 'falha', mensagem: message });
        break;
      }

      let persistFailed = false;
      if (cStat === '138') {
        documentosRetornados += result.documents.length;
        for (const document of result.documents) {
          try {
            const classification = this.parser.classify(document.xml);
            if (classification.contentType === 'evento' && classification.documentType === 'nfe') {
              eventos += 1;
              await this.persistDocument({
                clienteId: control.clienteId,
                estabelecimentoId: control.estabelecimentoId,
                ambiente,
                cnpjConsulta: control.cnpjConsulta,
                document,
                origem: NfeDocumentoOrigem.distribuicao_nsu
              });
              documentsSaved += 1;
              continue;
            }

            const parsed = this.parser.parse(document.xml);
            if (parsed.contentType === 'resumo') {
              resumos += 1;
            } else {
              xmlsCompletos += 1;
            }
            const emissionDate = parsed.dataEmissao ?? parsed.dataAutorizacao;
            if (!emissionDate) {
              descartadosComFalha += 1;
              persistFailed = true;
              failureDetails.push({
                ...executionDetail,
                status: 'falha',
                chaveAcesso: parsed.chaveAcesso,
                mensagem: `O documento do NSU ${requestedNsu.toString()} nao contem data de emissao ou autorizacao para filtrar o periodo.`
              });
              continue;
            }
            if (emissionDate < start || emissionDate > end) {
              foraDoPeriodo += 1;
              continue;
            }
            await this.persistDocument({
              clienteId: control.clienteId,
              estabelecimentoId: control.estabelecimentoId,
              ambiente,
              cnpjConsulta: control.cnpjConsulta,
              document,
              origem: NfeDocumentoOrigem.distribuicao_nsu
            });
            documentsSaved += 1;
          } catch (error) {
            persistFailed = true;
            descartadosComFalha += 1;
            failureDetails.push({
              ...executionDetail,
              status: 'falha',
              chaveAcesso: document.chaveAcesso,
              mensagem: `Falha ao importar o documento do NSU ${requestedNsu.toString()}: ${this.toErrorMessage(error)}`
            });
          }
        }
      }

      if (persistFailed) {
        stoppedOnError = true;
        break;
      }
      if (cStat === '632') {
        reachedOldestAvailableNsu = true;
        nextNsu = 0n;
        break;
      }

      nextNsu = requestedNsu - 1n;
      await this.persistSefazCpfHistoricalBackfill(
        control,
        makeBackfillMarker(nextNsu),
        `Recuperacao historica em andamento. Proximo NSU: ${nextNsu.toString()}.`
      );
    }

    const finished = nextNsu <= 0n || reachedOldestAvailableNsu;
    if (finished) {
      const preserveIncrementalCooldown = Boolean(previousIncrementalCooldownMessage && control.ultimaExecucao);
      const incrementalCooldownNote = previousIncrementalCooldownMessage === 'cStat137'
        ? ' A pausa da distribuicao incremental por cStat 137 permanece vigente.'
        : previousIncrementalCooldownMessage === 'sem_avanco'
          ? ' A pausa da distribuicao incremental por falta de avanco do NSU permanece vigente.'
          : '';
      await this.prisma.nfeSyncControle.updateMany({
        where: { id: control.id },
        data: {
          ultimaExecucao: preserveIncrementalCooldown ? control.ultimaExecucao : new Date(),
          ultimaMensagem: `Recuperacao historica da SEFAZ concluida para ${params.dataEmissaoInicio} a ${params.dataEmissaoFim}. ${reachedOldestAvailableNsu ? 'O NSU consultado atingiu o limite de disponibilidade de 90 dias. ' : ''}O cursor normal ${control.ultimoNsuConsultado.toString()} foi preservado.${incrementalCooldownNote}`
        }
      });
      if (reachedOldestAvailableNsu) {
        nextNsu = 0n;
      }
    } else if (!encounteredConsumptionBlock) {
      reachedSearchLimit = !stoppedOnError && nsusConsultados >= maxNsuQueries;
      const marker = makeBackfillMarker(nextNsu);
      const pauseText = reachedSearchLimit ? ' Recuperacao pausada por uma hora para respeitar o limite de consultas da SEFAZ.' : '';
      await this.persistSefazCpfHistoricalBackfill(
        control,
        marker,
        `${reachedSearchLimit ? 'Recuperacao historica CPF pausada.' : 'Recuperacao historica CPF interrompida.'} Proximo NSU: ${nextNsu.toString()}.${pauseText}`,
        true
      );
    }

    const controlUpdate: Prisma.NfeSyncControleUpdateInput = {};
    if (finished || reachedSearchLimit) {
      controlUpdate.status = NfeSyncStatus.ativo;
    }
    if (documentsSaved > 0) {
      controlUpdate.totalDocumentosBaixados = { increment: documentsSaved };
    }
    if (Object.keys(controlUpdate).length > 0) {
      await this.prisma.nfeSyncControle.update({ where: { id: control.id }, data: controlUpdate });
    }

    const diagnosticStatus: SefazCpfHistoricalDiagnostics['status'] = encounteredConsumptionBlock
      ? 'aguardando_sefaz'
      : stoppedOnError
        ? 'falha'
        : reachedSearchLimit
          ? 'parcial'
          : finished && documentosRetornados === 0
            ? 'sem_documentos'
            : finished
              ? 'concluida'
              : 'parcial';
    const continuationMessage = finished
      ? `O cursor incremental ${control.ultimoNsuConsultado.toString()} foi preservado.`
      : `Ponto salvo para retomar do NSU ${nextNsu.toString()} apos a pausa configurada.`;
    executionDetail.mensagem =
      `Consulta historica CPF ${diagnosticStatus} para ${params.dataEmissaoInicio} a ${params.dataEmissaoFim}: ` +
      `${documentosRetornados} documento(s) retornado(s), ${documentsSaved} item(ns) importado(s), ` +
      `${resumos} resumo(s), ${eventos} evento(s), ${foraDoPeriodo} documento(s) fora do periodo, ` +
      `${nsusConsultados} consulta(s) consNSU. ${continuationMessage}`;
    if (reachedOldestAvailableNsu) {
      failureDetails.push({
        ...executionDetail,
        status: 'persistido',
        mensagem: 'A busca chegou ao limite de disponibilidade retroativa de 90 dias da distribuicao nacional.'
      });
    } else if (encounteredConsumptionBlock) {
      failureDetails.push({
        ...executionDetail,
        status: 'falha',
        mensagem: 'A SEFAZ bloqueou temporariamente a consulta por consumo indevido; o NSU historico pendente foi salvo para retomada apos uma hora.'
      });
    } else if (reachedSearchLimit) {
      failureDetails.push({
        ...executionDetail,
        status: 'persistido',
        mensagem: `Limite preventivo de ${maxNsuQueries} consultas pontuais nesta execucao. O NSU ${nextNsu.toString()} ficou salvo para retomada apos uma hora.`
      });
    }
    return {
      processed: 1,
      documentsSaved,
      failures: failureDetails.filter((detail) => detail.status === 'falha').length,
      executionDetails: [executionDetail, ...failureDetails],
      failureDetails,
      cpfDiagnostics: {
        method: 'consNSU',
        status: diagnosticStatus,
        cStat: cStatAtual,
        xMotivo: xMotivoAtual,
        dataEmissaoInicio: params.dataEmissaoInicio,
        dataEmissaoFim: params.dataEmissaoFim,
        consultasExecutadas: nsusConsultados,
        nsuAtual: nsuAtual?.toString() ?? null,
        proximoNsu: finished ? null : nextNsu.toString(),
        disponivelApos: finished || !control.ultimaExecucao
          ? null
          : new Date(control.ultimaExecucao.getTime() + NfeService.SEFAZ_DFE_COOLDOWN_MS).toISOString(),
        documentosRetornados,
        xmlsCompletos,
        resumos,
        eventos,
        foraDoPeriodo,
        documentosImportados: documentsSaved,
        descartadosComFalha
      }
    };
  }

  private parseManualSefazDateBoundary(value: string, endOfDay: boolean): Date | null {
    const match = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) {
      return null;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const isoDate = `${match[1]}-${match[2]}-${match[3]}`;
    const checkDate = new Date(`${isoDate}T00:00:00.000Z`);
    if (
      checkDate.getUTCFullYear() !== year ||
      checkDate.getUTCMonth() + 1 !== month ||
      checkDate.getUTCDate() !== day
    ) {
      return null;
    }
    return new Date(`${isoDate}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}-03:00`);
  }

  private async runNowByConfiguredSources(params: {
    clienteId?: string;
    ambiente?: NfeAmbiente;
    estabelecimentoId?: string;
    limitControles?: number;
    defaultCurrentMonthDateRange?: boolean;
  }): Promise<NfeSyncRunResult> {
    const sourceMode = this.getSyncSourceMode();
    if (sourceMode === 'distribuicao') {
      return this.runNowInternal(params);
    }

    const dominioPromise =
      sourceMode === 'dominio'
        ? this.runNowViaDominio(params)
        : this.runNowViaDominioConsultaChave(params);
    const [dominioResult, cpfResult] = await Promise.all([
      dominioPromise,
      this.runNowInternal({ ...params, onlyCpf: true })
    ]);
    const sefazDiagnostics = [...(dominioResult.sefazDiagnostics ?? []), ...(cpfResult.sefazDiagnostics ?? [])];

    return {
      processed: dominioResult.processed + cpfResult.processed,
      documentsSaved: dominioResult.documentsSaved + cpfResult.documentsSaved,
      failures: dominioResult.failures + cpfResult.failures,
      executionDetails: [...dominioResult.executionDetails, ...cpfResult.executionDetails],
      failureDetails: [...dominioResult.failureDetails, ...cpfResult.failureDetails],
      ...(sefazDiagnostics.length ? { sefazDiagnostics } : {})
    };
  }

  async previewDownloadByKey(dto: RunNfeSyncDto): Promise<NfeDownloadByKeyPreviewResult> {
    this.assertManualDownloadByKeyEnabled();
    await this.ensureClientEligibleForNfeSync(dto.clienteId);
    return this.previewDownloadByKeyInternal({
      clienteId: dto.clienteId,
      ambiente: dto.ambiente,
      estabelecimentoId: dto.estabelecimentoId,
      limitControles: dto.limitControles,
      dataEmissaoInicio: dto.dataEmissaoInicio,
      scanFullHistory: true
    });
  }

  async previewDownloadByKeyGlobal(): Promise<NfeDownloadByKeyPreviewResult> {
    this.assertManualDownloadByKeyEnabled();
    return this.previewDownloadByKeyInternal({
      limitControles: 50,
      scanFullHistory: true
    });
  }

  async executeDownloadByKey(dto: RunNfeSyncDto): Promise<NfeSyncRunResult> {
    this.assertManualDownloadByKeyEnabled();
    await this.ensureClientEligibleForNfeSync(dto.clienteId);
    return this.runNowViaDominioConsultaChave({
      clienteId: dto.clienteId,
      ambiente: dto.ambiente,
      estabelecimentoId: dto.estabelecimentoId,
      limitControles: dto.limitControles,
      dataEmissaoInicio: dto.dataEmissaoInicio,
      scanFullHistory: true
    });
  }

  async executeDownloadByKeyGlobal(): Promise<NfeSyncRunResult> {
    this.assertManualDownloadByKeyEnabled();
    return this.runNowViaDominioConsultaChave({
      limitControles: 50,
      scanFullHistory: true
    });
  }

  private async importFromDominioInternal(params: {
    clienteId: string;
    estabelecimentoId?: string;
    ambiente: NfeAmbiente;
    limit?: number;
    dataEmissaoInicio?: string;
    dataEmissaoFim?: string;
    numeroDocumento?: string;
    fornecedor?: string;
    chavesAcesso?: string[];
    catalogoIds?: number[];
    catalogoIdMinExclusive?: number;
    sortDirection?: 'asc' | 'desc';
    defaultCurrentMonthDateRange?: boolean;
  }) {
    const establishments = await this.resolveTargetEstablishments(params.clienteId, params.estabelecimentoId);
    const establishmentByCnpj = new Map(
      establishments
        .map((establishment) => {
          const cnpj = this.normalizeCnpj(establishment.cnpj);
          return cnpj ? [cnpj, establishment] : null;
        })
        .filter((entry): entry is [string, (typeof establishments)[number]] => entry !== null)
    );
    const codigosEmpresaDominio = await this.resolveCodigosEmpresaDominio(params.clienteId);

    const effectiveRange =
      params.defaultCurrentMonthDateRange && !params.dataEmissaoInicio && !params.dataEmissaoFim
        ? this.resolveCurrentMonthDateRange()
        : {
            dataEmissaoInicio: params.dataEmissaoInicio,
            dataEmissaoFim: params.dataEmissaoFim
          };

    const documents = await this.loadDominioDocumentsForClient({
      clienteId: params.clienteId,
      estabelecimentoId: params.estabelecimentoId,
      limit: params.limit,
      dataEmissaoInicio: effectiveRange.dataEmissaoInicio,
      dataEmissaoFim: effectiveRange.dataEmissaoFim,
      numeroDocumento: params.numeroDocumento,
      fornecedor: params.fornecedor,
      chavesAcesso: params.chavesAcesso,
      catalogoIds: params.catalogoIds,
      catalogoIdMinExclusive: params.catalogoIdMinExclusive,
      sortDirection: params.sortDirection
    });

    let xmlsPersistidos = 0;
    let falhas = 0;
    let ignoradosSemVinculo = 0;
    let cursorAtualizadoAte = params.catalogoIdMinExclusive ?? 0;
    let maxCatalogoIdEncontrado = params.catalogoIdMinExclusive ?? 0;
    let travarCursor = false;
    const resumoImportacao: DominioImportSummary = {
      nfeDocumentos: 0,
      nfeEventos: 0,
      cteDocumentos: 0,
      cteEventos: 0,
      nfseDocumentos: 0,
      outrosDocumentos: 0,
      totalDocumentosPrincipais: 0,
      totalEventos: 0,
      totalXmlsImportados: 0
    };
    const detalhes: Array<{
      catalogoId: number;
      chaveAcesso?: string;
      numeroNfe?: string;
      serie?: string;
      modelo?: string;
      categoria?: DominioImportCategory;
      cnpjEmpresa: string;
      status: 'persistido' | 'ignorado_sem_vinculo' | 'ignorado_xml_nao_fiscal' | 'ignorado_xml_cte' | 'falha';
      mensagem: string;
    }> = [];
    const contabilizarImportacao = (categoria: DominioImportCategory) => {
      switch (categoria) {
        case 'nfe_documento':
          resumoImportacao.nfeDocumentos += 1;
          resumoImportacao.totalDocumentosPrincipais += 1;
          break;
        case 'nfe_evento':
          resumoImportacao.nfeEventos += 1;
          resumoImportacao.totalEventos += 1;
          break;
        case 'cte_documento':
          resumoImportacao.cteDocumentos += 1;
          resumoImportacao.totalDocumentosPrincipais += 1;
          break;
        case 'cte_evento':
          resumoImportacao.cteEventos += 1;
          resumoImportacao.totalEventos += 1;
          break;
        case 'nfse_documento':
          resumoImportacao.nfseDocumentos += 1;
          resumoImportacao.totalDocumentosPrincipais += 1;
          break;
        case 'outro_documento':
          resumoImportacao.outrosDocumentos += 1;
          resumoImportacao.totalDocumentosPrincipais += 1;
          break;
      }
      resumoImportacao.totalXmlsImportados += 1;
    };

    for (const document of documents) {
      maxCatalogoIdEncontrado = Math.max(maxCatalogoIdEncontrado, document.catalogoId);
      const cnpjEmpresa = this.normalizeCnpj(document.cnpjEmpresa);
      const codigoEmpresa = Number(document.codigoEmpresa);
      const establishment =
        (cnpjEmpresa ? establishmentByCnpj.get(cnpjEmpresa) : undefined) ??
        (codigosEmpresaDominio.includes(codigoEmpresa) ? establishments[0] : undefined);
      const xml = this.decodeXml(document.xmlBase64);
      const inspectedXml = this.parser.inspect(xml);
      const classifiedXml = this.parser.classify(xml);

      if (this.isIgnorableDominioXml(xml)) {
        if (params.sortDirection === 'asc' && !travarCursor) {
          cursorAtualizadoAte = document.catalogoId;
        }
        detalhes.push({
          catalogoId: document.catalogoId,
          chaveAcesso: this.normalizeChaveAcesso(document.chaveAcesso),
          numeroNfe: inspectedXml.numeroNfe,
          serie: inspectedXml.serie,
          modelo: inspectedXml.modelo,
          cnpjEmpresa: cnpjEmpresa ?? '',
          status: 'ignorado_xml_nao_fiscal',
          mensagem: 'XML da Dominio ignorado por se tratar de baixa financeira, sem documento fiscal para importar'
        });
        continue;
      }

      if (!establishment) {
        ignoradosSemVinculo += 1;
        if (params.sortDirection === 'asc') {
          travarCursor = true;
        }
        detalhes.push({
          catalogoId: document.catalogoId,
          chaveAcesso: this.normalizeChaveAcesso(document.chaveAcesso),
          numeroNfe: inspectedXml.numeroNfe,
          serie: inspectedXml.serie,
          modelo: inspectedXml.modelo,
          cnpjEmpresa: cnpjEmpresa ?? '',
          status: 'ignorado_sem_vinculo',
          mensagem: 'CNPJ da Dominio nao possui estabelecimento ativo vinculado neste cliente'
        });
        continue;
      }

      try {
        if (classifiedXml.documentType === 'cte') {
          const cteResult = await this.cteService.persistDocumentFromExternalSource({
            clienteId: params.clienteId,
            estabelecimentoId: establishment.id,
            ambiente: params.ambiente,
            cnpjConsulta: establishment.cnpj,
            fallbackDataEmissao: document.dataEmissao,
            document: {
              schema: classifiedXml.schemaDoc ?? 'dominio_xml',
              xml,
              chaveAcesso: this.normalizeChaveAcesso(document.chaveAcesso) ?? inspectedXml.chaveAcesso
            },
            origem: NfeDocumentoOrigem.importacao_xml
          });
          const categoria: DominioImportCategory = cteResult.tipo === 'evento' ? 'cte_evento' : 'cte_documento';
          xmlsPersistidos += 1;
          contabilizarImportacao(categoria);
          if (params.sortDirection === 'asc' && !travarCursor) {
            cursorAtualizadoAte = document.catalogoId;
          }
          detalhes.push({
            catalogoId: document.catalogoId,
            chaveAcesso: this.normalizeChaveAcesso(document.chaveAcesso) ?? inspectedXml.chaveAcesso,
            numeroNfe: inspectedXml.numeroNfe,
            serie: inspectedXml.serie,
            modelo: inspectedXml.modelo,
            categoria,
            cnpjEmpresa: cnpjEmpresa ?? '',
            status: 'persistido',
            mensagem:
              cteResult.tipo === 'evento'
                ? 'XML de evento de CT-e importado com sucesso a partir da Dominio'
                : 'XML de CT-e importado com sucesso a partir da Dominio'
          });
          continue;
        }

        const routedToNfse = await this.tryImportDominioAsNfse({
          clienteId: params.clienteId,
          estabelecimentoId: establishment.id,
          ambiente: params.ambiente,
          xml
        });
        if (!routedToNfse) {
          await this.persistDocument({
            clienteId: params.clienteId,
            estabelecimentoId: establishment.id,
            ambiente: params.ambiente,
            cnpjConsulta: establishment.cnpj,
            document: {
              schema: classifiedXml.schemaDoc ?? 'dominio_xml',
              xml,
              chaveAcesso: this.normalizeChaveAcesso(document.chaveAcesso)
            },
            origem: NfeDocumentoOrigem.importacao_xml
          });
        }
        const categoria: DominioImportCategory = routedToNfse
          ? 'nfse_documento'
          : classifiedXml.contentType === 'evento'
            ? 'nfe_evento'
            : classifiedXml.documentType === 'nfe'
              ? 'nfe_documento'
              : 'outro_documento';
        xmlsPersistidos += 1;
        contabilizarImportacao(categoria);
        if (params.sortDirection === 'asc' && !travarCursor) {
          cursorAtualizadoAte = document.catalogoId;
        }
        detalhes.push({
          catalogoId: document.catalogoId,
          chaveAcesso: this.normalizeChaveAcesso(document.chaveAcesso),
          numeroNfe: inspectedXml.numeroNfe,
          serie: inspectedXml.serie,
          modelo: inspectedXml.modelo,
          categoria,
          cnpjEmpresa: cnpjEmpresa ?? '',
          status: 'persistido',
          mensagem: routedToNfse
            ? 'XML da Dominio identificado como NFS-e e importado com sucesso no armazenamento de servicos'
            : 'XML importado com sucesso'
        });
      } catch (error) {
        falhas += 1;
        if (params.sortDirection === 'asc') {
          travarCursor = true;
        }
        detalhes.push({
          catalogoId: document.catalogoId,
          chaveAcesso: this.normalizeChaveAcesso(document.chaveAcesso),
          numeroNfe: inspectedXml.numeroNfe,
          serie: inspectedXml.serie,
          modelo: inspectedXml.modelo,
          categoria:
            classifiedXml.documentType === 'cte'
              ? classifiedXml.contentType === 'evento'
                ? 'cte_evento'
                : 'cte_documento'
              : classifiedXml.contentType === 'evento'
                ? 'nfe_evento'
                : classifiedXml.documentType === 'nfe'
                  ? 'nfe_documento'
                  : 'outro_documento',
          cnpjEmpresa: cnpjEmpresa ?? '',
          status: 'falha',
          mensagem: this.toErrorMessage(error)
        });
      }
    }

    return {
      ambiente: params.ambiente,
      estabelecimentosConsultados: establishments.length,
      cnpjsConsultados: Array.from(establishmentByCnpj.keys()),
      xmlsEncontrados: documents.length,
      xmlsPersistidos,
      resumoImportacao,
      ignoradosSemVinculo,
      falhas,
      cursorAtualizadoAte,
      maxCatalogoIdEncontrado,
      detalhes
    };
  }

  private async loadDominioDocumentsForClient(params: {
    clienteId: string;
    estabelecimentoId?: string;
    limit?: number;
    dataEmissaoInicio?: string;
    dataEmissaoFim?: string;
    numeroDocumento?: string;
    fornecedor?: string;
    chavesAcesso?: string[];
    catalogoIds?: number[];
    catalogoIdMinExclusive?: number;
    sortDirection?: 'asc' | 'desc';
  }) {
    const establishments = await this.resolveTargetEstablishments(params.clienteId, params.estabelecimentoId);
    const cnpjs = establishments
      .map((establishment) => this.normalizeCnpj(establishment.cnpj))
      .filter((value): value is string => Boolean(value));
    const codigosEmpresaDominio = await this.resolveCodigosEmpresaDominio(params.clienteId);

    return this.dominioXmlSource.listDocuments({
      cnpjs,
      codigosEmpresaDominio,
      limit: params.limit,
      dataEmissaoInicio: params.dataEmissaoInicio,
      dataEmissaoFim: params.dataEmissaoFim,
      numeroDocumento: params.numeroDocumento?.trim() || undefined,
      fornecedor: params.fornecedor?.trim() || undefined,
      chavesAcesso: params.chavesAcesso?.map((value) => this.normalizeChaveAcesso(value)).filter((value): value is string => Boolean(value)),
      catalogoIds: (params.catalogoIds || [])
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value > 0),
      catalogoIdMinExclusive: params.catalogoIdMinExclusive,
      sortDirection: params.sortDirection
    });
  }

  private resolveCurrentMonthDateRange(): {
    dataEmissaoInicio?: string;
    dataEmissaoFim?: string;
  } {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    return {
      dataEmissaoInicio: this.formatLocalDateAsIso(startOfMonth),
      dataEmissaoFim: this.formatLocalDateAsIso(endOfMonth)
    };
  }

  private formatLocalDateAsIso(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private async loadDominioCatalogForClient(params: {
    clienteId: string;
    estabelecimentoId?: string;
    limit?: number;
    dataEmissaoInicio?: string;
    dataEmissaoFim?: string;
    numeroDocumento?: string;
    fornecedor?: string;
    chavesAcesso?: string[];
    catalogoIds?: number[];
    catalogoIdMinExclusive?: number;
    sortDirection?: 'asc' | 'desc';
  }): Promise<DominioNfeCatalogRecord[]> {
    const establishments = await this.resolveTargetEstablishments(params.clienteId, params.estabelecimentoId);
    const cnpjs = establishments
      .map((establishment) => this.normalizeCnpj(establishment.cnpj))
      .filter((value): value is string => Boolean(value));
    const codigosEmpresaDominio = await this.resolveCodigosEmpresaDominio(params.clienteId);

    return this.dominioXmlSource.listCatalog({
      cnpjs,
      codigosEmpresaDominio,
      limit: params.limit,
      dataEmissaoInicio: params.dataEmissaoInicio,
      dataEmissaoFim: params.dataEmissaoFim,
      numeroDocumento: params.numeroDocumento?.trim() || undefined,
      fornecedor: params.fornecedor?.trim() || undefined,
      chavesAcesso: params.chavesAcesso?.map((value) => this.normalizeChaveAcesso(value)).filter((value): value is string => Boolean(value)),
      catalogoIds: (params.catalogoIds || [])
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value > 0),
      catalogoIdMinExclusive: params.catalogoIdMinExclusive,
      sortDirection: params.sortDirection
    });
  }

  private async loadDominioCatalogForKeyDownload(params: {
    clienteId: string;
    estabelecimentoId?: string;
    limit?: number;
    dataEmissaoInicio?: string;
    sortDirection?: 'asc' | 'desc';
    catalogoIdMinExclusive?: number;
    scanFullHistory?: boolean;
  }): Promise<DominioNfeCatalogRecord[]> {
    const batchSize = params.limit ?? this.parsePositiveNumberEnv('NFE_DOMINIO_IMPORT_LIMIT_PER_RUN', 500);
    if (!params.scanFullHistory) {
      return this.loadDominioCatalogForClient({
        clienteId: params.clienteId,
        estabelecimentoId: params.estabelecimentoId,
        limit: batchSize,
        dataEmissaoInicio: params.dataEmissaoInicio,
        catalogoIdMinExclusive: params.catalogoIdMinExclusive,
        sortDirection: params.sortDirection
      });
    }

    const entries: DominioNfeCatalogRecord[] = [];
    let currentCursor: number | undefined;

    while (true) {
      const batch = await this.loadDominioCatalogForClient({
        clienteId: params.clienteId,
        estabelecimentoId: params.estabelecimentoId,
        limit: batchSize,
        dataEmissaoInicio: params.dataEmissaoInicio,
        catalogoIdMinExclusive: currentCursor,
        sortDirection: params.sortDirection
      });

      if (!batch.length) {
        break;
      }

      entries.push(...batch);
      if (batch.length < batchSize) {
        break;
      }

      const lastCatalogId = batch[batch.length - 1]?.catalogoId;
      if (!lastCatalogId || (typeof currentCursor === 'number' && lastCatalogId <= currentCursor)) {
        break;
      }
      currentCursor = lastCatalogId;
    }

    return entries;
  }

  private async resolveCodigosEmpresaDominio(clienteId: string): Promise<number[]> {
    const cliente = await this.prisma.cliente.findUnique({
      where: { id: clienteId },
      select: { codigoEmpresaDominio: true }
    });
    const codigo = Number(cliente?.codigoEmpresaDominio);
    return Number.isInteger(codigo) && codigo > 0 ? [codigo] : [];
  }

  private async tryImportDominioAsNfse(params: {
    clienteId: string;
    estabelecimentoId: string;
    ambiente: NfeAmbiente;
    xml: string;
  }): Promise<boolean> {
    if (!this.looksLikeNfseXml(params.xml)) {
      return false;
    }

    await this.nfseService.importXml({
      clienteId: params.clienteId,
      estabelecimentoId: params.estabelecimentoId,
      xml: params.xml,
      ambiente: params.ambiente === NfeAmbiente.homologacao ? 'producao_restrita' : 'producao'
    });

    return true;
  }

  private looksLikeNfseXml(xml: string): boolean {
    return (
      /<(?:\w+:)?CompNfse\b/i.test(xml) ||
      /<(?:\w+:)?Nfse\b/i.test(xml) ||
      /<(?:\w+:)?NFSe\b/i.test(xml) ||
      /abrasf\.org\.br\/nfse/i.test(xml) ||
      (/sped\.fazenda\.gov\.br\/nfse/i.test(xml) &&
        (/<(?:\w+:)?(?:evento|procEvento)\b/i.test(xml) ||
          /<(?:\w+:)?pedRegEvento\b/i.test(xml) ||
          /<(?:\w+:)?infEvento\b/i.test(xml) ||
          /<(?:\w+:)?chNFSe\b/i.test(xml)))
    );
  }

  private isIgnorableDominioXml(xml: string): boolean {
    return /<(?:\w+:)?Baixas\b/i.test(xml) || /<(?:\w+:)?infBaixas\b/i.test(xml);
  }

  private async prepareDominioControls(params: {
    clienteId: string;
    estabelecimentoId?: string;
    ambiente: NfeAmbiente;
  }): Promise<{
    clienteId: string;
    ambiente: NfeAmbiente;
    controlesCriadosOuReativados: number;
    controlesInicializados: number;
    controlesReativados: number;
    falhas: number;
    detalhes: Array<{ estabelecimentoId: string; cnpjConsulta: string; status: 'inicializado' | 'reativado' | 'falha'; mensagem: string }>;
  }> {
    await this.ensureClientEligibleForNfeSync(params.clienteId);
    const establishments = (await this.resolveTargetEstablishments(params.clienteId, params.estabelecimentoId)).filter((item) =>
      this.isCnpj(item.cnpj)
    );
    const detalhes: Array<{
      estabelecimentoId: string;
      cnpjConsulta: string;
      status: 'inicializado' | 'reativado' | 'falha';
      mensagem: string;
    }> = [];
    let controlesInicializados = 0;
    let controlesReativados = 0;
    let falhas = 0;

    for (const establishment of establishments) {
      const cnpjConsulta = establishment.cnpj;

      try {
        const existing = await this.prisma.nfeSyncControle.findFirst({
          where: {
            clienteId: params.clienteId,
            estabelecimentoId: establishment.id,
            cnpjConsulta,
            ambiente: params.ambiente
          }
        });

        if (existing) {
          const isDominioControl = String(existing.ultimaMensagem || '').toLowerCase().includes('banco dominio');
          await this.prisma.nfeSyncControle.update({
            where: { id: existing.id },
            data: {
              status: NfeSyncStatus.ativo,
              ultimaExecucao: new Date(),
              ultimaMensagem: 'Busca de NF-e via banco Dominio reativada',
              ...(isDominioControl
                ? {}
                : {
                    ultimoNsuConsultado: 0n,
                    ultimoNsuDistribuido: 0n,
                    maxNsu: 0n
                  })
            }
          });
          controlesReativados += 1;
          detalhes.push({
            estabelecimentoId: establishment.id,
            cnpjConsulta,
            status: 'reativado',
            mensagem: isDominioControl
              ? 'Controle existente reativado para importacao via banco Dominio'
              : 'Controle existente convertido para importacao via banco Dominio'
          });
          continue;
        }

        await this.prisma.nfeSyncControle.create({
          data: {
            clienteId: params.clienteId,
            estabelecimentoId: establishment.id,
            cnpjConsulta,
            ambiente: params.ambiente,
            status: NfeSyncStatus.ativo,
            ultimaExecucao: new Date(),
            ultimaMensagem: 'Busca de NF-e via banco Dominio habilitada'
          }
        });
        controlesInicializados += 1;
        detalhes.push({
          estabelecimentoId: establishment.id,
          cnpjConsulta,
          status: 'inicializado',
          mensagem: 'Controle criado para importacao via banco Dominio'
        });
      } catch (error) {
        falhas += 1;
        detalhes.push({
          estabelecimentoId: establishment.id,
          cnpjConsulta,
          status: 'falha',
          mensagem: this.toErrorMessage(error)
        });
      }
    }

    return {
      clienteId: params.clienteId,
      ambiente: params.ambiente,
      controlesCriadosOuReativados: controlesInicializados + controlesReativados,
      controlesInicializados,
      controlesReativados,
      falhas,
      detalhes
    };
  }

  private async prepareDominioControlsForAll(
    dto: EnableAllNfeSyncDto = {}
  ): Promise<{
    ambiente: NfeAmbiente;
    clientesProcessados: number;
    clientesComSucesso: number;
    controlesCriadosOuReativados: number;
    controlesInicializados: number;
    controlesReativados: number;
    falhas: number;
    detalhes: Array<{ clienteId: string; sucesso: boolean; mensagem: string }>;
  }> {
    const ambiente = dto.ambiente ?? NfeAmbiente.producao;
    const clients = await this.prisma.cliente.findMany({
      where: {
        ativo: true,
        nfeHabilitado: true
      },
      orderBy: { createdAt: 'asc' }
    });
    const detalhes: Array<{ clienteId: string; sucesso: boolean; mensagem: string }> = [];
    let clientesComSucesso = 0;
    let controlesCriadosOuReativados = 0;
    let controlesInicializados = 0;
    let controlesReativados = 0;
    let falhas = 0;

    for (const client of clients) {
      try {
        const result = await this.prepareDominioControls({
          clienteId: client.id,
          ambiente
        });
        const activated = result.controlesCriadosOuReativados;
        const hasSuccess = activated > 0 && result.falhas < result.detalhes.length;
        if (hasSuccess) {
          clientesComSucesso += 1;
        }
        controlesCriadosOuReativados += result.controlesCriadosOuReativados;
        controlesInicializados += result.controlesInicializados;
        controlesReativados += result.controlesReativados;
        falhas += result.falhas;
        detalhes.push({
          clienteId: client.id,
          sucesso: hasSuccess,
          mensagem: `${result.controlesCriadosOuReativados} controle(s) preparados para banco Dominio; ${result.falhas} falha(s)`
        });
      } catch (error) {
        falhas += 1;
        detalhes.push({
          clienteId: client.id,
          sucesso: false,
          mensagem: this.toErrorMessage(error)
        });
      }
    }

    return {
      ambiente,
      clientesProcessados: clients.length,
      clientesComSucesso,
      controlesCriadosOuReativados,
      controlesInicializados,
      controlesReativados,
      falhas,
      detalhes
    };
  }

  private async runNowViaDominio(params: {
    clienteId?: string;
    ambiente?: NfeAmbiente;
    estabelecimentoId?: string;
    limitControles?: number;
    defaultCurrentMonthDateRange?: boolean;
  }): Promise<NfeSyncRunResult> {
    const loadedControls = await this.prisma.nfeSyncControle.findMany({
      where: {
        cliente: {
          ativo: true,
          nfeHabilitado: true
        },
        status: {
          in: [NfeSyncStatus.ativo, NfeSyncStatus.erro_api]
        },
        ...(params.clienteId ? { clienteId: params.clienteId } : {}),
        ...(params.ambiente ? { ambiente: params.ambiente } : {}),
        ...(params.estabelecimentoId ? { estabelecimentoId: params.estabelecimentoId } : {})
      },
      orderBy: { updatedAt: 'asc' },
    });
    const controls = loadedControls.filter((control) => this.isCnpj(control.cnpjConsulta)).slice(0, params.limitControles ?? 10);
    let documentsSaved = 0;
    let failures = 0;
    const executionDetails: NfeSyncRunFailureDetail[] = [];
    const failureDetails: NfeSyncRunFailureDetail[] = [];
    const limitPorControle = this.parsePositiveNumberEnv('NFE_DOMINIO_IMPORT_LIMIT_PER_RUN', 500);

    for (const control of controls) {
      try {
        const result = await this.importFromDominioInternal({
          clienteId: control.clienteId,
          estabelecimentoId: control.estabelecimentoId,
          ambiente: control.ambiente,
          limit: limitPorControle,
          catalogoIdMinExclusive: this.toSafeCatalogoCursor(control.ultimoNsuConsultado),
          sortDirection: 'asc',
          defaultCurrentMonthDateRange: params.defaultCurrentMonthDateRange
        });
        const cursorAtualizado = BigInt(result.cursorAtualizadoAte);
        const maxCatalogoEncontrado = BigInt(result.maxCatalogoIdEncontrado);
        documentsSaved += result.xmlsPersistidos;
        failures += result.falhas;
        executionDetails.push(
          ...result.detalhes.map((detail) => ({
            kind: 'documento' as const,
            status: detail.status,
            clientId: control.clienteId,
            estabelecimentoId: control.estabelecimentoId,
            ambiente: control.ambiente,
            cnpjConsulta: control.cnpjConsulta,
            catalogoId: detail.catalogoId,
            chaveAcesso: detail.chaveAcesso,
            numeroNfe: detail.numeroNfe,
            serie: detail.serie,
            modelo: detail.modelo,
            mensagem: detail.mensagem
          }))
        );
        failureDetails.push(
          ...result.detalhes
            .filter((detail) => detail.status === 'falha')
            .map((detail) => ({
              kind: 'documento' as const,
              status: 'falha' as const,
              clientId: control.clienteId,
              estabelecimentoId: control.estabelecimentoId,
              ambiente: control.ambiente,
              cnpjConsulta: control.cnpjConsulta,
              catalogoId: detail.catalogoId,
              chaveAcesso: detail.chaveAcesso,
              numeroNfe: detail.numeroNfe,
              serie: detail.serie,
              modelo: detail.modelo,
              mensagem: detail.mensagem
            }))
        );

        await this.prisma.nfeSyncControle.update({
          where: { id: control.id },
          data: {
            status: result.falhas > 0 ? NfeSyncStatus.erro_api : NfeSyncStatus.ativo,
            ultimoNsuConsultado: cursorAtualizado,
            ultimoNsuDistribuido: cursorAtualizado,
            maxNsu: maxCatalogoEncontrado > 0n ? maxCatalogoEncontrado : control.maxNsu,
            ultimaExecucao: new Date(),
            ultimaMensagem:
              result.falhas > 0
              ? `Importacao via banco Dominio executada com ${result.falhas} falha(s)`
                : result.xmlsPersistidos > 0
                  ? `Importacao via banco Dominio salvou ${result.xmlsPersistidos} XML(s)`
                  : 'Importacao via banco Dominio sem novos XMLs',
            totalDocumentosBaixados: {
              increment: result.xmlsPersistidos
            }
          }
        });
      } catch (error) {
        failures += 1;
        executionDetails.push({
          kind: 'controle',
          status: 'falha',
          clientId: control.clienteId,
          estabelecimentoId: control.estabelecimentoId,
          ambiente: control.ambiente,
          cnpjConsulta: control.cnpjConsulta,
          mensagem: this.toErrorMessage(error)
        });
        failureDetails.push({
          kind: 'controle',
          status: 'falha',
          clientId: control.clienteId,
          estabelecimentoId: control.estabelecimentoId,
          ambiente: control.ambiente,
          cnpjConsulta: control.cnpjConsulta,
          mensagem: this.toErrorMessage(error)
        });
        await this.prisma.nfeSyncControle.update({
          where: { id: control.id },
          data: {
            status: NfeSyncStatus.erro_api,
            ultimaExecucao: new Date(),
            ultimaMensagem: `Falha na importacao via banco Dominio: ${this.toErrorMessage(error)}`
          }
        });
      }
    }

    return {
      processed: controls.length,
      documentsSaved,
      failures,
      executionDetails,
      failureDetails
    };
  }

  private async runNowViaDominioConsultaChave(params: {
    clienteId?: string;
    ambiente?: NfeAmbiente;
    estabelecimentoId?: string;
    limitControles?: number;
    dataEmissaoInicio?: string;
    scanFullHistory?: boolean;
  }): Promise<NfeSyncRunResult> {
    const loadedControls = await this.prisma.nfeSyncControle.findMany({
      where: {
        cliente: {
          ativo: true,
          nfeHabilitado: true
        },
        status: {
          in: [NfeSyncStatus.ativo, NfeSyncStatus.erro_api]
        },
        ...(params.clienteId ? { clienteId: params.clienteId } : {}),
        ...(params.ambiente ? { ambiente: params.ambiente } : {}),
        ...(params.estabelecimentoId ? { estabelecimentoId: params.estabelecimentoId } : {})
      },
      orderBy: { updatedAt: 'asc' },
    });
    const controls = loadedControls.filter((control) => this.isCnpj(control.cnpjConsulta)).slice(0, params.limitControles ?? 10);

    let documentsSaved = 0;
    let failures = 0;
    const executionDetails: NfeSyncRunFailureDetail[] = [];
    const failureDetails: NfeSyncRunFailureDetail[] = [];
    const limitPorControle = this.parsePositiveNumberEnv('NFE_DOMINIO_IMPORT_LIMIT_PER_RUN', 500);
    const executionLabel = params.scanFullHistory
      ? 'Consulta retroativa manual por chave via catalogo Dominio'
      : 'Consulta por chave via catalogo Dominio';

    for (const control of controls) {
      try {
        const establishment = await this.getEstablishmentOrThrow(control.estabelecimentoId, control.clienteId);
        const certificate = await this.findActiveCertificateOrThrow(
          control.clienteId,
          control.estabelecimentoId,
          control.cnpjConsulta
        );
        const cUfAutor = this.resolveCUfAutorFromEstablishment(establishment);
        const savedCursor = this.toSafeCatalogoCursor(control.ultimoNsuConsultado);
        const entries = await this.loadDominioCatalogForKeyDownload({
          clienteId: control.clienteId,
          estabelecimentoId: control.estabelecimentoId,
          limit: limitPorControle,
          dataEmissaoInicio: params.dataEmissaoInicio ?? NfeService.DOMINIO_CHAVE_DATA_EMISSAO_INICIO,
          catalogoIdMinExclusive: savedCursor,
          scanFullHistory: params.scanFullHistory,
          sortDirection: 'asc'
        });

        let cursorAtualizadoAte = savedCursor;
        let maxCatalogoEncontrado = this.toSafeCatalogoCursor(control.maxNsu);
        let controlFailures = 0;
        let controlSaved = 0;
        let travarCursor = false;
        const shouldAdvanceSavedCursor = !params.scanFullHistory;

        for (const entry of entries) {
          maxCatalogoEncontrado = Math.max(maxCatalogoEncontrado, entry.catalogoId);
          const chaveAcesso = this.normalizeChaveAcesso(entry.chaveAcesso);
          const modelo = this.extractModeloFromChave(chaveAcesso);
          const documentLabel = modelo === '57' ? 'CT-e' : 'NF-e';

          if (!chaveAcesso) {
            if (!travarCursor && shouldAdvanceSavedCursor) {
              cursorAtualizadoAte = entry.catalogoId;
            }
            executionDetails.push({
              kind: 'documento',
              status: 'ignorado_chave_invalida',
              clientId: control.clienteId,
              estabelecimentoId: control.estabelecimentoId,
              ambiente: control.ambiente,
              cnpjConsulta: control.cnpjConsulta,
              catalogoId: entry.catalogoId,
              chaveAcesso: undefined,
              modelo: undefined,
              mensagem: 'Catalogo Dominio sem chave de acesso valida para consulta externa'
            });
            continue;
          }

          const existing = await this.prisma.nfeDocumento.findUnique({
            where: {
              ambiente_chaveAcesso: {
                ambiente: control.ambiente,
                chaveAcesso
              }
            },
            select: {
              xmlCompletoDisponivel: true,
              resumoDisponivel: true,
              modelo: true,
              schemaDoc: true
            }
          });

          if (this.shouldSkipDownloadByKeyForExistingDocument(existing, modelo)) {
            if (!travarCursor && shouldAdvanceSavedCursor) {
              cursorAtualizadoAte = entry.catalogoId;
            }
            executionDetails.push({
              kind: 'documento',
              status: 'ignorado_ja_completo',
              clientId: control.clienteId,
              estabelecimentoId: control.estabelecimentoId,
              ambiente: control.ambiente,
              cnpjConsulta: control.cnpjConsulta,
              catalogoId: entry.catalogoId,
              chaveAcesso,
              modelo,
              mensagem: `Chave ignorada porque o ${documentLabel} ja possui XML completo armazenado`
            });
            continue;
          }

          if (modelo === '57') {
            let result;
            try {
              result = await this.cteService.consultarChaveInternal({
                clienteId: control.clienteId,
                estabelecimentoId: control.estabelecimentoId,
                chaveAcesso,
                ambiente: control.ambiente,
                persistir: true,
                tentarEventos: true,
                fallbackDataEmissao: entry.dataEmissao
              });
            } catch (error) {
              controlFailures += 1;
              travarCursor = true;
              const detail: NfeSyncRunFailureDetail = {
                kind: 'documento',
                status: 'falha',
                clientId: control.clienteId,
                estabelecimentoId: control.estabelecimentoId,
                ambiente: control.ambiente,
                cnpjConsulta: control.cnpjConsulta,
                catalogoId: entry.catalogoId,
                chaveAcesso,
                modelo,
                mensagem: this.toErrorMessage(error)
              };
              executionDetails.push(detail);
              failureDetails.push(detail);
              continue;
            }

            if (result.statusCode !== 200) {
              controlFailures += 1;
              travarCursor = true;
              const detail: NfeSyncRunFailureDetail = {
                kind: 'documento',
                status: 'falha',
                clientId: control.clienteId,
                estabelecimentoId: control.estabelecimentoId,
                ambiente: control.ambiente,
                cnpjConsulta: control.cnpjConsulta,
                catalogoId: entry.catalogoId,
                chaveAcesso,
                modelo,
                mensagem: result.xMotivo ?? `Falha na consulta por chave do CT-e. HTTP ${result.statusCode}.`
              };
              executionDetails.push(detail);
              failureDetails.push(detail);
              continue;
            }

            if (!result.consultaValida) {
              controlFailures += 1;
              travarCursor = true;
              const cStat = String(result.cStat || '').trim();
              const detail: NfeSyncRunFailureDetail = {
                kind: 'documento',
                status: 'falha',
                clientId: control.clienteId,
                estabelecimentoId: control.estabelecimentoId,
                ambiente: control.ambiente,
                cnpjConsulta: control.cnpjConsulta,
                catalogoId: entry.catalogoId,
                chaveAcesso,
                modelo,
                mensagem: `Consulta por chave retornou cStat ${cStat || 'desconhecido'}: ${result.xMotivo || 'Sem xMotivo.'}`
              };
              executionDetails.push(detail);
              failureDetails.push(detail);
              continue;
            }

            if (result.documentosEncontrados === 0 && result.eventosEncontrados === 0) {
              if (!travarCursor && shouldAdvanceSavedCursor) {
                cursorAtualizadoAte = entry.catalogoId;
              }
              executionDetails.push({
                kind: 'documento',
                status: 'ignorado_xml_nao_fiscal',
                clientId: control.clienteId,
                estabelecimentoId: control.estabelecimentoId,
                ambiente: control.ambiente,
                cnpjConsulta: control.cnpjConsulta,
                catalogoId: entry.catalogoId,
                chaveAcesso,
                modelo,
                mensagem: result.xMotivo || 'Consulta por chave sem documentos retornados'
              });
              continue;
            }

            documentsSaved += result.documentosPersistidos;
            controlSaved += result.documentosPersistidos;
            if (!travarCursor && shouldAdvanceSavedCursor) {
              cursorAtualizadoAte = entry.catalogoId;
            }
            executionDetails.push({
              kind: 'documento',
              status: 'persistido',
              clientId: control.clienteId,
              estabelecimentoId: control.estabelecimentoId,
              ambiente: control.ambiente,
              cnpjConsulta: control.cnpjConsulta,
              catalogoId: entry.catalogoId,
              chaveAcesso,
              modelo,
              mensagem:
                result.documentosPersistidos === 1
                  ? 'CT-e consultado por chave e persistido com sucesso'
                  : `CT-e consultado por chave e persistido com ${result.documentosPersistidos} documento(s)`
            });
            continue;
          }

          const result = await this.consultarPorChaveComLimiteOficial({
            cnpjConsulta: control.cnpjConsulta,
            cUfAutor,
            chaveAcesso,
            ambiente: control.ambiente,
            certificateId: certificate.id
          });

          if (result.statusCode !== 200) {
            controlFailures += 1;
            travarCursor = true;
            const detail: NfeSyncRunFailureDetail = {
              kind: 'documento',
              status: 'falha',
              clientId: control.clienteId,
              estabelecimentoId: control.estabelecimentoId,
              ambiente: control.ambiente,
              cnpjConsulta: control.cnpjConsulta,
              catalogoId: entry.catalogoId,
              chaveAcesso,
              modelo,
              mensagem: result.xMotivo ?? `Falha na consulta por chave da NF-e. HTTP ${result.statusCode}.`
            };
            executionDetails.push(detail);
            failureDetails.push(detail);
            continue;
          }

          const cStat = String(result.cStat || '').trim();
          if (!['137', '138'].includes(cStat)) {
            controlFailures += 1;
            travarCursor = true;
            const detail: NfeSyncRunFailureDetail = {
              kind: 'documento',
              status: 'falha',
              clientId: control.clienteId,
              estabelecimentoId: control.estabelecimentoId,
              ambiente: control.ambiente,
              cnpjConsulta: control.cnpjConsulta,
              catalogoId: entry.catalogoId,
              chaveAcesso,
              modelo,
              mensagem: `Consulta por chave retornou cStat ${cStat || 'desconhecido'}: ${result.xMotivo || 'Sem xMotivo.'}`
            };
            executionDetails.push(detail);
            failureDetails.push(detail);
            continue;
          }

          if (result.documents.length === 0) {
            if (!travarCursor && shouldAdvanceSavedCursor) {
              cursorAtualizadoAte = entry.catalogoId;
            }
            executionDetails.push({
              kind: 'documento',
              status: 'ignorado_xml_nao_fiscal',
              clientId: control.clienteId,
              estabelecimentoId: control.estabelecimentoId,
              ambiente: control.ambiente,
              cnpjConsulta: control.cnpjConsulta,
              catalogoId: entry.catalogoId,
              chaveAcesso,
              modelo,
              mensagem: result.xMotivo || 'Consulta por chave sem documentos retornados'
            });
            continue;
          }

          try {
            let persistedForKey = 0;
            for (const document of result.documents) {
              await this.persistDocument({
                clienteId: control.clienteId,
                estabelecimentoId: control.estabelecimentoId,
                ambiente: control.ambiente,
                cnpjConsulta: control.cnpjConsulta,
                document,
                origem: NfeDocumentoOrigem.distribuicao_nsu
              });
              persistedForKey += 1;
            }

            documentsSaved += persistedForKey;
            controlSaved += persistedForKey;
            if (!travarCursor && shouldAdvanceSavedCursor) {
              cursorAtualizadoAte = entry.catalogoId;
            }
            executionDetails.push({
              kind: 'documento',
              status: 'persistido',
              clientId: control.clienteId,
              estabelecimentoId: control.estabelecimentoId,
              ambiente: control.ambiente,
              cnpjConsulta: control.cnpjConsulta,
              catalogoId: entry.catalogoId,
              chaveAcesso,
              numeroNfe: this.extractPrimaryNumeroNfe(result.documents),
              serie: this.extractPrimarySerie(result.documents),
              modelo,
              mensagem:
                persistedForKey === 1
                  ? 'NF-e consultada por chave e persistida com sucesso'
                  : `NF-e consultada por chave e persistida com ${persistedForKey} documento(s)`
            });
          } catch (error) {
            controlFailures += 1;
            travarCursor = true;
            const detail: NfeSyncRunFailureDetail = {
              kind: 'documento',
              status: 'falha',
              clientId: control.clienteId,
              estabelecimentoId: control.estabelecimentoId,
              ambiente: control.ambiente,
              cnpjConsulta: control.cnpjConsulta,
              catalogoId: entry.catalogoId,
              chaveAcesso,
              numeroNfe: this.extractPrimaryNumeroNfe(result.documents),
              serie: this.extractPrimarySerie(result.documents),
              modelo,
              mensagem: this.toErrorMessage(error)
            };
            executionDetails.push(detail);
            failureDetails.push(detail);
          }
        }

        failures += controlFailures;
        await this.prisma.nfeSyncControle.update({
          where: { id: control.id },
          data: {
            status: controlFailures > 0 ? NfeSyncStatus.erro_api : NfeSyncStatus.ativo,
            ultimoNsuConsultado: shouldAdvanceSavedCursor ? BigInt(cursorAtualizadoAte) : control.ultimoNsuConsultado,
            ultimoNsuDistribuido: shouldAdvanceSavedCursor ? BigInt(cursorAtualizadoAte) : control.ultimoNsuDistribuido,
            maxNsu: shouldAdvanceSavedCursor ? BigInt(maxCatalogoEncontrado) : control.maxNsu,
            ultimaExecucao: new Date(),
            ultimaMensagem:
              controlFailures > 0
                ? `${executionLabel} executada com ${controlFailures} falha(s)`
                : controlSaved > 0
                  ? `${executionLabel} salvou ${controlSaved} documento(s)`
                  : `${executionLabel} sem novos documentos`,
            totalDocumentosBaixados: {
              increment: controlSaved
            }
          }
        });
      } catch (error) {
        failures += 1;
        const detail: NfeSyncRunFailureDetail = {
          kind: 'controle',
          status: 'falha',
          clientId: control.clienteId,
          estabelecimentoId: control.estabelecimentoId,
          ambiente: control.ambiente,
          cnpjConsulta: control.cnpjConsulta,
          mensagem: this.toErrorMessage(error)
        };
        executionDetails.push(detail);
        failureDetails.push(detail);
        await this.prisma.nfeSyncControle.update({
          where: { id: control.id },
          data: {
            status: NfeSyncStatus.erro_api,
            ultimaExecucao: new Date(),
            ultimaMensagem: `Falha na ${executionLabel.toLowerCase()}: ${this.toErrorMessage(error)}`
          }
        });
      }
    }

    return {
      processed: controls.length,
      documentsSaved,
      failures,
      executionDetails,
      failureDetails
    };
  }

  private async previewDownloadByKeyInternal(params: {
    clienteId?: string;
    ambiente?: NfeAmbiente;
    estabelecimentoId?: string;
    limitControles?: number;
    dataEmissaoInicio?: string;
    scanFullHistory?: boolean;
  }): Promise<NfeDownloadByKeyPreviewResult> {
    const loadedControls = await this.prisma.nfeSyncControle.findMany({
      where: {
        cliente: {
          ativo: true,
          nfeHabilitado: true
        },
        status: {
          in: [NfeSyncStatus.ativo, NfeSyncStatus.erro_api]
        },
        ...(params.clienteId ? { clienteId: params.clienteId } : {}),
        ...(params.ambiente ? { ambiente: params.ambiente } : {}),
        ...(params.estabelecimentoId ? { estabelecimentoId: params.estabelecimentoId } : {})
      },
      orderBy: { updatedAt: 'asc' },
    });
    const controls = loadedControls.filter((control) => this.isCnpj(control.cnpjConsulta)).slice(0, params.limitControles ?? 10);

    const rows: NfeDownloadByKeyPreviewRow[] = [];
    let failures = 0;
    const limitPorControle = this.parsePositiveNumberEnv('NFE_DOMINIO_IMPORT_LIMIT_PER_RUN', 500);

    for (const control of controls) {
      try {
        const establishment = await this.getEstablishmentOrThrow(control.estabelecimentoId, control.clienteId);
        await this.findActiveCertificateOrThrow(control.clienteId, control.estabelecimentoId, control.cnpjConsulta);

        const entries = await this.loadDominioCatalogForKeyDownload({
          clienteId: control.clienteId,
          estabelecimentoId: establishment.id,
          limit: limitPorControle,
          dataEmissaoInicio: params.dataEmissaoInicio ?? NfeService.DOMINIO_CHAVE_DATA_EMISSAO_INICIO,
          catalogoIdMinExclusive: this.toSafeCatalogoCursor(control.ultimoNsuConsultado),
          scanFullHistory: params.scanFullHistory,
          sortDirection: 'asc'
        });

        for (const entry of entries) {
          const chaveAcesso = this.normalizeChaveAcesso(entry.chaveAcesso);
          if (!chaveAcesso) {
            continue;
          }

          const existing = await this.prisma.nfeDocumento.findUnique({
            where: {
              ambiente_chaveAcesso: {
                ambiente: control.ambiente,
                chaveAcesso
              }
            },
            select: {
              xmlCompletoDisponivel: true,
              resumoDisponivel: true,
              modelo: true,
              schemaDoc: true
            }
          });

          if (this.shouldSkipDownloadByKeyForExistingDocument(existing, this.extractModeloFromChave(chaveAcesso))) {
            continue;
          }

          rows.push({
            kind: 'documento',
            clientId: control.clienteId,
            estabelecimentoId: control.estabelecimentoId,
            ambiente: control.ambiente,
            cnpjConsulta: control.cnpjConsulta,
            catalogoId: entry.catalogoId,
            chaveAcesso,
            modelo: this.extractModeloFromChave(chaveAcesso),
            mensagem: 'Chave localizada no catalogo Dominio e pronta para download oficial'
          });
        }
      } catch (error) {
        failures += 1;
        rows.push({
          kind: 'controle',
          clientId: control.clienteId,
          estabelecimentoId: control.estabelecimentoId,
          ambiente: control.ambiente,
          cnpjConsulta: control.cnpjConsulta,
          mensagem: this.toErrorMessage(error)
        });
      }
    }

    return {
      processed: controls.length,
      pendingDownloads: rows.filter((row) => row.kind === 'documento').length,
      failures,
      rows
    };
  }

  private async runNowInternal(params: {
    clienteId?: string;
    ambiente?: NfeAmbiente;
    estabelecimentoId?: string;
    cnpjConsulta?: string;
    certificateId?: string;
    limitControles?: number;
    onlyCpf?: boolean;
  }): Promise<NfeSyncRunResult> {
    const loadedControls = await this.prisma.nfeSyncControle.findMany({
      where: {
        cliente: {
          ativo: true,
          nfeHabilitado: true
        },
        status: {
          in: [NfeSyncStatus.ativo, NfeSyncStatus.erro_api]
        },
        ...(params.clienteId ? { clienteId: params.clienteId } : {}),
        ...(params.ambiente ? { ambiente: params.ambiente } : {}),
        ...(params.estabelecimentoId ? { estabelecimentoId: params.estabelecimentoId } : {}),
        ...(params.cnpjConsulta ? { cnpjConsulta: params.cnpjConsulta } : {})
      },
      orderBy: { updatedAt: 'asc' },
      ...(params.onlyCpf ? {} : { take: params.limitControles ?? 10 })
    });
    const cpfControls = params.onlyCpf ? loadedControls.filter((control) => this.isCpf(control.cnpjConsulta)) : loadedControls;
    const controls = params.onlyCpf && params.limitControles === undefined
      ? cpfControls
      : cpfControls.slice(0, params.limitControles ?? 10);
    let documentsSaved = 0;
    let failures = 0;
    const executionDetails: NfeSyncRunFailureDetail[] = [];
    const failureDetails: NfeSyncRunFailureDetail[] = [];
    const sefazDiagnostics: SefazDfeRunDiagnostic[] = [];
    const cooldownsRegisteredThisRun = new Map<string, Date>();
    const cpfActorsQueriedThisRun = new Set<string>();

    for (const control of controls) {
      const actorKey = this.getSefazActorKey(control.cnpjConsulta, control.ambiente);
      if (this.isSefazDiagnosticModeActiveForControl(control)) {
        executionDetails.push({
          kind: 'controle',
          status: 'persistido',
          clientId: control.clienteId,
          estabelecimentoId: control.estabelecimentoId,
          ambiente: control.ambiente,
          cnpjConsulta: control.cnpjConsulta,
          mensagem: 'Consulta automatica suspensa durante o modo de diagnostico manual deste estabelecimento.'
        });
        continue;
      }
      const historicalBackfill = this.parseSefazCpfHistoricalBackfill(control.ultimaMensagem);
      if (historicalBackfill) {
        executionDetails.push({
          kind: 'controle',
          status: 'persistido',
          clientId: control.clienteId,
          estabelecimentoId: control.estabelecimentoId,
          ambiente: control.ambiente,
          cnpjConsulta: control.cnpjConsulta,
          mensagem: `Sincronizacao automatica pausada enquanto a recuperacao historica por NSU estiver em andamento. Proximo NSU historico: ${historicalBackfill.nextNsu.toString()}.`
        });
        continue;
      }
      const cooldownUntil = cooldownsRegisteredThisRun.get(actorKey) ?? this.getSefazDfeCooldownUntil(control);
      if (cooldownUntil) {
        executionDetails.push({
          kind: 'controle',
          status: 'persistido',
          clientId: control.clienteId,
          estabelecimentoId: control.estabelecimentoId,
          ambiente: control.ambiente,
          cnpjConsulta: control.cnpjConsulta,
          mensagem: this.describeSefazDfeCooldown(cooldownUntil)
        });
        continue;
      }
      if (this.isCpf(control.cnpjConsulta) && cpfActorsQueriedThisRun.has(actorKey)) {
        executionDetails.push({
          kind: 'controle',
          status: 'persistido',
          clientId: control.clienteId,
          estabelecimentoId: control.estabelecimentoId,
          ambiente: control.ambiente,
          cnpjConsulta: control.cnpjConsulta,
          mensagem: 'Consulta SEFAZ CPF ignorada porque o mesmo CPF/ambiente ja foi consultado neste ciclo.'
        });
        continue;
      }
      if (!this.acquireSefazActorQuery(actorKey)) {
        executionDetails.push({
          kind: 'controle',
          status: 'persistido',
          clientId: control.clienteId,
          estabelecimentoId: control.estabelecimentoId,
          ambiente: control.ambiente,
          cnpjConsulta: control.cnpjConsulta,
          mensagem: 'Consulta SEFAZ ignorada porque ja existe outra consulta para este CPF e ambiente em andamento.'
        });
        continue;
      }

      if (this.isCpf(control.cnpjConsulta)) {
        cpfActorsQueriedThisRun.add(actorKey);
      }
      let sefazDiagnostic: SefazDfeRunDiagnostic | null = null;
      let isPersistingDocument = false;
      try {
        const establishment = await this.getEstablishmentOrThrow(control.estabelecimentoId, control.clienteId);
        const certificate = await this.findActiveCertificateOrThrow(
          control.clienteId,
          control.estabelecimentoId,
          control.cnpjConsulta,
          params.certificateId
        );
        const cUfAutor = this.resolveCUfAutorFromEstablishment(establishment);
        const result = await this.distribuicaoClient.distribuirPorNsu({
          cnpjConsulta: control.cnpjConsulta,
          cUfAutor,
          ultNsu: control.ultimoNsuConsultado,
          ambiente: control.ambiente,
          certificateId: certificate.id
        });
        const cStat = String(result.cStat || '').trim();
        sefazDiagnostic = this.createSefazDfeRunDiagnostic(control, result);

        if (result.statusCode === 200 && cStat === '137') {
          const registeredCooldownUntil = await this.registerSefazDfeCooldown(control, cStat, result.xMotivo);
          cooldownsRegisteredThisRun.set(actorKey, registeredCooldownUntil);
          executionDetails.push({
            kind: 'controle',
            status: 'persistido',
            clientId: control.clienteId,
            estabelecimentoId: control.estabelecimentoId,
            ambiente: control.ambiente,
            cnpjConsulta: control.cnpjConsulta,
            mensagem: `Sem novos documentos. ${this.describeSefazDfeCooldown(registeredCooldownUntil)}`
          });
          continue;
        }

        if (result.statusCode !== 200 || cStat !== '138') {
          const message =
            result.xMotivo ??
            (cStat ? `Distribuicao NF-e retornou cStat ${cStat}.` : `Falha na distribuicao NF-e. HTTP ${result.statusCode}.`);
          let registeredCooldownUntil: Date | null = null;
          if (cStat === '656') {
            registeredCooldownUntil = await this.registerSefazDfeCooldown(control, cStat, result.xMotivo);
            cooldownsRegisteredThisRun.set(actorKey, registeredCooldownUntil);
          } else {
            await this.prisma.nfeSyncControle.update({
              where: { id: control.id },
              data: {
                status: NfeSyncStatus.erro_api,
                ultimaExecucao: new Date(),
                ultimaMensagem: message
              }
            });
          }

          const failureDetail: NfeSyncRunFailureDetail = {
            kind: 'controle',
            status: 'falha',
            clientId: control.clienteId,
            estabelecimentoId: control.estabelecimentoId,
            ambiente: control.ambiente,
            cnpjConsulta: control.cnpjConsulta,
            mensagem: registeredCooldownUntil
              ? `${message} ${this.describeSefazDfeCooldown(registeredCooldownUntil)}`
              : message
          };
          failures += 1;
          executionDetails.push(failureDetail);
          failureDetails.push(failureDetail);
          continue;
        }

        const extraction = result.documentExtraction;
        const extractionIncomplete = Boolean(extraction && (
          extraction.discardedCount > 0 || extraction.docZipCount !== result.documents.length || extraction.docZipCount === 0
        ));
        if (extractionIncomplete) {
          const message = `Extracao SEFAZ incompleta: ${extraction!.discardedCount} docZip descartado(s); cursor NSU preservado.`;
          if (sefazDiagnostic) {
            sefazDiagnostic.failureStage = 'docZip_decode';
            sefazDiagnostic.documentsFailed = extraction!.discardedCount;
          }
          await this.prisma.nfeSyncControle.update({
            where: { id: control.id },
            data: { status: NfeSyncStatus.erro_api, ultimaExecucao: new Date(), ultimaMensagem: message }
          });
          const failureDetail: NfeSyncRunFailureDetail = {
            kind: 'controle', status: 'falha', clientId: control.clienteId,
            estabelecimentoId: control.estabelecimentoId, ambiente: control.ambiente,
            cnpjConsulta: control.cnpjConsulta, mensagem: message
          };
          failures += 1;
          executionDetails.push(failureDetail);
          failureDetails.push(failureDetail);
          continue;
        }

        let highestDocumentNsu = control.ultimoNsuDistribuido;
        for (const document of result.documents) {
          if (sefazDiagnostic) {
            sefazDiagnostic.documentsAttempted += 1;
            sefazDiagnostic.documentsNotAttempted = Math.max(
              0,
              sefazDiagnostic.documentsDecoded - sefazDiagnostic.documentsAttempted
            );
          }
          isPersistingDocument = true;
          const persisted = await this.persistDocument({
            clienteId: control.clienteId,
            estabelecimentoId: control.estabelecimentoId,
            ambiente: control.ambiente,
            cnpjConsulta: control.cnpjConsulta,
            document,
            origem: NfeDocumentoOrigem.distribuicao_nsu
          });
          isPersistingDocument = false;
          documentsSaved += 1;
          if (sefazDiagnostic) {
            sefazDiagnostic.documentsProcessed += 1;
            this.incrementPersistenceDiagnostic(sefazDiagnostic, persisted.persistenceAction);
          }
          if (document.nsu && document.nsu > highestDocumentNsu) {
            highestDocumentNsu = document.nsu;
          }
        }

        if (result.ultNsu <= control.ultimoNsuConsultado) {
          const message = `Consulta SEFAZ sem avancar o NSU ${control.ultimoNsuConsultado.toString()}: ultNSU retornado ${result.ultNsu.toString()}.`;
          const registeredCooldownUntil = await this.registerSefazDfeCooldown(control, 'sem_avanco', message);
          cooldownsRegisteredThisRun.set(actorKey, registeredCooldownUntil);
          const failureMessage = `${message} ${this.describeSefazDfeCooldown(registeredCooldownUntil)}`;
          const failureDetail: NfeSyncRunFailureDetail = {
            kind: 'controle',
            status: 'falha',
            clientId: control.clienteId,
            estabelecimentoId: control.estabelecimentoId,
            ambiente: control.ambiente,
            cnpjConsulta: control.cnpjConsulta,
            mensagem: failureMessage
          };
          failures += 1;
          executionDetails.push(failureDetail);
          failureDetails.push(failureDetail);
          continue;
        }

        await this.prisma.nfeSyncControle.update({
          where: { id: control.id },
          data: {
            status: NfeSyncStatus.ativo,
            ultimoNsuConsultado: result.ultNsu,
            ultimoNsuDistribuido: highestDocumentNsu,
            maxNsu: result.maxNsu,
            ultimaExecucao: new Date(),
            ultimaMensagem: result.xMotivo ?? 'Distribuicao NF-e executada com sucesso',
            totalDocumentosBaixados: {
              increment: result.documents.length
            }
          }
        });
      } catch (error) {
        const message = `Falha ao consultar SEFAZ: ${this.toErrorMessage(error)}`;
        if (!sefazDiagnostic) {
          sefazDiagnostic = this.createSefazDfeFailureDiagnostic(control);
        }
        if (isPersistingDocument) {
          sefazDiagnostic.documentsFailed += 1;
          sefazDiagnostic.failureStage = 'document_parse_or_persist';
          sefazDiagnostic.documentsNotAttempted = Math.max(
            0,
            sefazDiagnostic.documentsDecoded - sefazDiagnostic.documentsAttempted
          );
        } else if (sefazDiagnostic.cStat !== null) {
          sefazDiagnostic.failureStage = 'cursor_update';
        } else {
          sefazDiagnostic.failureStage = 'before_response';
        }
        await this.prisma.nfeSyncControle.update({
          where: { id: control.id },
          data: {
            status: NfeSyncStatus.erro_api,
            ultimaExecucao: new Date(),
            ultimaMensagem: message
          }
        });
        const failureDetail: NfeSyncRunFailureDetail = {
          kind: 'controle',
          status: 'falha',
          clientId: control.clienteId,
          estabelecimentoId: control.estabelecimentoId,
          ambiente: control.ambiente,
          cnpjConsulta: control.cnpjConsulta,
          mensagem: message
        };
        failures += 1;
        executionDetails.push(failureDetail);
        failureDetails.push(failureDetail);
      } finally {
        if (sefazDiagnostic) {
          if (sefazDiagnostic.failureStage && sefazDiagnostic.failureStage !== 'sefaz_response') {
            sefazDiagnostic.processingResult = 'falha';
          }
          sefazDiagnostics.push(sefazDiagnostic);
          this.logSefazDfeRunDiagnostic(sefazDiagnostic);
        }
        this.releaseSefazActorQuery(actorKey);
      }
    }

    return {
      processed: controls.length,
      documentsSaved,
      documentsNew: sefazDiagnostics.reduce((sum, diagnostic) => sum + diagnostic.documentsNew, 0),
      documentsUpdated: sefazDiagnostics.reduce((sum, diagnostic) => sum + diagnostic.documentsUpdated, 0),
      documentsDuplicates: sefazDiagnostics.reduce((sum, diagnostic) => sum + diagnostic.documentsDuplicates, 0),
      failures,
      executionDetails,
      failureDetails,
      ...(sefazDiagnostics.length ? { sefazDiagnostics } : {})
    };
  }

  private createSefazDfeRunDiagnostic(
    control: Pick<NfeSyncControle, 'id' | 'estabelecimentoId' | 'cnpjConsulta' | 'ambiente'>,
    result: NfeDistribuicaoResult
  ): SefazDfeRunDiagnostic {
    return {
      controlId: control.id,
      estabelecimentoId: control.estabelecimentoId,
      method: 'distNSU',
      clientMode: process.env.NFE_DISTRIBUICAO_CLIENT_MODE === 'real' ? 'real' : 'mock',
      actorType: this.isCpf(control.cnpjConsulta) ? 'CPF' : 'CNPJ',
      ambiente: control.ambiente,
      httpStatus: Number.isFinite(result.statusCode) ? result.statusCode : null,
      cStat: String(result.cStat || '').trim() || null,
      xMotivo: this.sanitizeSefazDiagnosticText(result.xMotivo),
      ultNsu: result.ultNsu?.toString() ?? null,
      maxNsu: result.maxNsu?.toString() ?? null,
      documentsReceived: result.documentExtraction?.docZipCount ?? result.documents.length,
      documentsDecoded: result.documents.length,
      docZipDiscarded: result.documentExtraction?.discardedCount ?? 0,
      schemaCounts: this.sanitizeSefazSchemaCounts(
        result.documentExtraction?.schemaCounts ?? this.countSefazDocumentSchemas(result.documents)
      ),
      documentsFiltered: 0,
      documentsAttempted: 0,
      documentsProcessed: 0,
      documentsNew: 0,
      documentsUpdated: 0,
      documentsDuplicates: 0,
      documentsFailed: 0,
      documentsNotAttempted: result.documents.length,
      processingResult: result.documentExtraction?.discardedCount
        ? 'falha'
        : result.statusCode !== 200
          ? 'falha'
          : String(result.cStat || '').trim() === '137'
            ? 'sem_documentos'
            : String(result.cStat || '').trim() === '656'
              ? 'aguardando_sefaz'
              : String(result.cStat || '').trim() === '138'
                ? 'concluido'
                : 'falha',
      failureStage: result.documentExtraction?.discardedCount
        ? 'docZip_decode'
        : result.statusCode !== 200 || !['137', '138'].includes(String(result.cStat || '').trim())
          ? 'sefaz_response'
          : null
    };
  }

  private createSefazDfeFailureDiagnostic(
    control: Pick<NfeSyncControle, 'id' | 'estabelecimentoId' | 'cnpjConsulta' | 'ambiente'>
  ): SefazDfeRunDiagnostic {
    return {
      controlId: control.id,
      estabelecimentoId: control.estabelecimentoId,
      method: 'distNSU',
      clientMode: process.env.NFE_DISTRIBUICAO_CLIENT_MODE === 'real' ? 'real' : 'mock',
      actorType: this.isCpf(control.cnpjConsulta) ? 'CPF' : 'CNPJ',
      ambiente: control.ambiente,
      httpStatus: null,
      cStat: null,
      xMotivo: null,
      ultNsu: null,
      maxNsu: null,
      documentsReceived: 0,
      documentsDecoded: 0,
      docZipDiscarded: 0,
      schemaCounts: {},
      documentsFiltered: 0,
      documentsAttempted: 0,
      documentsProcessed: 0,
      documentsNew: 0,
      documentsUpdated: 0,
      documentsDuplicates: 0,
      documentsFailed: 0,
      documentsNotAttempted: 0,
      processingResult: 'falha',
      failureStage: 'before_response'
    };
  }

  private incrementPersistenceDiagnostic(
    diagnostic: SefazDfeRunDiagnostic,
    action?: 'novo' | 'atualizado' | 'duplicado'
  ): void {
    if (action === 'novo') diagnostic.documentsNew += 1;
    else if (action === 'atualizado') diagnostic.documentsUpdated += 1;
    else if (action === 'duplicado') diagnostic.documentsDuplicates += 1;
  }

  private countSefazDocumentSchemas(documents: NfeDistribuicaoDocument[]): Record<string, number> {
    return documents.reduce<Record<string, number>>((counts, document) => {
      const schema = String(document.schema || 'sem_schema')
        .slice(0, 80)
        .replace(/[^A-Za-z0-9_.-]/g, '_');
      counts[schema] = (counts[schema] ?? 0) + 1;
      return counts;
    }, {});
  }

  private sanitizeSefazSchemaCounts(schemaCounts: Record<string, number>): Record<string, number> {
    return Object.entries(schemaCounts).reduce<Record<string, number>>((counts, [schema, count]) => {
      const safeSchema = String(schema || 'sem_schema')
        .slice(0, 80)
        .replace(/[^A-Za-z0-9_.-]/g, '_');
      counts[safeSchema] = (counts[safeSchema] ?? 0) + Number(count || 0);
      return counts;
    }, {});
  }

  private sanitizeSefazDiagnosticText(value?: string | null): string | null {
    if (!value) {
      return null;
    }

    const rawText = String(value);
    if (/-----BEGIN [^-]+-----|<\??xml\b|<[A-Za-z_:][^>]*>/i.test(rawText)) {
      return '[conteudo sensivel ocultado]';
    }

    return rawText
      .replace(/\b\d{44}\b/g, '[chave mascarada]')
      .replace(/\b(?:\d[.\-/\s]?){10}\d\b|\b(?:\d[.\-/\s]?){13}\d\b/g, (documentNumber) => {
        const digits = documentNumber.replace(/\D/g, '');
        return `[${digits.length === 11 ? 'CPF' : 'CNPJ'} mascarado]`;
      })
      .slice(0, 300);
  }

  private logSefazDfeRunDiagnostic(diagnostic: SefazDfeRunDiagnostic): void {
    try {
      const safeDiagnostic = { ...diagnostic };
      delete safeDiagnostic.controlId;
      delete safeDiagnostic.estabelecimentoId;
      this.logger.log(JSON.stringify({ event: 'nfe_distnsu_diagnostic', ...safeDiagnostic }));
    } catch {
      // A falha de logging nao deve alterar o resultado da sincronizacao.
    }
  }

  async consultarNsu(dto: QueryNfeByNsuDto) {
    await this.ensureClient(dto.clienteId);
    const establishment = await this.getEstablishmentOrThrow(dto.estabelecimentoId, dto.clienteId);
    const ambiente = dto.ambiente ?? NfeAmbiente.producao;
    const cnpjConsulta = establishment.cnpj;
    const control = await this.findSefazControlForManualQuery(dto.clienteId, dto.estabelecimentoId, cnpjConsulta, ambiente);
    this.assertSefazManualQueryCooldown(control, 'consNSU');
    const certificate = await this.findActiveCertificateOrThrow(dto.clienteId, dto.estabelecimentoId, cnpjConsulta);
    const cUfAutor = this.resolveCUfAutorFromEstablishment(establishment);
    const actorKey = this.getSefazActorKey(cnpjConsulta, ambiente);
    if (!this.acquireSefazActorQuery(actorKey)) {
      throw new BadRequestException('Ja existe uma consulta para este CPF/CNPJ e ambiente em andamento.');
    }
    try {
      const result = await this.consultarPorNsuComLimiteOficial({
        cnpjConsulta,
        cUfAutor,
        nsu: BigInt(dto.nsu),
        ambiente,
        certificateId: certificate.id
      });
      return this.handleManualConsultaResult({
        clienteId: dto.clienteId,
        estabelecimentoId: dto.estabelecimentoId,
        ambiente,
        cnpjConsulta,
        persistir: dto.persistir !== false,
        result,
        requestedNsu: dto.nsu
      });
    } finally {
      this.releaseSefazActorQuery(actorKey);
    }
  }

  async consultarChave(dto: QueryNfeByChaveDto) {
    await this.ensureClient(dto.clienteId);
    const establishment = await this.getEstablishmentOrThrow(dto.estabelecimentoId, dto.clienteId);
    const ambiente = dto.ambiente ?? NfeAmbiente.producao;
    const cnpjConsulta = establishment.cnpj;
    const control = await this.findSefazControlForManualQuery(dto.clienteId, dto.estabelecimentoId, cnpjConsulta, ambiente);
    this.assertSefazManualQueryCooldown(control, 'consChNFe');
    const certificate = await this.findActiveCertificateOrThrow(dto.clienteId, dto.estabelecimentoId, cnpjConsulta);
    const cUfAutor = this.resolveCUfAutorFromEstablishment(establishment);
    const actorKey = this.getSefazActorKey(cnpjConsulta, ambiente);
    if (!this.acquireSefazActorQuery(actorKey)) {
      throw new BadRequestException('Ja existe uma consulta para este CPF/CNPJ e ambiente em andamento.');
    }
    try {
      const result = await this.consultarPorChaveComLimiteOficial({
        cnpjConsulta,
        cUfAutor,
        chaveAcesso: dto.chaveAcesso,
        ambiente,
        certificateId: certificate.id
      });
      return this.handleManualConsultaResult({
        clienteId: dto.clienteId,
        estabelecimentoId: dto.estabelecimentoId,
        ambiente,
        cnpjConsulta,
        persistir: dto.persistir !== false,
        result,
        requestedChave: dto.chaveAcesso
      });
    } finally {
      this.releaseSefazActorQuery(actorKey);
    }
  }

  async consultarXmlPendente(documentoId: string, clienteId: string, estabelecimentoId: string) {
    const context = await this.nfeManifestacaoService.getManualXmlQueryContext(documentoId, clienteId, estabelecimentoId);
    const leaseId = await this.nfeManifestacaoService.claimManualXmlQuery({
      documentoId,
      clienteId: context.clienteId,
      estabelecimentoId: context.estabelecimentoId,
      ambiente: context.ambiente
    });
    let result: Awaited<ReturnType<NfeService['consultarChave']>>;
    try {
      result = await this.consultarChave({
        clienteId: context.clienteId,
        estabelecimentoId: context.estabelecimentoId,
        ambiente: context.ambiente,
        chaveAcesso: context.chaveAcesso,
        persistir: true
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Falha ao consultar a chave na SEFAZ.';
      await this.nfeManifestacaoService.recordManualXmlQueryResult({
        documentoId,
        clienteId: context.clienteId,
        estabelecimentoId: context.estabelecimentoId,
        ambiente: context.ambiente,
        leaseId,
        status: 'aguardando_sefaz',
        xMotivo: reason,
        resultadoConsulta: 'falha_consulta_manual',
        retryAfterMs: 6 * 60 * 60 * 1000
      });
      await this.nfeManifestacaoService.logAutomaticRecoveryDiagnostic({
        ambiente: context.ambiente,
        actorType: context.actorType,
        httpStatus: null,
        cStat: null,
        xMotivo: reason,
        documentsReceived: 0,
        schemas: [],
        result: 'aguardando_sefaz',
        source: 'manual'
      });
      throw error;
    }

    const persisted = await this.prisma.nfeDocumento.findUnique({
      where: { ambiente_chaveAcesso: { ambiente: context.ambiente, chaveAcesso: context.chaveAcesso } },
      select: { xmlCompletoDisponivel: true }
    });
    const xmlAvailable = persisted?.xmlCompletoDisponivel === true;
    const blocked = result.cStat === '656';
    const retryAfterMs = xmlAvailable ? null : blocked ? 60 * 60 * 1000 : 6 * 60 * 60 * 1000;
    const recoveryStatus = xmlAvailable ? 'xml_disponivel' : blocked ? 'aguardando_sefaz' : 'aguardando_xml';
    const recovery = await this.nfeManifestacaoService.recordManualXmlQueryResult({
      documentoId,
      clienteId: context.clienteId,
      estabelecimentoId: context.estabelecimentoId,
      ambiente: context.ambiente,
      leaseId,
      status: recoveryStatus,
      cStat: result.cStat ?? null,
      xMotivo: result.xMotivo ?? (xmlAvailable ? 'XML completo salvo.' : 'A SEFAZ ainda nao retornou o XML completo.'),
      resultadoConsulta: xmlAvailable ? 'xml_completo' : result.cStat || 'consulta_manual_sem_xml_completo',
      retryAfterMs
    });
    await this.nfeManifestacaoService.logAutomaticRecoveryDiagnostic({
      ambiente: context.ambiente,
      actorType: context.actorType,
      httpStatus: result.statusCode,
      cStat: result.cStat ?? null,
      xMotivo: result.xMotivo ?? null,
      documentsReceived: result.documentosEncontrados,
      schemas: [...new Set(result.documentos.map((document) => document.schema).filter(Boolean))],
      result: recoveryStatus,
      source: 'manual'
    });

    return { ...result, xmlCompletoDisponivel: xmlAvailable, recuperacao: recovery };
  }

  async persistEventDocumentFromExternalSource(params: {
    clienteId: string;
    estabelecimentoId: string;
    ambiente: NfeAmbiente;
    cnpjConsulta?: string;
    document: NfeDistribuicaoDocument;
    origem: NfeDocumentoOrigem;
    tipoRelacaoForcada?: NfeTipoRelacao;
  }) {
    return this.persistDocument(params);
  }

  private async persistDocument(params: {
    clienteId: string;
    estabelecimentoId: string;
    ambiente: NfeAmbiente;
    cnpjConsulta?: string;
    document: NfeDistribuicaoDocument;
    origem: NfeDocumentoOrigem;
    tipoRelacaoForcada?: NfeTipoRelacao;
  }): Promise<NfePersistedDocument> {
    const classifiedXml = this.parser.classify(params.document.xml);
    if (classifiedXml.contentType === 'evento') {
      return this.persistEventDocument(params);
    }
    if (classifiedXml.documentType === 'cte') {
      throw new BadRequestException('XML de CT-e nao pode ser importado no modulo de NF-e');
    }

    const parsed = this.parser.parse(params.document.xml);
    const effectiveAmbiente = this.resolveDocumentoAmbiente(parsed.tpAmb);
    const existing = await this.findExistingDocumentoForPersist(effectiveAmbiente, parsed.chaveAcesso);

    const cnpjConsulta = this.normalizeCnpj(params.cnpjConsulta);
    const tipoRelacao =
      params.tipoRelacaoForcada ??
      this.resolveTipoRelacao(cnpjConsulta, parsed) ??
      existing?.tipoRelacao ??
      null;

    const dataReferencia = parsed.dataEmissao ?? parsed.dataAutorizacao ?? new Date();
    const year = dataReferencia.getUTCFullYear();
    const month = String(dataReferencia.getUTCMonth() + 1).padStart(2, '0');
    const cnpjPasta = parsed.cnpjEmitente ?? parsed.cnpjDestinatario ?? cnpjConsulta ?? 'sem-cnpj';
    const storagePrefix = `nfe/${effectiveAmbiente}/${cnpjPasta}/${year}/${month}`;
    const fileName = `${parsed.chaveAcesso}.xml`;
    const isFull = parsed.contentType === 'completo';
    const storageKey = `${storagePrefix}/${isFull ? 'xml' : 'resumos'}/${fileName}`;
    await this.storage.putObject(storageKey, params.document.xml);
    const hash = this.parser.getHash(params.document.xml);
    const status = this.resolveDocumentoStatus(parsed.status, existing?.eventos);

    const updateData: Prisma.NfeDocumentoUncheckedUpdateInput = {
      numeroNfe: parsed.numeroNfe,
      serie: parsed.serie,
      modelo: parsed.modelo ?? '55',
      dataEmissao: parsed.dataEmissao,
      dataAutorizacao: parsed.dataAutorizacao,
      status,
      schemaDoc: params.document.schema || parsed.schemaDoc,
      cnpjEmitente:
        parsed.cnpjEmitente ?? (tipoRelacao === NfeTipoRelacao.emitida ? cnpjConsulta : existing?.cnpjEmitente),
      ieEmitente: parsed.ieEmitente ?? existing?.ieEmitente,
      razaoSocialEmitente: parsed.razaoSocialEmitente,
      cnpjDestinatario:
        parsed.cnpjDestinatario ?? (tipoRelacao === NfeTipoRelacao.recebida ? cnpjConsulta : existing?.cnpjDestinatario),
      ieDestinatario: parsed.ieDestinatario ?? existing?.ieDestinatario,
      razaoSocialDestinatario: parsed.razaoSocialDestinatario,
      valorTotal: this.toDecimal(parsed.valorTotal),
      origem: params.origem,
      updatedAt: new Date(),
      ...(isFull
        ? {
            xmlCompletoDisponivel: true,
            xmlCompletoPath: storageKey,
            hashXmlCompleto: hash
          }
        : {
            resumoDisponivel: true,
            xmlResumoPath: storageKey,
            hashResumo: hash
          })
    };

    const createData: Prisma.NfeDocumentoUncheckedCreateInput = {
      clienteId: params.clienteId,
      estabelecimentoId: params.estabelecimentoId,
      ambiente: effectiveAmbiente,
      nsu: params.document.nsu,
      chaveAcesso: parsed.chaveAcesso,
      numeroNfe: parsed.numeroNfe,
      serie: parsed.serie,
      modelo: parsed.modelo ?? '55',
      dataEmissao: parsed.dataEmissao,
      dataAutorizacao: parsed.dataAutorizacao,
      status,
      tipoRelacao,
      schemaDoc: params.document.schema || parsed.schemaDoc,
      resumoDisponivel: !isFull,
      xmlCompletoDisponivel: isFull,
      cnpjEmitente: parsed.cnpjEmitente ?? (tipoRelacao === NfeTipoRelacao.emitida ? cnpjConsulta : undefined),
      ieEmitente: parsed.ieEmitente,
      razaoSocialEmitente: parsed.razaoSocialEmitente,
      cnpjDestinatario:
        parsed.cnpjDestinatario ?? (tipoRelacao === NfeTipoRelacao.recebida ? cnpjConsulta : undefined),
      ieDestinatario: parsed.ieDestinatario,
      razaoSocialDestinatario: parsed.razaoSocialDestinatario,
      valorTotal: this.toDecimal(parsed.valorTotal),
      xmlResumoPath: isFull ? undefined : storageKey,
      xmlCompletoPath: isFull ? storageKey : undefined,
      hashResumo: isFull ? undefined : hash,
      hashXmlCompleto: isFull ? hash : undefined,
      origem: params.origem
    };

    const persisted = await this.prisma.nfeDocumento.upsert({
      where: {
        ambiente_chaveAcesso: {
          ambiente: effectiveAmbiente,
          chaveAcesso: parsed.chaveAcesso
        }
      },
      update: updateData,
      create: createData
    });
    await this.upsertNfeDocumentoVinculo({
      nfeDocumentoId: persisted.id,
      clienteId: params.clienteId,
      estabelecimentoId: params.estabelecimentoId,
      tipoRelacao,
      nsu: params.document.nsu,
      origem: params.origem
    });
    await this.nfeManifestacaoService.observePersistedDocument(persisted.id, params.clienteId, params.estabelecimentoId);
    const previousHash = isFull ? existing?.hashXmlCompleto : existing?.hashResumo;
    const persistenceAction: NonNullable<NfePersistedDocument['persistenceAction']> = !existing ? 'novo' : previousHash === hash ? 'duplicado' : 'atualizado';
    return Object.assign(persisted, { persistenceAction });
  }

  private async persistEventDocument(params: {
    clienteId: string;
    estabelecimentoId: string;
    ambiente: NfeAmbiente;
    cnpjConsulta?: string;
    document: NfeDistribuicaoDocument;
    origem: NfeDocumentoOrigem;
    tipoRelacaoForcada?: NfeTipoRelacao;
  }) {
    const parsedEvent = this.parser.parseEvento(params.document.xml);
    const effectiveAmbiente = this.resolveDocumentoAmbiente(parsedEvent.tpAmb);
    const hash = this.parser.getHash(params.document.xml);
    const dataReferencia = parsedEvent.dataEvento ?? new Date();
    const year = dataReferencia.getUTCFullYear();
    const month = String(dataReferencia.getUTCMonth() + 1).padStart(2, '0');
    const cnpjPasta = parsedEvent.cnpjAutor ?? this.normalizeCnpj(params.cnpjConsulta) ?? 'sem-cnpj';
    const tipoEvento = this.toSafeFileName(parsedEvent.tipoEvento || 'evento');
    const suffix = parsedEvent.numeroSequencial ? `_${this.toSafeFileName(parsedEvent.numeroSequencial)}` : `_${hash.slice(0, 12)}`;
    const storageKey = `nfe/${effectiveAmbiente}/${cnpjPasta}/${year}/${month}/eventos/${parsedEvent.chaveAcesso}_${tipoEvento}${suffix}.xml`;
    await this.storage.putObject(storageKey, params.document.xml);

    const documento = await this.upsertDocumentoForEvento({
      clienteId: params.clienteId,
      estabelecimentoId: params.estabelecimentoId,
      ambiente: effectiveAmbiente,
      cnpjConsulta: params.cnpjConsulta,
      nsu: params.document.nsu,
      parsedEvent,
      origem: params.origem
    });

    await this.prisma.nfeEvento.upsert({
      where: {
        nfeDocumentoId_tipoEvento_dataEvento_hashXml: {
          nfeDocumentoId: documento.id,
          tipoEvento: parsedEvent.tipoEvento,
          dataEvento: parsedEvent.dataEvento ?? new Date(0),
          hashXml: hash
        }
      },
      update: {
        descricao: parsedEvent.descricao,
        schemaDoc: params.document.schema || parsedEvent.schemaDoc,
        xmlPath: storageKey
      },
      create: {
        nfeDocumentoId: documento.id,
        chaveAcesso: parsedEvent.chaveAcesso,
        tipoEvento: parsedEvent.tipoEvento,
        dataEvento: parsedEvent.dataEvento ?? new Date(0),
        descricao: parsedEvent.descricao,
        schemaDoc: params.document.schema || parsedEvent.schemaDoc,
        xmlPath: storageKey,
        hashXml: hash
      }
    });

    await this.nfeManifestacaoService.observePersistedDocument(documento.id, params.clienteId, params.estabelecimentoId);

    return documento;
  }

  private async upsertDocumentoForEvento(params: {
    clienteId: string;
    estabelecimentoId: string;
    ambiente: NfeAmbiente;
    cnpjConsulta?: string;
    nsu?: bigint;
    parsedEvent: ParsedDfeEvento;
    origem: NfeDocumentoOrigem;
  }) {
    const existing = await this.prisma.nfeDocumento.findUnique({
      where: {
        ambiente_chaveAcesso: {
          ambiente: params.ambiente,
          chaveAcesso: params.parsedEvent.chaveAcesso
        }
      }
    });

    const cnpjConsulta = this.normalizeCnpj(params.cnpjConsulta);
    const tipoRelacao =
      params.parsedEvent.documentType === 'nfe'
        ? this.resolveTipoRelacaoByEvent(cnpjConsulta, params.parsedEvent, existing?.tipoRelacao ?? null)
        : existing?.tipoRelacao ?? null;
    const isCte = params.parsedEvent.documentType === 'cte';
    const status = params.parsedEvent.isCancelamento ? 'Cancelada' : existing?.status ?? 'Evento recebido';
    const schemaDoc = existing?.schemaDoc ?? params.parsedEvent.schemaDoc;
    const modelo = existing?.modelo ?? (isCte ? '57' : '55');

    const persisted = await this.prisma.nfeDocumento.upsert({
      where: {
        ambiente_chaveAcesso: {
          ambiente: params.ambiente,
          chaveAcesso: params.parsedEvent.chaveAcesso
        }
      },
      update: {
        modelo,
        status,
        schemaDoc,
        origem: params.origem,
        ...(params.parsedEvent.isCancelamento
          ? { dataAutorizacao: existing?.dataAutorizacao, updatedAt: new Date() }
          : { updatedAt: new Date() })
      },
      create: {
        clienteId: params.clienteId,
        estabelecimentoId: params.estabelecimentoId,
        ambiente: params.ambiente,
        chaveAcesso: params.parsedEvent.chaveAcesso,
        modelo,
        status,
        schemaDoc,
        tipoRelacao,
        cnpjEmitente:
          !isCte && tipoRelacao === NfeTipoRelacao.emitida ? cnpjConsulta : undefined,
        cnpjDestinatario:
          !isCte && tipoRelacao === NfeTipoRelacao.recebida ? cnpjConsulta : undefined,
        origem: params.origem
      }
    });
    await this.upsertNfeDocumentoVinculo({
      nfeDocumentoId: persisted.id,
      clienteId: params.clienteId,
      estabelecimentoId: params.estabelecimentoId,
      tipoRelacao,
      nsu: params.nsu,
      origem: params.origem
    });
    return persisted;
  }

  private async upsertNfeDocumentoVinculo(params: {
    nfeDocumentoId: string;
    clienteId: string;
    estabelecimentoId: string;
    tipoRelacao?: NfeTipoRelacao | null;
    nsu?: bigint;
    origem: NfeDocumentoOrigem;
  }): Promise<void> {
    await this.prisma.nfeDocumentoVinculo.upsert({
      where: {
        nfeDocumentoId_clienteId_estabelecimentoId: {
          nfeDocumentoId: params.nfeDocumentoId,
          clienteId: params.clienteId,
          estabelecimentoId: params.estabelecimentoId
        }
      },
      create: {
        nfeDocumentoId: params.nfeDocumentoId,
        clienteId: params.clienteId,
        estabelecimentoId: params.estabelecimentoId,
        tipoRelacao: params.tipoRelacao ?? null,
        nsu: params.nsu ?? null,
        origem: params.origem
      },
      update: {
        ...(params.tipoRelacao ? { tipoRelacao: params.tipoRelacao } : {}),
        ...(params.nsu != null ? { nsu: params.nsu } : {}),
        origem: params.origem
      }
    });
  }

  private extractEventDocuments(documents: NfeDistribuicaoDocument[], filtro: 'nfe' | 'cte'): NfeDistribuicaoDocument[] {
    const seen = new Set<string>();
    const filtered: NfeDistribuicaoDocument[] = [];

    for (const document of documents) {
      const classification = this.parser.classify(document.xml);
      if (classification.contentType !== 'evento' || classification.documentType !== filtro) {
        continue;
      }

      const signature = `${document.schema}|${this.parser.getHash(document.xml)}`;
      if (seen.has(signature)) {
        continue;
      }
      seen.add(signature);
      filtered.push(document);
    }

    return filtered;
  }

  private async handleManualConsultaResult(params: {
    clienteId: string;
    estabelecimentoId: string;
    ambiente: NfeAmbiente;
    cnpjConsulta: string;
    persistir: boolean;
    result: {
      statusCode: number;
      cStat?: string;
      xMotivo?: string;
      documents: NfeDistribuicaoDocument[];
      ultNsu: bigint;
      maxNsu: bigint;
    };
    requestedNsu?: string;
    requestedChave?: string;
  }) {
    let documentosPersistidos = 0;
    let documentosNovos = 0;
    let documentosAtualizados = 0;
    let documentosDuplicados = 0;
    const documentos = params.result.documents.map((document) => ({
      nsu: document.nsu?.toString(),
      schema: document.schema,
      chaveAcesso: document.chaveAcesso
    }));

    if (params.persistir) {
      for (const document of params.result.documents) {
        const persisted = await this.persistDocument({
          clienteId: params.clienteId,
          estabelecimentoId: params.estabelecimentoId,
          ambiente: params.ambiente,
          cnpjConsulta: params.cnpjConsulta,
          document,
          origem: NfeDocumentoOrigem.distribuicao_nsu
        });
        documentosPersistidos += 1;
        if (persisted.persistenceAction === 'novo') documentosNovos += 1;
        else if (persisted.persistenceAction === 'atualizado') documentosAtualizados += 1;
        else if (persisted.persistenceAction === 'duplicado') documentosDuplicados += 1;
      }
    }

    return {
      statusCode: params.result.statusCode,
      cStat: params.result.cStat,
      xMotivo: params.result.xMotivo,
      ultNsu: params.result.ultNsu.toString(),
      maxNsu: params.result.maxNsu.toString(),
      requestedNsu: params.requestedNsu,
      requestedChave: params.requestedChave,
      persistido: params.persistir,
      documentosEncontrados: params.result.documents.length,
      documentosPersistidos,
      documentosNovos,
      documentosAtualizados,
      documentosDuplicados,
      documentos
    };
  }

  private buildBaseWhere(query: QueryNfeDto): Prisma.NfeDocumentoWhereInput {
    const where: Prisma.NfeDocumentoWhereInput = {
      NOT: this.getCteSchemaDocFilters(),
      AND: []
    };
    const andConditions = this.getAndConditions(where);

    if (query.clienteId) {
    andConditions.push({
      OR: [
        { clienteId: query.clienteId },
        { vinculos: { some: { clienteId: query.clienteId } } }
      ]
    });
    }

    const cnpjEmitente = this.normalizeCnpj(query.cnpjEmitente);
    if (cnpjEmitente) {
      andConditions.push({ cnpjEmitente });
    }

    const cnpjDestinatario = this.normalizeCnpj(query.cnpjDestinatario);
    if (cnpjDestinatario) {
      andConditions.push({ cnpjDestinatario });
    }

    const cnpj = this.normalizeCnpj(query.cnpj);
    if (cnpj) {
      andConditions.push({
        OR: [{ cnpjEmitente: cnpj }, { cnpjDestinatario: cnpj }]
      });
    }

    if (query.status) {
      andConditions.push({ status: query.status });
    }

    if (query.schemaDoc) {
      andConditions.push({ schemaDoc: query.schemaDoc });
    }

    if (query.modelo) {
      andConditions.push({ modelo: query.modelo });
    }

    if (query.numeroNfe) {
      andConditions.push({
        numeroNfe: {
          contains: query.numeroNfe
        }
      });
    }

    if (query.chaveAcesso) {
      andConditions.push({
        chaveAcesso: {
          contains: query.chaveAcesso
        }
      });
    }

    if (query.ambiente) {
      andConditions.push({ ambiente: query.ambiente });
    }

    if (query.dataInicio || query.dataFim) {
      andConditions.push({
        dataEmissao: {
          gte: query.dataInicio ? this.parseDateFilterBoundary(query.dataInicio, false) : undefined,
          lte: query.dataFim ? this.parseDateFilterBoundary(query.dataFim, true) : undefined
        }
      });
    }

    if (query.valorMin !== undefined || query.valorMax !== undefined) {
      andConditions.push({
        valorTotal: {
          gte: query.valorMin,
          lte: query.valorMax
        }
      });
    }

    if (query.somenteXmlCompleto) {
      andConditions.push({ xmlCompletoDisponivel: true });
    }

    if (query.somenteResumos) {
      andConditions.push({ xmlCompletoDisponivel: false });
    }

    return where;
  }

  private buildEventoSyncWhere(params: {
    clienteId: string;
    documentoIds?: string[];
    somenteSemEventos?: boolean;
    filtro: 'nfe' | 'cte';
  }): Prisma.NfeDocumentoWhereInput {
    const where: Prisma.NfeDocumentoWhereInput =
      params.filtro === 'cte'
        ? {
            AND: [
              {
                OR: [
                  { modelo: '57' },
                  { schemaDoc: { startsWith: 'CTe' } },
                  { schemaDoc: { startsWith: 'cteProc' } },
                  { schemaDoc: { startsWith: 'resCTe' } },
                  { schemaDoc: { startsWith: 'eventoCTe' } },
                  { schemaDoc: { startsWith: 'procEventoCTe' } }
                ]
              }
            ]
          }
        : {
            NOT: this.getCteSchemaDocFilters(),
            AND: []
          };
    const andConditions = this.getAndConditions(where);
    andConditions.push({
      OR: [
        { clienteId: params.clienteId },
        { vinculos: { some: { clienteId: params.clienteId } } }
      ]
    });

    if (params.documentoIds?.length) {
      andConditions.push({ id: { in: params.documentoIds } });
    }

    if (params.somenteSemEventos ?? true) {
      andConditions.push({ eventos: { none: {} } });
    }

    return where;
  }

  private nfeDocumentoInclude(clienteId?: string): Prisma.NfeDocumentoInclude {
    return {
      eventos: {
        orderBy: [{ dataEvento: 'desc' }, { createdAt: 'desc' }]
      },
      ...(clienteId ? {
        vinculos: {
          where: { clienteId },
          include: { estabelecimento: { select: { id: true, clienteId: true, cnpj: true, ativo: true } } }
        }
      } : {})
    };
  }

  private async findManyDocumentosWithEventos(
    args: Omit<Prisma.NfeDocumentoFindManyArgs, 'include'>,
    clienteId?: string
  ): Promise<Array<Prisma.NfeDocumentoGetPayload<{ include: { eventos: true } }> | (Prisma.NfeDocumentoGetPayload<Record<string, never>> & { eventos: [] })>> {
    try {
      return await this.prisma.nfeDocumento.findMany({
        ...args,
        include: this.nfeDocumentoInclude(clienteId)
      });
    } catch (error) {
      if (!this.isEventosSchemaUnavailable(error)) {
        throw error;
      }

      this.logger.warn('Tabela nfe_eventos indisponivel; retornando NF-e sem eventos vinculados. Aplique a migration pendente.');
      const documentos = await this.prisma.nfeDocumento.findMany({
        ...args,
        ...(clienteId ? {
          include: {
            vinculos: {
              where: { clienteId },
              include: { estabelecimento: { select: { id: true, clienteId: true, cnpj: true, ativo: true } } }
            }
          }
        } : {})
      });
      return documentos.map((documento) => ({
        ...documento,
        eventos: []
      }));
    }
  }

  private async findManyDocumentosForEventoSync(
    args: Prisma.NfeDocumentoFindManyArgs
  ): Promise<Array<Prisma.NfeDocumentoGetPayload<{ include: { eventos: true } }> | (Prisma.NfeDocumentoGetPayload<Record<string, never>> & { eventos: [] })>> {
    try {
      return (await this.prisma.nfeDocumento.findMany(args)) as Array<
        Prisma.NfeDocumentoGetPayload<{ include: { eventos: true } }> | (Prisma.NfeDocumentoGetPayload<Record<string, never>> & { eventos: [] })
      >;
    } catch (error) {
      if (!this.isEventosSchemaUnavailable(error)) {
        throw error;
      }

      this.logger.warn(
        'Tabela nfe_eventos indisponivel durante sincronizacao de eventos de NF-e; repetindo consulta sem filtro relacional.'
      );
      const { where, ...rest } = args;
      delete rest.include;
      const documentos = await this.prisma.nfeDocumento.findMany({
        ...rest,
        where: this.removeEventosRelationFilter(where)
      });
      return documentos.map((documento) => ({
        ...documento,
        eventos: []
      }));
    }
  }

  private async findFallbackDocumentsForEventoSync(args: {
    where: Prisma.NfeDocumentoWhereInput;
    orderBy: Prisma.NfeDocumentoOrderByWithRelationInput[];
    take: number;
  }): Promise<Array<{ id: string; chaveAcesso: string; numeroNfe: string | null }>> {
    return this.prisma.nfeDocumento.findMany({
      where: this.removeEventosRelationFilter(args.where),
      orderBy: args.orderBy,
      take: args.take,
      select: {
        id: true,
        chaveAcesso: true,
        numeroNfe: true
      }
    });
  }

  private async findUniqueDocumentoWithEventos(
    args: Omit<Prisma.NfeDocumentoFindUniqueArgs, 'include'>,
    clienteId?: string
  ): Promise<(Prisma.NfeDocumentoGetPayload<{ include: { eventos: true } }> | (Prisma.NfeDocumentoGetPayload<Record<string, never>> & { eventos: [] })) | null> {
    try {
      return await this.prisma.nfeDocumento.findUnique({
        ...args,
        include: this.nfeDocumentoInclude(clienteId)
      });
    } catch (error) {
      if (!this.isEventosSchemaUnavailable(error)) {
        throw error;
      }

      this.logger.warn('Tabela nfe_eventos indisponivel; retornando detalhe de NF-e sem eventos vinculados. Aplique a migration pendente.');
      const documento = await this.prisma.nfeDocumento.findUnique({
        ...args,
        ...(clienteId ? {
          include: {
            vinculos: {
              where: { clienteId },
              include: { estabelecimento: { select: { id: true, clienteId: true, cnpj: true, ativo: true } } }
            }
          }
        } : {})
      });
      return documento ? { ...documento, eventos: [] } : null;
    }
  }

  private deduplicateDocumentosForList<
    T extends {
      ambiente: NfeAmbiente;
      chaveAcesso: string;
      hashResumo?: string | null;
      hashXmlCompleto?: string | null;
      xmlCompletoDisponivel?: boolean | null;
      xmlCompletoPath?: string | null;
      resumoDisponivel?: boolean | null;
      xmlResumoPath?: string | null;
      numeroNfe?: string | null;
      serie?: string | null;
      dataEmissao?: Date | null;
      dataAutorizacao?: Date | null;
      cnpjEmitente?: string | null;
      razaoSocialEmitente?: string | null;
      cnpjDestinatario?: string | null;
      razaoSocialDestinatario?: string | null;
      valorTotal?: Prisma.Decimal | null;
      updatedAt?: Date | null;
      createdAt?: Date | null;
    }
  >(documents: T[]): { items: T[]; duplicatesRemoved: number } {
    const selected: T[] = [];
    const keyToIndex = new Map<string, number>();

    for (const document of documents) {
      const candidateKeys = this.buildNfeDuplicateKeys(document);
      const existingIndex = candidateKeys
        .map((key) => keyToIndex.get(key))
        .find((index): index is number => index !== undefined);

      if (existingIndex === undefined) {
        const nextIndex = selected.push(document) - 1;
        candidateKeys.forEach((key) => keyToIndex.set(key, nextIndex));
        continue;
      }

      const current = selected[existingIndex];
      if (this.isPreferredListDocumento(document, current)) {
        selected[existingIndex] = document;
      }

      candidateKeys.forEach((key) => keyToIndex.set(key, existingIndex));
      this.buildNfeDuplicateKeys(selected[existingIndex]).forEach((key) => keyToIndex.set(key, existingIndex));
    }

    const items = selected.sort((left, right) => {
      const emissaoDiff = this.toTimestamp(right.dataEmissao) - this.toTimestamp(left.dataEmissao);
      if (emissaoDiff !== 0) {
        return emissaoDiff;
      }

      const createdDiff = this.toTimestamp(right.createdAt) - this.toTimestamp(left.createdAt);
      if (createdDiff !== 0) {
        return createdDiff;
      }

      return this.toTimestamp(right.updatedAt) - this.toTimestamp(left.updatedAt);
    });

    return {
      items,
      duplicatesRemoved: documents.length - items.length
    };
  }

  private buildNfeDuplicateKeys(
    document: {
      ambiente: NfeAmbiente;
      chaveAcesso: string;
      hashResumo?: string | null;
      hashXmlCompleto?: string | null;
      numeroNfe?: string | null;
      serie?: string | null;
      modelo?: string | null;
      dataEmissao?: Date | null;
      cnpjEmitente?: string | null;
      cnpjDestinatario?: string | null;
      valorTotal?: Prisma.Decimal | null;
    }
  ): string[] {
    const keys = new Set<string>();
    const ambiente = String(document.ambiente || '');
    const chaveAcesso = String(document.chaveAcesso || '').trim();
    const hashResumo = String(document.hashResumo || '').trim();
    const hashXmlCompleto = String(document.hashXmlCompleto || '').trim();
    const emissao = this.toDateKey(document.dataEmissao);
    const valor = document.valorTotal?.toString?.() ?? '';

    if (ambiente && chaveAcesso) {
      keys.add(`chave:${ambiente}:${chaveAcesso}`);
    }

    if (ambiente && hashResumo) {
      keys.add(`hash:${ambiente}:${hashResumo}`);
    }

    if (ambiente && hashXmlCompleto) {
      keys.add(`hash:${ambiente}:${hashXmlCompleto}`);
    }

    const snapshot = [
      ambiente,
      String(document.modelo || '').trim(),
      String(document.numeroNfe || '').trim(),
      String(document.serie || '').trim(),
      emissao,
      String(document.cnpjEmitente || '').trim(),
      String(document.cnpjDestinatario || '').trim(),
      valor
    ].join(':');

    if (snapshot.replace(/:/g, '').trim()) {
      keys.add(`snapshot:${snapshot}`);
    }

    return Array.from(keys);
  }

  private isPreferredListDocumento<
    T extends {
      xmlCompletoDisponivel?: boolean | null;
      xmlCompletoPath?: string | null;
      resumoDisponivel?: boolean | null;
      xmlResumoPath?: string | null;
      numeroNfe?: string | null;
      serie?: string | null;
      dataEmissao?: Date | null;
      dataAutorizacao?: Date | null;
      cnpjEmitente?: string | null;
      razaoSocialEmitente?: string | null;
      cnpjDestinatario?: string | null;
      razaoSocialDestinatario?: string | null;
      valorTotal?: Prisma.Decimal | null;
      updatedAt?: Date | null;
      createdAt?: Date | null;
    }
  >(candidate: T, current: T): boolean {
    const scoreDiff = this.scoreListDocumento(candidate) - this.scoreListDocumento(current);
    if (scoreDiff !== 0) {
      return scoreDiff > 0;
    }

    const updatedDiff = this.toTimestamp(candidate.updatedAt) - this.toTimestamp(current.updatedAt);
    if (updatedDiff !== 0) {
      return updatedDiff > 0;
    }

    return this.toTimestamp(candidate.createdAt) > this.toTimestamp(current.createdAt);
  }

  private scoreListDocumento<
    T extends {
      xmlCompletoDisponivel?: boolean | null;
      xmlCompletoPath?: string | null;
      resumoDisponivel?: boolean | null;
      xmlResumoPath?: string | null;
      numeroNfe?: string | null;
      serie?: string | null;
      dataEmissao?: Date | null;
      dataAutorizacao?: Date | null;
      cnpjEmitente?: string | null;
      razaoSocialEmitente?: string | null;
      cnpjDestinatario?: string | null;
      razaoSocialDestinatario?: string | null;
      valorTotal?: Prisma.Decimal | null;
    }
  >(document: T): number {
    return [
      Boolean(document.xmlCompletoDisponivel),
      Boolean(document.xmlCompletoPath),
      Boolean(document.resumoDisponivel),
      Boolean(document.xmlResumoPath),
      Boolean(document.numeroNfe),
      Boolean(document.serie),
      Boolean(document.dataEmissao),
      Boolean(document.dataAutorizacao),
      Boolean(document.cnpjEmitente),
      Boolean(document.razaoSocialEmitente),
      Boolean(document.cnpjDestinatario),
      Boolean(document.razaoSocialDestinatario),
      document.valorTotal != null
    ].filter(Boolean).length;
  }

  private async findExistingDocumentoForPersist(
    ambiente: NfeAmbiente,
    chaveAcesso: string
  ): Promise<Prisma.NfeDocumentoGetPayload<{ include: { eventos: true } }> | (Prisma.NfeDocumentoGetPayload<Record<string, never>> & { eventos: [] }) | null> {
    try {
      return await this.prisma.nfeDocumento.findUnique({
        where: {
          ambiente_chaveAcesso: {
            ambiente,
            chaveAcesso
          }
        },
        include: this.nfeDocumentoInclude()
      });
    } catch (error) {
      if (!this.isEventosSchemaUnavailable(error)) {
        throw error;
      }

      this.logger.warn('Tabela nfe_eventos indisponivel durante importacao de NF-e; continuando sem eventos vinculados.');
      const documento = await this.prisma.nfeDocumento.findUnique({
        where: {
          ambiente_chaveAcesso: {
            ambiente,
            chaveAcesso
          }
        }
      });
      return documento ? { ...documento, eventos: [] } : null;
    }
  }

  private resolveDocumentoStatus(
    status: string | null | undefined,
    eventos?: Array<{ tipoEvento?: string | null; descricao?: string | null }>
  ) {
    if (this.hasCancellationEvent(eventos)) {
      return 'Cancelada';
    }

    return status ?? undefined;
  }

  private hasCancellationEvent(eventos?: Array<{ tipoEvento?: string | null; descricao?: string | null }>) {
    return Array.isArray(eventos)
      ? eventos.some((evento) => {
          const tipoEvento = this.normalizeSearchText(evento?.tipoEvento);
          const descricao = this.normalizeSearchText(evento?.descricao);
          return tipoEvento === '110111' || tipoEvento.includes('cancel') || descricao.includes('cancel');
        })
      : false;
  }

  private removeEventosRelationFilter(
    where?: Prisma.NfeDocumentoWhereInput
  ): Prisma.NfeDocumentoWhereInput | undefined {
    if (!where) {
      return where;
    }

    const next: Prisma.NfeDocumentoWhereInput = { ...where };

    if ('eventos' in next) {
      delete next.eventos;
    }

    if (Array.isArray(next.AND)) {
      next.AND = next.AND
        .map((condition) => this.removeEventosRelationFilter(condition))
        .filter((condition): condition is Prisma.NfeDocumentoWhereInput => Boolean(condition));
      if (next.AND.length === 0) {
        delete next.AND;
      }
    } else if (next.AND) {
      const cleanedAnd = this.removeEventosRelationFilter(next.AND);
      if (cleanedAnd) {
        next.AND = cleanedAnd;
      } else {
        delete next.AND;
      }
    }

    if (Array.isArray(next.OR)) {
      next.OR = next.OR
        .map((condition) => this.removeEventosRelationFilter(condition))
        .filter((condition): condition is Prisma.NfeDocumentoWhereInput => Boolean(condition));
      if (next.OR.length === 0) {
        delete next.OR;
      }
    }

    if (Array.isArray(next.NOT)) {
      next.NOT = next.NOT
        .map((condition) => this.removeEventosRelationFilter(condition))
        .filter((condition): condition is Prisma.NfeDocumentoWhereInput => Boolean(condition));
      if (next.NOT.length === 0) {
        delete next.NOT;
      }
    } else if (next.NOT) {
      const cleanedNot = this.removeEventosRelationFilter(next.NOT);
      if (cleanedNot) {
        next.NOT = cleanedNot;
      } else {
        delete next.NOT;
      }
    }

    return Object.keys(next).length > 0 ? next : undefined;
  }

  private isEventosSchemaUnavailable(error: unknown): boolean {
    const message = this.toErrorMessage(error).toLowerCase();
    const mentionsEventosTable = ['nfe_eventos', 'nfeevento', 'nfe_evento', 'nfe evento'].some((fragment) => message.includes(fragment));
    return (
      mentionsEventosTable &&
      (message.includes('does not exist') ||
        message.includes('relation') ||
        message.includes('table') ||
        message.includes('column') ||
        message.includes('p2021') ||
        message.includes('p2022'))
    );
  }

  private getAndConditions(where: Prisma.NfeDocumentoWhereInput): Prisma.NfeDocumentoWhereInput[] {
    if (Array.isArray(where.AND)) {
      return where.AND;
    }

    if (where.AND) {
      return [where.AND];
    }

    const andConditions: Prisma.NfeDocumentoWhereInput[] = [];
    where.AND = andConditions;
    return andConditions;
  }

  private resolvePagination(query: QueryNfeDto): { page: number; pageSize: number; skip: number } {
    if (query.all) {
      return { page: 1, pageSize: 0, skip: 0 };
    }

    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.max(1, Math.min(200, query.pageSize ?? 100));
    return {
      page,
      pageSize,
      skip: (page - 1) * pageSize
    };
  }

  private resolveDocumentoAmbiente(tpAmb: string | undefined): NfeAmbiente {
    return tpAmb === '2' ? NfeAmbiente.homologacao : NfeAmbiente.producao;
  }

  private getCteSchemaDocFilters(): Prisma.NfeDocumentoWhereInput[] {
    return [
      { modelo: '57' },
      { schemaDoc: { startsWith: 'CTe' } },
      { schemaDoc: { startsWith: 'cteProc' } },
      { schemaDoc: { startsWith: 'resCTe' } },
      { schemaDoc: { startsWith: 'eventoCTe' } },
      { schemaDoc: { startsWith: 'procEventoCTe' } }
    ];
  }

  private isCteSchemaDoc(schemaDoc?: string | null): boolean {
    if (!schemaDoc) {
      return false;
    }

    return ['CTe', 'cteProc', 'resCTe', 'eventoCTe', 'procEventoCTe'].some((prefix) => schemaDoc.startsWith(prefix));
  }

  private async runAutomaticSyncCycle(): Promise<void> {
    if (this.autoSyncRunning) {
      return;
    }

    this.autoSyncRunning = true;
    try {
      if (await this.resumeDueSefazCpfHistoricalBackfills()) {
        return;
      }
      await this.runAutomaticXmlRecoveryCycle().catch(() => {
        this.logger.warn('Falha ao executar a fila automatica de recuperacao de XML de NF-e.');
      });
      if (this.isDominioChaveSyncSource()) {
        await this.runNowInternal({ limitControles: 50, onlyCpf: true });
      } else {
        await this.runNowGlobal();
      }
    } catch {
      this.logger.warn('Falha na execucao automatica de NF-e.');
    } finally {
      this.autoSyncRunning = false;
    }
  }

  private async runAutomaticXmlRecoveryCycle(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    const tasks = await this.nfeManifestacaoService.claimDueRecoveryTasks(3);
    for (const task of tasks) {
      let resultRecorded = false;
      try {
        const preparation = await this.nfeManifestacaoService.prepareAutomaticRecovery(task.id, task.leaseId);
        if (!preparation.canQuery) continue;

        let queryResult: Awaited<ReturnType<NfeService['consultarChave']>> | null = null;
        try {
          queryResult = await this.consultarChave({
            clienteId: preparation.clienteId,
            estabelecimentoId: preparation.estabelecimentoId,
            ambiente: preparation.ambiente,
            chaveAcesso: preparation.chaveAcesso,
            persistir: true
          });
          const persisted = await this.prisma.nfeDocumento.findUnique({
            where: {
              ambiente_chaveAcesso: {
                ambiente: preparation.ambiente,
                chaveAcesso: preparation.chaveAcesso
              }
            },
            select: { xmlCompletoDisponivel: true }
          });
          const xmlAvailable = persisted?.xmlCompletoDisponivel === true;
          const blocked = queryResult.cStat === '656';
          const retryAfterMs = xmlAvailable ? null : blocked ? 60 * 60 * 1000 : 6 * 60 * 60 * 1000;
          const recoveryStatus = xmlAvailable ? 'xml_disponivel' : blocked ? 'aguardando_sefaz' : 'aguardando_xml';
          await this.nfeManifestacaoService.recordAutomaticRecoveryResult(task.id, task.leaseId, {
            status: recoveryStatus,
            cStat: queryResult.cStat,
            xMotivo: queryResult.xMotivo,
            resultadoConsulta: xmlAvailable ? 'xml_completo' : queryResult.cStat || 'consulta_sem_xml_completo',
            retryAfterMs
          });
          resultRecorded = true;
          await this.nfeManifestacaoService.logAutomaticRecoveryDiagnostic({
            ambiente: preparation.ambiente,
            actorType: preparation.actorType,
            httpStatus: queryResult.statusCode,
            cStat: queryResult.cStat ?? null,
            xMotivo: queryResult.xMotivo ?? null,
            documentsReceived: queryResult.documentosEncontrados,
            schemas: [...new Set(queryResult.documentos.map((document) => document.schema).filter(Boolean))],
            result: recoveryStatus
          });
        } catch {
          await this.nfeManifestacaoService.recordAutomaticRecoveryResult(task.id, task.leaseId, {
            status: 'aguardando_sefaz',
            resultadoConsulta: 'falha_consulta_ou_processamento',
            xMotivo: 'A consulta ou persistencia do XML falhou; o cursor e os documentos ja persistidos foram preservados.',
            retryAfterMs: 6 * 60 * 60 * 1000
          });
          resultRecorded = true;
          await this.nfeManifestacaoService.logAutomaticRecoveryDiagnostic({
            ambiente: preparation.ambiente,
            actorType: preparation.actorType,
            httpStatus: queryResult?.statusCode ?? null,
            cStat: queryResult?.cStat ?? null,
            xMotivo: queryResult?.xMotivo ?? 'Falha local na consulta ou persistencia.',
            documentsReceived: queryResult?.documentosEncontrados ?? 0,
            schemas: queryResult ? [...new Set(queryResult.documentos.map((document) => document.schema).filter(Boolean))] : [],
            result: 'aguardando_sefaz'
          });
        }
      } catch {
        this.logger.warn(`Tarefa automatica de recuperacao NF-e ${task.id} foi liberada sem alterar o NSU.`);
      } finally {
        if (!resultRecorded) {
          await this.nfeManifestacaoService.releaseRecoveryTask(task.id, task.leaseId).catch(() => undefined);
        }
      }
    }
  }

  private async resumeDueSefazCpfHistoricalBackfills(): Promise<boolean> {
    const controls = await this.prisma.nfeSyncControle.findMany({
      where: {
        cliente: { ativo: true, nfeHabilitado: true },
        status: { in: [NfeSyncStatus.ativo, NfeSyncStatus.erro_api] },
        ultimaMensagem: { contains: '[[SEFAZ_CPF_BACKFILL|' }
      },
      orderBy: { ultimaExecucao: 'asc' }
    });
    const actorsHandled = new Set<string>();
    let attempted = false;

    for (const control of controls) {
      const backfill = this.parseSefazCpfHistoricalBackfill(control.ultimaMensagem);
      if (!backfill || !this.isCpf(control.cnpjConsulta)) {
        continue;
      }

      const actorKey = this.getSefazActorKey(control.cnpjConsulta, control.ambiente);
      if (actorsHandled.has(actorKey) || this.isSefazDiagnosticModeActiveForControl(control) || this.getSefazDfeCooldownUntil(control, 'consNSU')) {
        continue;
      }
      if (!this.acquireSefazActorQuery(actorKey)) {
        continue;
      }

      actorsHandled.add(actorKey);
      attempted = true;
      try {
        const certificate = await this.findActiveCertificateOrThrow(
          control.clienteId,
          control.estabelecimentoId,
          control.cnpjConsulta,
          backfill.certificateId
        );
        await this.runManualCpfSefazPeriodWithLock({
          producer: control,
          certificateId: certificate.id,
          ambiente: control.ambiente,
          dataEmissaoInicio: backfill.dataInicio,
          dataEmissaoFim: backfill.dataFim
        });
      } catch {
        this.logger.warn(`Falha ao retomar recuperacao historica CPF do controle ${control.id}; consulte o painel de diagnostico.`);
      } finally {
        this.releaseSefazActorQuery(actorKey);
      }
    }

    return attempted;
  }

  private async runNightlySweepCycle(): Promise<void> {
    if (this.isDominioChaveSyncSource()) {
      return;
    }

    if (this.nightlySweepRunning) {
      return;
    }

    const executionKey = this.resolveCurrentNightlySweepExecutionKey(new Date());
    if (!executionKey) {
      return;
    }

    this.nightlySweepRunning = true;
    try {
      if (await this.resumeDueSefazCpfHistoricalBackfills()) {
        this.lastNightlySweepExecutionKey = executionKey;
        this.executedNightlySweepKeys.add(executionKey);
        return;
      }
      this.lastNightlySweepExecutionKey = executionKey;
      this.executedNightlySweepKeys.add(executionKey);
      const activation = await this.ativarSyncNoNsuAtualParaTodos({
        ambiente: NfeAmbiente.producao
      });
      const runResult = await this.runNowByConfiguredSources({
        limitControles: 50,
        defaultCurrentMonthDateRange: this.isDominioXmlSyncSource()
      });
      this.logger.log(
        `Busca noturna NF-e executada (${executionKey}): ${activation.controlesCriadosOuReativados} controle(s) preparados, ${runResult.documentsSaved} documento(s) salvo(s)`
      );
    } catch {
      this.logger.warn('Falha na busca noturna de NF-e.');
    } finally {
      this.nightlySweepRunning = false;
    }
  }

  private resolveTipoRelacao(cnpjConsulta: string | undefined, parsed: ParsedNfe): NfeTipoRelacao | undefined {
    if (!cnpjConsulta) {
      return undefined;
    }

    if (parsed.cnpjEmitente === cnpjConsulta) {
      return NfeTipoRelacao.emitida;
    }

    if (parsed.cnpjDestinatario === cnpjConsulta) {
      return NfeTipoRelacao.recebida;
    }

    // resNFe omits the destination. The distribution service returns this schema
    // in the recipient flow; preserve the queried interested party as the recipient.
    if (parsed.contentType === 'resumo') {
      return NfeTipoRelacao.recebida;
    }

    return undefined;
  }

  private resolveTipoRelacaoByEvent(
    cnpjConsulta: string | undefined,
    parsedEvent: ParsedDfeEvento,
    existing?: NfeTipoRelacao | null
  ): NfeTipoRelacao | null | undefined {
    if (existing) {
      return existing;
    }

    if (!cnpjConsulta || !parsedEvent.cnpjAutor) {
      return existing ?? null;
    }

    return parsedEvent.cnpjAutor === cnpjConsulta ? NfeTipoRelacao.emitida : existing ?? null;
  }

  private async ensureClient(clienteId: string): Promise<void> {
    const normalizedClientId = this.normalizeScopeId(clienteId);
    if (!normalizedClientId) {
      throw new BadRequestException('clienteId obrigatorio para esta operacao');
    }

    const found = await this.prisma.cliente.findUnique({ where: { id: normalizedClientId } });
    if (!found) {
      throw new NotFoundException('Cliente nao encontrado');
    }
  }

  private async resolveClienteIdForEventoSync(clienteId?: string, documentoIds?: string[]): Promise<string> {
    const normalizedClientId = this.normalizeScopeId(clienteId);
    if (normalizedClientId) {
      return normalizedClientId;
    }

    const ids = [...new Set((documentoIds ?? []).filter(Boolean))];
    if (!ids.length) {
      throw new BadRequestException('clienteId obrigatorio para sincronizacao de eventos');
    }

    const documents = await this.prisma.nfeDocumento.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        clienteId: true
      }
    });
    const clientIds = [...new Set(documents.map((document) => this.normalizeScopeId(document.clienteId)).filter(Boolean))];

    if (clientIds.length === 1) {
      return clientIds[0] as string;
    }

    if (clientIds.length > 1) {
      throw new BadRequestException('Os documentoIds informados pertencem a mais de um cliente; informe clienteId explicitamente');
    }

    throw new BadRequestException('Nao foi possivel determinar o cliente a partir dos documentoIds informados');
  }

  private async ensureClientEligibleForNfeSync(clienteId: string): Promise<void> {
    const found = await this.prisma.cliente.findUnique({ where: { id: clienteId } });
    if (!found) {
      throw new NotFoundException('Cliente nao encontrado');
    }

    if (!found.nfeHabilitado) {
      throw new BadRequestException('Cliente com busca de NF-e desabilitada no cadastro');
    }
  }

  private async ensureEstablishment(estabelecimentoId: string, clienteId: string): Promise<void> {
    await this.getEstablishmentOrThrow(estabelecimentoId, clienteId);
  }

  private async getEstablishmentOrThrow(estabelecimentoId: string, clienteId: string) {
    const found = await this.prisma.clienteEstabelecimento.findUnique({ where: { id: estabelecimentoId } });
    if (!found || found.clienteId !== clienteId) {
      throw new NotFoundException('Estabelecimento nao encontrado para o cliente informado');
    }

    return found;
  }

  private async resolveTargetEstablishments(clienteId: string, estabelecimentoId?: string) {
    if (estabelecimentoId) {
      const found = await this.prisma.clienteEstabelecimento.findUnique({ where: { id: estabelecimentoId } });
      if (!found || found.clienteId !== clienteId) {
        throw new NotFoundException('Estabelecimento nao encontrado para o cliente informado');
      }
      return [found];
    }

    const found = await this.prisma.clienteEstabelecimento.findMany({
      where: { clienteId, ativo: true },
      orderBy: { createdAt: 'asc' }
    });

    if (found.length === 0) {
      throw new BadRequestException('Cliente nao possui estabelecimentos ativos para busca de NF-e');
    }

    return found;
  }

  private refreshNightlySweepTimer(): void {
    if (this.nightlySweepEnabled) {
      if (!this.nightlySweepTimer) {
        this.nightlySweepTimer = setInterval(() => {
          const executionKey = this.resolveCurrentNightlySweepExecutionKey(new Date());
          if (!executionKey || this.executedNightlySweepKeys.has(executionKey)) {
            return;
          }
          void this.runNightlySweepCycle();
        }, this.nightlySweepCheckIntervalMs);
        this.nightlySweepTimer.unref?.();
        const nightlySweepStartupTimer = setTimeout(() => {
          const executionKey = this.resolveCurrentNightlySweepExecutionKey(new Date());
          if (!executionKey || this.executedNightlySweepKeys.has(executionKey)) {
            return;
          }
          void this.runNightlySweepCycle();
        }, 5000);
        nightlySweepStartupTimer.unref?.();
      }

      this.logger.log(
        `Busca noturna NF-e habilitada para ${this.describeNightlySweepSlots()} (UTC${this.nightlySweepTimezoneOffsetMinutes >= 0 ? '+' : ''}${this.nightlySweepTimezoneOffsetMinutes / 60})`
      );
      return;
    }

    if (this.nightlySweepTimer) {
      clearInterval(this.nightlySweepTimer);
      this.nightlySweepTimer = null;
    }

    this.logger.log('Busca noturna NF-e desativada (NFE_SYNC_NIGHTLY_SWEEP_ENABLED=false)');
  }

  private resolveInitialNightlySweepSlots(): string[] {
    const envValue = process.env.NFE_SYNC_NIGHTLY_SWEEP_SLOTS;
    if (!envValue) {
      return this.normalizeNightlySweepSlots([this.formatTime(this.nightlySweepHour, this.nightlySweepMinute)]);
    }

    return this.normalizeNightlySweepSlots(envValue.split(','));
  }

  private normalizeNightlySweepSlots(slots: string[]): string[] {
    const valid = Array.from(
      new Set(slots.map((value) => value.trim()).filter((value) => NfeService.NIGHTLY_SWEEP_AVAILABLE_SLOTS.includes(value)))
    );
    return NfeService.NIGHTLY_SWEEP_AVAILABLE_SLOTS.filter((slot) => valid.includes(slot));
  }

  private getReferenceNightlySweepSlot(): NfeNightlySweepSlot {
    return this.parseNightlySweepSlot(this.nightlySweepActiveSlots[0] ?? this.formatTime(this.nightlySweepHour, this.nightlySweepMinute));
  }

  private parseNightlySweepSlot(slot: string): NfeNightlySweepSlot {
    const [hourRaw, minuteRaw] = slot.split(':');
    const hour = Number(hourRaw);
    const minute = Number(minuteRaw);
    return {
      time: slot,
      hour: Number.isInteger(hour) ? hour : this.nightlySweepHour,
      minute: Number.isInteger(minute) ? minute : this.nightlySweepMinute
    };
  }

  private describeNightlySweepSlots(): string {
    if (this.nightlySweepActiveSlots.length === 0) {
      return 'nenhum horario ativo';
    }

    return this.nightlySweepActiveSlots.join(', ');
  }

  private resolveCurrentNightlySweepExecutionKey(now: Date): string | null {
    if (!this.nightlySweepEnabled || this.nightlySweepActiveSlots.length === 0) {
      return null;
    }

    const localNow = this.toNightlySweepLocalDate(now);
    const currentMinutes = localNow.getUTCHours() * 60 + localNow.getUTCMinutes();

    const matchedSlot = this.nightlySweepActiveSlots
      .map((slot) => this.parseNightlySweepSlot(slot))
      .find((slot) => currentMinutes >= slot.hour * 60 + slot.minute && currentMinutes < slot.hour * 60 + slot.minute + 1);

    if (!matchedSlot) {
      return null;
    }

    const year = localNow.getUTCFullYear();
    const month = String(localNow.getUTCMonth() + 1).padStart(2, '0');
    const day = String(localNow.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day} ${matchedSlot.time}`;
  }

  private resolveNextNightlySweepAt(now: Date): Date | null {
    if (!this.nightlySweepEnabled || this.nightlySweepActiveSlots.length === 0) {
      return null;
    }

    const localNow = this.toNightlySweepLocalDate(now);
    const currentMs = localNow.getTime();
    const slots = this.nightlySweepActiveSlots.map((slot) => this.parseNightlySweepSlot(slot));

    let nextActual: Date | null = null;

    for (let dayOffset = 0; dayOffset <= 2 && !nextActual; dayOffset += 1) {
      const baseLocal = new Date(
        Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate() + dayOffset, 0, 0, 0, 0)
      );

      for (const slot of slots) {
        const targetLocalUtcMs = Date.UTC(
          baseLocal.getUTCFullYear(),
          baseLocal.getUTCMonth(),
          baseLocal.getUTCDate(),
          slot.hour,
          slot.minute,
          0,
          0
        );
        const targetActualMs = targetLocalUtcMs - this.nightlySweepTimezoneOffsetMinutes * 60 * 1000;
        if (targetLocalUtcMs <= currentMs) {
          continue;
        }
        if (targetActualMs > now.getTime()) {
          nextActual = new Date(targetActualMs);
          break;
        }
      }
    }

    return nextActual;
  }

  private toNightlySweepLocalDate(now: Date): Date {
    return new Date(now.getTime() + this.nightlySweepTimezoneOffsetMinutes * 60 * 1000);
  }

  private async loadNightlySweepConfig(): Promise<void> {
    const absolutePath = this.storage.resolveKeyPath(NfeService.NIGHTLY_SWEEP_CONFIG_STORAGE_KEY);
    try {
      const raw = await readFile(absolutePath, 'utf8');
      const parsed = JSON.parse(raw) as NfeNightlySweepConfigFile;

      if (typeof parsed.enabled === 'boolean') {
        this.nightlySweepEnabled = parsed.enabled;
      }

      if (Array.isArray(parsed.activeSlots)) {
        this.nightlySweepActiveSlots =
          parsed.scheduleVersion === 2
            ? this.normalizeNightlySweepSlots(parsed.activeSlots)
            : ['23:00'];
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        this.logger.warn('Falha ao carregar configuracao de busca noturna NF-e.');
      }
    }
  }

  private async saveNightlySweepConfig(): Promise<void> {
    const absolutePath = this.storage.resolveKeyPath(NfeService.NIGHTLY_SWEEP_CONFIG_STORAGE_KEY);
    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(
      absolutePath,
      JSON.stringify(
        {
          enabled: this.nightlySweepEnabled,
          activeSlots: this.nightlySweepActiveSlots,
          scheduleVersion: 2
        } satisfies NfeNightlySweepConfigFile,
        null,
        2
      ),
      'utf8'
    );
  }

  private async loadMonofasicoAliquotasConfig(): Promise<void> {
    const absolutePath = this.storage.resolveKeyPath(NfeService.MONOFASICO_ALIQUOTAS_STORAGE_KEY);
    try {
      const raw = await readFile(absolutePath, 'utf8');
      const parsed = JSON.parse(raw) as NfeMonofasicoAliquotasConfigFile;

      if (Array.isArray(parsed.periodos) && parsed.periodos.length) {
        const periodos = this.sortMonofasicoAliquotaPeriodos(
          parsed.periodos.map((periodo) => ({
            aliquota: Number(periodo.aliquota),
            dataInicio: String(periodo.dataInicio || ''),
            dataFim: periodo.dataFim ? String(periodo.dataFim) : null
          }))
        );
        this.validateMonofasicoAliquotaPeriodos(periodos);
        this.monofasicoAliquotas = periodos;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        this.logger.warn('Falha ao carregar configuracao de aliquotas monofasico NF-e.');
      }
    }
  }

  private async saveMonofasicoAliquotasConfig(): Promise<void> {
    const absolutePath = this.storage.resolveKeyPath(NfeService.MONOFASICO_ALIQUOTAS_STORAGE_KEY);
    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(
      absolutePath,
      JSON.stringify(
        {
          periodos: this.monofasicoAliquotas
        } satisfies NfeMonofasicoAliquotasConfigFile,
        null,
        2
      ),
      'utf8'
    );
  }

  private async getManualCpfCertificateOrThrow(
    certificateId: string,
    producer?: Pick<NfeSyncControle, 'clienteId' | 'estabelecimentoId' | 'cnpjConsulta'>
  ): Promise<Pick<Certificado, 'id' | 'clienteId' | 'estabelecimentoId' | 'cnpjTitular'>> {
    const now = new Date();
    const certificates = await this.prisma.certificado.findMany({
      where: {
        id: certificateId,
        ativo: true,
        OR: [{ validadeFim: null }, { validadeFim: { gt: now } }]
      },
      select: {
        id: true,
        clienteId: true,
        estabelecimentoId: true,
        cnpjTitular: true
      }
    });
    const certificate = certificates.find((item) => item.id === certificateId);

    if (!certificate) {
      throw new BadRequestException('O certificado selecionado nao esta ativo e valido.');
    }
    if (!producer && (!certificate.clienteId || !this.isCpf(certificate.cnpjTitular))) {
      throw new BadRequestException('Selecione um certificado cujo titular esteja cadastrado por CPF.');
    }
    if (producer) {
      const sameProducerCpf = this.normalizeCnpj(certificate.cnpjTitular) === this.normalizeCnpj(producer.cnpjConsulta);
      const scopedToProducer = certificate.clienteId === producer.clienteId &&
        (certificate.estabelecimentoId === producer.estabelecimentoId || certificate.estabelecimentoId === null);
      if (!sameProducerCpf || !scopedToProducer) {
        throw new BadRequestException('O certificado selecionado deve pertencer ao cliente e ter titular exatamente igual ao CPF do produtor escolhido.');
      }
    }

    return certificate;
  }

  private async getManualCpfProducerOrThrow(
    controlId: string
  ): Promise<
    Pick<
      NfeSyncControle,
      | 'id'
      | 'clienteId'
      | 'estabelecimentoId'
      | 'cnpjConsulta'
      | 'ambiente'
      | 'ultimoNsuConsultado'
      | 'ultimoNsuDistribuido'
      | 'maxNsu'
      | 'ultimaExecucao'
      | 'ultimaMensagem'
    >
  > {
    const controls = await this.prisma.nfeSyncControle.findMany({
      where: {
        id: controlId,
        status: { in: [NfeSyncStatus.ativo, NfeSyncStatus.erro_api] },
        cliente: { ativo: true, nfeHabilitado: true }
      },
      select: {
        id: true,
        clienteId: true,
        estabelecimentoId: true,
        cnpjConsulta: true,
        ambiente: true,
        ultimoNsuConsultado: true,
        ultimoNsuDistribuido: true,
        maxNsu: true,
        ultimaExecucao: true,
        ultimaMensagem: true
      }
    });
    const producer = controls.find((control) => control.id === controlId);
    if (!producer || !this.isCpf(producer.cnpjConsulta)) {
      throw new BadRequestException('O produtor selecionado nao possui um controle CPF ativo para consulta.');
    }
    return producer;
  }

  private getSefazActorKey(cpf: string, ambiente: NfeAmbiente): string {
    return `${this.normalizeCnpj(cpf)}|${ambiente}`;
  }

  private acquireSefazActorQuery(actorKey: string): boolean {
    if (NfeService.activeSefazActorQueries.has(actorKey)) {
      return false;
    }
    NfeService.activeSefazActorQueries.add(actorKey);
    return true;
  }

  private releaseSefazActorQuery(actorKey: string): void {
    NfeService.activeSefazActorQueries.delete(actorKey);
  }

  private getSefazDfeCooldownUntil(
    control: Pick<NfeSyncControle, 'ultimaExecucao' | 'ultimaMensagem'>,
    method: SefazDfeQueryMethod = 'distNSU',
    allowDiagnosticIncrementalNoAdvance = false
  ): Date | null {
    const message = String(control.ultimaMensagem || '');
    const hasCStat656 = /\bcstat\s*[:=]?\s*656\b/i.test(message);
    const hasCStat137 = /\bcstat\s*[:=]?\s*137\b/i.test(message);
    const hasNoNsuAdvance = /sem avan[cç](?:o|ar)(?: o| do) nsu/i.test(message);
    const historicalRecoveryPaused = /recuperacao historica cpf (?:pausada|interrompida)/i.test(message);
    const genericConsumptionBlock = /consumo\s+indevido/i.test(message) && !hasCStat137 && !hasNoNsuAdvance;
    const canIgnoreInternalIncrementalGate = method === 'consChNFe' ||
      (method === 'distNSU' && allowDiagnosticIncrementalNoAdvance && (hasNoNsuAdvance || historicalRecoveryPaused));
    // cStat 137 is an official wait for the incremental distNSU stream. The key
    // lookup remains a separate official point query; internal cursor/backfill
    // waits do not apply to it.
    const hasOfficialRestriction = hasCStat656 || (hasCStat137 && method === 'distNSU') || genericConsumptionBlock;
    if (canIgnoreInternalIncrementalGate && !hasOfficialRestriction && (hasNoNsuAdvance || historicalRecoveryPaused)) {
      return null;
    }
    const requiresCooldown =
      hasCStat656 ||
      (hasCStat137 && method === 'distNSU') ||
      hasNoNsuAdvance ||
      genericConsumptionBlock ||
      historicalRecoveryPaused;
    if (!requiresCooldown || !control.ultimaExecucao) {
      return null;
    }

    const executedAt = control.ultimaExecucao instanceof Date
      ? control.ultimaExecucao
      : new Date(control.ultimaExecucao);
    if (!Number.isFinite(executedAt.getTime())) {
      return null;
    }
    const cooldownUntil = new Date(executedAt.getTime() + NfeService.SEFAZ_DFE_COOLDOWN_MS);
    return cooldownUntil.getTime() > Date.now() ? cooldownUntil : null;
  }

  private async findSefazControlForManualQuery(
    clienteId: string,
    estabelecimentoId: string,
    cnpjConsulta: string,
    ambiente: NfeAmbiente
  ): Promise<NfeSyncControle | null> {
    return this.prisma.nfeSyncControle.findFirst({
      where: { clienteId, estabelecimentoId, cnpjConsulta, ambiente }
    });
  }

  private assertSefazManualQueryCooldown(
    control: Pick<NfeSyncControle, 'ultimaExecucao' | 'ultimaMensagem'> | null,
    method: 'consNSU' | 'consChNFe'
  ): void {
    if (!control) {
      return;
    }
    const cooldownUntil = this.getSefazDfeCooldownUntil(control, method);
    if (cooldownUntil) {
      throw new BadRequestException(this.describeSefazDfeCooldown(cooldownUntil));
    }
  }

  private async loadSefazDiagnosticMode(): Promise<void> {
    try {
      const raw = await this.storage.getObject(NfeService.SEFAZ_DIAGNOSTIC_MODE_STORAGE_KEY);
      const parsed = JSON.parse(raw.toString('utf8')) as SefazDiagnosticModeState;
      const expiresAt = Date.parse(parsed.expiresAt);
      if (
      parsed.controlId && parsed.clienteId && parsed.estabelecimentoId && parsed.certificadoId && parsed.actorHash &&
        Number.isFinite(expiresAt) && expiresAt > Date.now() &&
        (parsed.actorType === 'CPF' || parsed.actorType === 'CNPJ')
      ) {
        this.sefazDiagnosticMode = parsed;
      } else {
        this.sefazDiagnosticMode = null;
        await this.storage.deleteObject(NfeService.SEFAZ_DIAGNOSTIC_MODE_STORAGE_KEY);
      }
    } catch {
      this.sefazDiagnosticMode = null;
    }
  }

  private getActiveSefazDiagnosticMode(): SefazDiagnosticModeState | null {
    const mode = this.sefazDiagnosticMode;
    if (!mode || Date.parse(mode.expiresAt) <= Date.now()) {
      this.sefazDiagnosticMode = null;
      return null;
    }
    return mode;
  }

  private isSefazDiagnosticModeActiveForControl(
    control: Pick<NfeSyncControle, 'id' | 'clienteId' | 'estabelecimentoId' | 'ambiente' | 'cnpjConsulta'>
  ): boolean {
    const mode = this.getActiveSefazDiagnosticMode();
    return Boolean(
      mode && (
        (mode.clienteId === control.clienteId && mode.controlId === control.id &&
          mode.estabelecimentoId === control.estabelecimentoId) ||
        mode.actorHash === this.getPointQueryActorHash(control.cnpjConsulta, control.ambiente)
      )
    );
  }

  private async readPointQueryQuotaStore(): Promise<Record<string, SefazPointQueryQuotaEntry>> {
    let raw: Buffer | undefined;
    try {
      raw = await this.storage.getObject(NfeService.SEFAZ_POINT_QUERY_QUOTA_STORAGE_KEY);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw new BadRequestException('Nao foi possivel validar o limite oficial de consultas pontuais. Nenhuma consulta foi enviada.');
      }
    }
    if (!raw?.length) {
      return {};
    }
    let parsed: Record<string, SefazPointQueryQuotaEntry>;
    try {
      parsed = JSON.parse(raw.toString('utf8')) as Record<string, SefazPointQueryQuotaEntry>;
    } catch {
      throw new BadRequestException('O registro de limite oficial de consultas esta invalido. Nenhuma consulta foi enviada.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new BadRequestException('O registro de limite oficial de consultas esta invalido. Nenhuma consulta foi enviada.');
    }
    return parsed;
  }

  private async writePointQueryQuotaStore(counters: Record<string, SefazPointQueryQuotaEntry>): Promise<void> {
    await this.storage.putObject(NfeService.SEFAZ_POINT_QUERY_QUOTA_STORAGE_KEY, JSON.stringify(counters));
  }

  private getPointQueryActorHash(cnpjConsulta: string, ambiente: NfeAmbiente): string {
    return createHash('sha256')
      .update(`${this.normalizeCnpj(cnpjConsulta)}|${ambiente}`)
      .digest('hex');
  }

  private async reserveOfficialPointQuery(cnpjConsulta: string, ambiente: NfeAmbiente): Promise<number> {
    if (process.env.NFE_DISTRIBUICAO_CLIENT_MODE !== 'real') {
      return 0;
    }
    const actorHash = this.getPointQueryActorHash(cnpjConsulta, ambiente);
    if (NfeService.activeSefazPointQueryQuotaActors.has(actorHash)) {
      throw new BadRequestException('Ja existe uma consulta pontual em andamento para este ator e ambiente.');
    }
    NfeService.activeSefazPointQueryQuotaActors.add(actorHash);
    try {
      const now = Date.now();
      const counters = await this.readPointQueryQuotaStore();
      const entry = counters[actorHash] ?? { timestamps: [] };
      if (Number(entry.blockedUntil || 0) > now) {
        throw new BadRequestException(`Restricao oficial de consulta SEFAZ vigente ate ${new Date(Number(entry.blockedUntil)).toISOString()}.`);
      }
      const recent = (Array.isArray(entry.timestamps) ? entry.timestamps : [])
        .filter((timestamp) => Number.isFinite(timestamp) && now - timestamp < NfeService.SEFAZ_POINT_QUERY_QUOTA_WINDOW_MS);
      if (recent.length >= NfeService.SEFAZ_POINT_QUERY_MAX_PER_HOUR) {
        throw new BadRequestException('Limite oficial preventivo do NotaSync: 20 consultas pontuais por ator em uma hora. Aguarde a janela de uma hora.');
      }
      recent.push(now);
      counters[actorHash] = { ...entry, timestamps: recent };
      await this.writePointQueryQuotaStore(counters);
      return recent.length;
    } finally {
      NfeService.activeSefazPointQueryQuotaActors.delete(actorHash);
    }
  }

  private async recordOfficialPointQueryRestriction(
    cnpjConsulta: string,
    ambiente: NfeAmbiente,
    cStat?: string
  ): Promise<void> {
    if (process.env.NFE_DISTRIBUICAO_CLIENT_MODE !== 'real' || String(cStat || '').trim() !== '656') {
      return;
    }
    const actorHash = this.getPointQueryActorHash(cnpjConsulta, ambiente);
    const counters = await this.readPointQueryQuotaStore();
    const entry = counters[actorHash] ?? { timestamps: [] };
    counters[actorHash] = {
      ...entry,
      blockedUntil: Date.now() + NfeService.SEFAZ_DFE_COOLDOWN_MS
    };
    await this.writePointQueryQuotaStore(counters);
  }

  private async getOfficialPointQueryRestrictionUntil(
    cnpjConsulta: string,
    ambiente: NfeAmbiente
  ): Promise<Date | null> {
    if (process.env.NFE_DISTRIBUICAO_CLIENT_MODE !== 'real') {
      return null;
    }
    const actorHash = this.getPointQueryActorHash(cnpjConsulta, ambiente);
    const counters = await this.readPointQueryQuotaStore();
    const blockedUntil = Number(counters[actorHash]?.blockedUntil || 0);
    return blockedUntil > Date.now() ? new Date(blockedUntil) : null;
  }

  private async applyOfficialPointQueryRestriction(
    cnpjConsulta: string,
    ambiente: NfeAmbiente,
    cStat?: string,
    xMotivo?: string
  ): Promise<void> {
    const normalizedCStat = String(cStat || '').trim();
    if (process.env.NFE_DISTRIBUICAO_CLIENT_MODE !== 'real' || normalizedCStat !== '656') {
      return;
    }
    const control = await this.prisma.nfeSyncControle.findFirst({
      where: { cnpjConsulta: this.normalizeCnpj(cnpjConsulta), ambiente }
    });
    if (control) {
      await this.registerSefazDfeCooldown(
        control,
        '656',
        this.sanitizeSefazDiagnosticText(xMotivo) ?? undefined
      );
    } else {
      await this.recordOfficialPointQueryRestriction(cnpjConsulta, ambiente, normalizedCStat);
    }
  }

  private async consultarPorChaveComLimiteOficial(
    params: Parameters<NfeDistribuicaoClient['consultarPorChave']>[0]
  ): Promise<NfeDistribuicaoResult> {
    await this.reserveOfficialPointQuery(params.cnpjConsulta, params.ambiente);
    const result = await this.distribuicaoClient.consultarPorChave(params);
    await this.applyOfficialPointQueryRestriction(params.cnpjConsulta, params.ambiente, result.cStat, result.xMotivo);
    return result;
  }

  private async consultarPorNsuComLimiteOficial(
    params: Parameters<NfeDistribuicaoClient['consultarPorNsu']>[0]
  ): Promise<NfeDistribuicaoResult> {
    await this.reserveOfficialPointQuery(params.cnpjConsulta, params.ambiente);
    const result = await this.distribuicaoClient.consultarPorNsu(params);
    await this.applyOfficialPointQueryRestriction(params.cnpjConsulta, params.ambiente, result.cStat, result.xMotivo);
    return result;
  }

  private getSefazDfeIncrementalCooldownMessage(message?: string | null): 'cStat137' | 'sem_avanco' | null {
    const normalizedMessage = String(message || '');
    if (/\bcstat\s*[:=]?\s*137\b/i.test(normalizedMessage)) {
      return 'cStat137';
    }
    if (/sem avan[cç](?:o|ar)(?: o| do) nsu/i.test(normalizedMessage)) {
      return 'sem_avanco';
    }
    return null;
  }

  private describeSefazDfeCooldown(cooldownUntil: Date): string {
    const formattedUntil = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      dateStyle: 'short',
      timeStyle: 'short'
    }).format(cooldownUntil);
    return `A consulta SEFAZ esta pausada ate ${formattedUntil} (horario de Brasilia) para evitar novo bloqueio por consumo indevido.`;
  }

  private parseSefazCpfHistoricalBackfill(message?: string | null): SefazCpfHistoricalBackfill | null {
    const match = String(message || '').match(/\[\[SEFAZ_CPF_BACKFILL\|([0-9]+)\|([0-9]+)\|(\d{4}-\d{2}-\d{2})\|(\d{4}-\d{2}-\d{2})(?:\|([\w-]{1,64}))?\]\]/);
    if (!match) {
      return null;
    }
    try {
      return {
        nextNsu: BigInt(match[1]),
        maxNsu: BigInt(match[2]),
        dataInicio: match[3],
        dataFim: match[4],
        certificateId: match[5] || undefined
      };
    } catch {
      return null;
    }
  }

  private formatSefazCpfHistoricalBackfill(state: SefazCpfHistoricalBackfill): string {
    const certificateSuffix = state.certificateId ? `|${state.certificateId}` : '';
    return `[[SEFAZ_CPF_BACKFILL|${state.nextNsu.toString()}|${state.maxNsu.toString()}|${state.dataInicio}|${state.dataFim}${certificateSuffix}]]`;
  }

  private async persistSefazCpfHistoricalBackfill(
    control: Pick<NfeSyncControle, 'id' | 'cnpjConsulta' | 'ambiente' | 'ultimaExecucao' | 'ultimaMensagem'>,
    marker: string,
    message: string,
    pauseForHour = false
  ): Promise<void> {
    const now = new Date();
    const storedMessage = `${message} ${marker}`;
    await this.prisma.nfeSyncControle.updateMany({
      where: { id: control.id },
      data: {
        ...(pauseForHour ? { ultimaExecucao: now } : {}),
        ultimaMensagem: storedMessage
      }
    });
    control.ultimaMensagem = storedMessage;
    if (pauseForHour) {
      control.ultimaExecucao = now;
    }
  }

  private async registerSefazDfeCooldown(
    control: Pick<NfeSyncControle, 'id' | 'cnpjConsulta' | 'ambiente' | 'ultimaExecucao' | 'ultimaMensagem'>,
    cStat: '137' | '656' | 'sem_avanco',
    reason?: string,
    progressMarker?: string
  ): Promise<Date> {
    const now = new Date();
    const cooldownUntil = new Date(now.getTime() + NfeService.SEFAZ_DFE_COOLDOWN_MS);
    if (cStat === '656') {
      await this.recordOfficialPointQueryRestriction(control.cnpjConsulta, control.ambiente, cStat);
    }
    const baseMessage = cStat === 'sem_avanco'
      ? `Consulta SEFAZ sem avancar o NSU: ${reason || ''}. ${this.describeSefazDfeCooldown(cooldownUntil)}`
      : `cStat ${cStat} - ${reason || (cStat === '137' ? 'Sem novos documentos' : 'Consumo indevido')}. ${this.describeSefazDfeCooldown(cooldownUntil)}`;
    const message = `${baseMessage}${progressMarker ? ` ${progressMarker}` : ''}`;
    await this.prisma.nfeSyncControle.updateMany({
      where: { id: control.id },
      data: {
        ultimaExecucao: now,
        ultimaMensagem: message
      }
    });
    await this.prisma.nfeSyncControle.update({
      where: { id: control.id },
      data: {
        status: cStat === '137' ? NfeSyncStatus.ativo : NfeSyncStatus.erro_api
      }
    });
    control.ultimaExecucao = now;
    control.ultimaMensagem = message;
    return cooldownUntil;
  }

  private async findActiveCertificateOrThrow(
    clienteId: string,
    estabelecimentoId: string,
    cnpjConsulta: string,
    preferredCertificateId?: string
  ): Promise<Pick<Certificado, 'id'>> {
    const documentType = this.getDocumentTypeLabel(cnpjConsulta);
    const cpfActor = this.isCpf(cnpjConsulta);
    const cpfEstablishments = cpfActor
      ? await this.prisma.clienteEstabelecimento.findMany({
          where: { clienteId, cnpj: this.normalizeCnpj(cnpjConsulta), ativo: true },
          select: { id: true }
        })
      : [];
    const cpfEstablishmentIds = cpfEstablishments.map((item) => item.id);
    const now = new Date();
    const certificates = await this.prisma.certificado.findMany({
      where: {
        ativo: true,
        AND: [
          {
            OR: [
              ...(preferredCertificateId ? [{ id: preferredCertificateId }] : []),
              ...(cpfActor
                ? [{ clienteId, estabelecimentoId: { in: cpfEstablishmentIds } }]
                : [{ clienteId, estabelecimentoId }]),
              {
                clienteId,
                estabelecimentoId: null,
                cnpjTitular: cnpjConsulta
              }
            ]
          },
          {
            OR: [{ validadeFim: null }, { validadeFim: { gt: now } }]
          }
        ]
      },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        clienteId: true,
        nome: true,
        estabelecimentoId: true,
        cnpjTitular: true,
        arquivoCriptografadoPath: true
      }
    });

    const holderMatchesActor = (item: Pick<Certificado, 'cnpjTitular'>) =>
      this.normalizeCnpj(item.cnpjTitular) === this.normalizeCnpj(cnpjConsulta);
    const certificate = preferredCertificateId
      ? certificates.find((item) => item.id === preferredCertificateId)
      : cpfActor
        ? certificates.find((item) => item.estabelecimentoId === estabelecimentoId && holderMatchesActor(item)) ??
          certificates.find((item) => cpfEstablishmentIds.includes(item.estabelecimentoId || '') && holderMatchesActor(item)) ??
          certificates.find((item) => item.estabelecimentoId === null && holderMatchesActor(item))
        : certificates.find((item) => item.estabelecimentoId === estabelecimentoId) ??
          certificates.find((item) => item.estabelecimentoId === null);

    if (!certificate) {
      if (preferredCertificateId) {
        throw new BadRequestException(`O certificado selecionado nao esta ativo e vinculado ao CPF ${cnpjConsulta}.`);
      }
      if (cpfActor && certificates.some((item) => item.estabelecimentoId === estabelecimentoId)) {
        throw new BadRequestException('Existe certificado vinculado ao estabelecimento, mas o titular nao corresponde ao CPF consultado. Selecione ou cadastre o certificado correto.');
      }
      throw new BadRequestException(`Nenhum certificado ativo e valido encontrado para o ${documentType} ${cnpjConsulta}`);
    }

    const belongsToProducer =
      holderMatchesActor(certificate) ||
      (certificate.clienteId === clienteId && certificate.estabelecimentoId === estabelecimentoId);
    if (cpfActor && !holderMatchesActor(certificate)) {
      throw new BadRequestException('O titular do certificado selecionado nao corresponde ao CPF consultado.');
    }
    if (preferredCertificateId && !belongsToProducer) {
      throw new BadRequestException(`O certificado selecionado nao pertence ao CPF ${cnpjConsulta}.`);
    }

    const certificateFileExists = await this.storage.hasObject(certificate.arquivoCriptografadoPath);
    if (!certificateFileExists) {
      throw new BadRequestException(
        `Arquivo do certificado selecionado (${certificate.nome || certificate.id}) nao encontrado no storage local para o ${documentType} ${cnpjConsulta}. Caminho esperado: ${certificate.arquivoCriptografadoPath}. Recadastre ou restaure esse certificado.`
      );
    }

    return { id: certificate.id };
  }

  private assertInitialCaptureResult(
    result: Pick<NfeDistribuicaoResult, 'cStat' | 'xMotivo' | 'maxNsu' | 'ultNsu'>,
    cnpjConsulta: string
  ): void {
    const documentType = this.getDocumentTypeLabel(cnpjConsulta);
    const normalizedCStat = String(result.cStat || '').trim();
    if (!['137', '138'].includes(normalizedCStat)) {
      throw new BadRequestException(
        `Distribuicao NF-e retornou cStat ${normalizedCStat || 'desconhecido'} para o ${documentType} ${cnpjConsulta}. ${result.xMotivo || 'Sem xMotivo.'}`
      );
    }

    if (result.maxNsu <= 0n && result.ultNsu <= 0n) {
      throw new BadRequestException(
        `Distribuicao NF-e nao retornou NSU base valido para o ${documentType} ${cnpjConsulta}. cStat ${normalizedCStat}: ${result.xMotivo || 'Sem xMotivo.'}`
      );
    }
  }

  private resolveCUfAutorFromEstablishment(establishment: {
    municipioCodigoIbge?: string | null;
    cnpj?: string | null;
  }): string | undefined {
    const configured = String(process.env.NFE_DISTRIBUICAO_CUF_AUTOR || '').replace(/\D/g, '');
    if (configured.length === 2) {
      return configured;
    }

    const digits = String(establishment?.municipioCodigoIbge || '').replace(/\D/g, '');
    return digits.length >= 2 ? digits.slice(0, 2) : undefined;
  }

  private toTenantDocument<T extends { clienteId: string; estabelecimentoId: string }>(document: T, clienteId: string): T {
    const withLinks = document as T & { vinculos?: Array<Record<string, any>> };
    const link = withLinks.vinculos?.find((item) => item.clienteId === clienteId);
    if (!link && document.clienteId !== clienteId) {
      throw new NotFoundException('NF-e nao encontrada para o cliente informado');
    }
    const base = { ...withLinks } as Record<string, any>;
    delete base.vinculos;
    if (!link) return base as T;
    return {
      ...base,
      clienteId: link.clienteId,
      estabelecimentoId: link.estabelecimentoId,
      tipoRelacao: link.tipoRelacao ?? (document as any).tipoRelacao,
      nsu: link.nsu ?? (document as any).nsu,
      origem: link.origem ?? (document as any).origem,
      estabelecimento: link.estabelecimento ?? (document as any).estabelecimento
    } as unknown as T;
  }

  private getSyncSourceMode(): NfeSyncSourceMode {
    const mode = String(process.env.NFE_SYNC_SOURCE_MODE || '').trim().toLowerCase();
    if (mode === 'dominio') {
      return 'dominio';
    }
    if (mode === 'dominio_chave') {
      return 'dominio_chave';
    }
    return 'distribuicao';
  }

  private isCpf(value?: string | null): boolean {
    return this.normalizeCnpj(value)?.length === 11;
  }

  private isCnpj(value?: string | null): boolean {
    return this.normalizeCnpj(value)?.length === 14;
  }

  private getDocumentTypeLabel(value?: string | null): 'CPF' | 'CNPJ' {
    return this.isCpf(value) ? 'CPF' : 'CNPJ';
  }

  private mergeActivationResults(
    clienteId: string,
    ambiente: NfeAmbiente,
    results: NfeSyncActivationResult[]
  ): NfeSyncActivationResult {
    const controlesInicializados = results.reduce((total, result) => total + result.controlesInicializados, 0);
    const controlesReativados = results.reduce((total, result) => total + result.controlesReativados, 0);
    return {
      clienteId,
      ambiente,
      controlesCriadosOuReativados: controlesInicializados + controlesReativados,
      controlesInicializados,
      controlesReativados,
      falhas: results.reduce((total, result) => total + result.falhas, 0),
      detalhes: results.flatMap((result) => result.detalhes)
    };
  }

  private usesDominioSyncSource(): boolean {
    return this.getSyncSourceMode() !== 'distribuicao';
  }

  private isDominioXmlSyncSource(): boolean {
    return this.getSyncSourceMode() === 'dominio';
  }

  private isDominioChaveSyncSource(): boolean {
    return this.getSyncSourceMode() === 'dominio_chave';
  }

  private assertManualDownloadByKeyEnabled(): void {
    if (!this.usesDominioSyncSource()) {
      throw new BadRequestException(
        'O download manual por chave exige NFE_SYNC_SOURCE_MODE configurado para uma origem da Dominio.'
      );
    }
  }

  private extractModeloFromChave(chaveAcesso?: string | null): string | undefined {
    const normalized = this.normalizeChaveAcesso(chaveAcesso);
    if (!normalized || normalized.length < 22) {
      return undefined;
    }

    return normalized.slice(20, 22);
  }

  private shouldSkipDownloadByKeyForExistingDocument(
    existing:
      | {
          xmlCompletoDisponivel: boolean;
          resumoDisponivel: boolean;
          modelo: string | null;
          schemaDoc: string | null;
        }
      | null,
    modelo?: string
  ): boolean {
    if (!existing) {
      return false;
    }

    const isCte = modelo === '57' || existing.modelo === '57' || this.isCteSchemaDoc(existing.schemaDoc);
    if (isCte) {
      return existing.xmlCompletoDisponivel || existing.resumoDisponivel;
    }

    return existing.xmlCompletoDisponivel;
  }

  private extractPrimaryNumeroNfe(documents: NfeDistribuicaoDocument[]): string | undefined {
    for (const document of documents) {
      try {
        return this.parser.inspect(document.xml).numeroNfe;
      } catch {
        continue;
      }
    }

    return undefined;
  }

  private extractPrimarySerie(documents: NfeDistribuicaoDocument[]): string | undefined {
    for (const document of documents) {
      try {
        return this.parser.inspect(document.xml).serie;
      } catch {
        continue;
      }
    }

    return undefined;
  }

  private toSafeCatalogoCursor(value?: bigint | null): number {
    if (!value || value <= 0n) {
      return 0;
    }

    const asNumber = Number(value);
    if (!Number.isSafeInteger(asNumber) || asNumber < 0) {
      throw new Error(`Cursor da Dominio fora do intervalo seguro: ${value.toString()}`);
    }

    return asNumber;
  }

  private decodeXml(xmlBase64: string): string {
    const buffer = Buffer.from(xmlBase64, 'base64');
    const declarationPreview = buffer.toString('latin1', 0, Math.min(buffer.length, 256));
    const declaredEncoding = declarationPreview.match(/encoding=["']([^"']+)["']/i)?.[1]?.trim().toLowerCase();

    if (declaredEncoding && ['iso-8859-1', 'latin1', 'windows-1252'].includes(declaredEncoding)) {
      return buffer.toString('latin1');
    }

    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      return buffer.toString('latin1');
    }
  }

  private normalizeCnpj(value?: string | null): string | undefined {
    if (!value) {
      return undefined;
    }

    const digits = value.replace(/\D/g, '');
    return digits || undefined;
  }

  private normalizeChaveAcesso(value?: string | null): string | undefined {
    if (!value) {
      return undefined;
    }

    const digits = value.replace(/\D/g, '');
    return digits.length === 44 ? digits : undefined;
  }

  private normalizeSearchText(value?: string | null): string {
    return String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  private toTimestamp(value?: Date | null): number {
    return value instanceof Date ? value.getTime() : 0;
  }

  private toDateKey(value?: Date | null): string {
    return value instanceof Date ? value.toISOString() : '';
  }

  private toSafeFileName(value?: string | null): string {
    return (
      String(value || 'arquivo')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80)
        .toLowerCase() || 'arquivo'
    );
  }

  private toDecimal(value?: string): Prisma.Decimal | undefined {
    if (!value) {
      return undefined;
    }

    return new Prisma.Decimal(value.replace(',', '.'));
  }

  private parsePositiveNumberEnv(name: string, fallback: number): number {
    const raw = process.env[name];
    if (!raw) {
      return fallback;
    }

    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }

  private parseBoundedIntegerEnv(name: string, fallback: number, min: number, max: number): number {
    const raw = process.env[name];
    if (!raw) {
      return fallback;
    }

    const parsed = Number.parseInt(raw, 10);
    if (!Number.isInteger(parsed)) {
      return fallback;
    }

    return Math.min(max, Math.max(min, parsed));
  }

  private formatTime(hour: number, minute: number): string {
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  }

  private toErrorMessage(error: unknown): string {
    if (error instanceof Error && error.message) {
      return error.message;
    }

    return 'erro inesperado';
  }

  private normalizeScopeId(value?: string | null): string | null {
    if (typeof value !== 'string') {
      return null;
    }

    const normalized = value.trim();
    return normalized || null;
  }
}
