import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiExtraModels, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, getSchemaPath } from '@nestjs/swagger';
import { ClienteScopeQueryDto } from '../../common/dto/cliente-scope-query.dto';
import { TenantScope } from '../auth/decorators/tenant-scope.decorator';
import { DownloadLoteDto } from './dto/download-lote.dto';
import { DownloadLoteResponseDto } from './dto/download-lote-response.dto';
import { DownloadDocumentDto } from './dto/download-document.dto';
import { DashboardStatsQueryDto, DashboardStatsResponseDto } from './dto/dashboard-stats.dto';
import { BuscarCodigoEmpresaDominioDto } from './dto/buscar-codigo-empresa-dominio.dto';
import {
  CreateNfseContaContabilConfigDto,
  ListNfseContaContabilConfigQueryDto,
  NfseContaContabilConfigResponseDto,
  UpdateNfseContaContabilConfigDto
} from './dto/conta-contabil-config.dto';
import { ImportXmlDto } from './dto/import-xml.dto';
import { ExportarLeituraFiscalDominioDto } from './dto/exportar-leitura-fiscal-dominio.dto';
import { NfseLeituraFiscalResponseDto } from './dto/leitura-fiscal.dto';
import { ListNfseGapAuditsQueryDto, NfseGapAuditOverviewRowDto } from './dto/list-gap-audits.dto';
import { NfseNumeracaoValidationDto } from './dto/list-nfse-response.dto';
import {
  CreateNfseNumeracaoExcecaoDto,
  ListNfseNumeracaoExcecoesQueryDto,
  NfseNumeracaoExcecaoResponseDto
} from './dto/numeracao-excecao.dto';
import { QueryNfseDto } from './dto/query-nfse.dto';
import { RecuperarNfsePorDpsDto } from './dto/recuperar-por-dps.dto';
import { RecuperarNfsePorChaveDto } from './dto/recuperar-por-chave.dto';
import { ReprocessarDanfsesDto, ReprocessarDanfsesResponseDto } from './dto/reprocessar-danfses.dto';
import { ReprocessarXmlsDto } from './dto/reprocessar-xmls.dto';
import { SincronizarNfseEventosDto, SincronizarNfseEventosResponseDto } from './dto/sincronizar-eventos.dto';
import { UpdateNfseDocumentNumberingValidationDto } from './dto/update-document-numbering-validation.dto';
import { UpdateNfseValorServicoDto } from './dto/update-nfse-valor-servico.dto';
import { NfseService } from './nfse.service';

@ApiTags('nfse')
@ApiExtraModels(NfseNumeracaoValidationDto)
@Controller('nfse')
export class NfseController {
  constructor(private readonly nfseService: NfseService) {}

  @Get('dashboard-stats')
  @ApiOkResponse({ type: DashboardStatsResponseDto })
  @TenantScope({ source: 'query', key: 'clienteId', injectWhenMissing: true })
  dashboardStats(@Query() query: DashboardStatsQueryDto) {
    return this.nfseService.getDashboardStats(query);
  }

  @Get()
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              valorDescontoIncondicionado: {
                type: 'string',
                nullable: true,
                description: 'Desconto incondicionado extraido do XML. A tela o deduz do valor bruto dos servicos na coluna Valor e no total somado.'
              }
            },
            additionalProperties: true
          }
        },
        total: { type: 'number' },
        page: { type: 'number' },
        pageSize: { type: 'number' },
        totalPages: { type: 'number' },
        validacaoNumeracao: {
          allOf: [{ $ref: getSchemaPath(NfseNumeracaoValidationDto) }]
        }
      }
    }
  })
  @TenantScope({ source: 'query', key: 'clienteId', injectWhenMissing: true })
  findAll(@Query() query: QueryNfseDto) {
    return this.nfseService.findAll(query);
  }

  @Get('auditoria-lacunas')
  @ApiOkResponse({ type: NfseGapAuditOverviewRowDto, isArray: true })
  listGapAudits(@Query() query: ListNfseGapAuditsQueryDto) {
    return this.nfseService.listGapAudits(query);
  }

  @Get('leitura-fiscal')
  @ApiOkResponse({ type: NfseLeituraFiscalResponseDto })
  @TenantScope({ source: 'query', key: 'clienteId', injectWhenMissing: true })
  getLeituraFiscal(@Query() query: QueryNfseDto) {
    return this.nfseService.getLeituraFiscal(query);
  }

  @Post('leitura-fiscal/exportar-dominio')
  @ApiOperation({
    summary: 'Exporta o TXT fiscal de NFS-e para o LeitorXML',
    description:
      'Gera os registros de Entrada ou Servico no Leiaute Dominio Separador. Em Entrada com item 1030, IBS/CBS ficam nos campos proprios do item e nao sao repetidos nos impostos 1020. CFOP fica nos campos 6 do registro 1000 e 34 do 1030; CFPS fica no campo 21 do registro 3000. Descontos de NFS-e tomada sao deduzidos do valor contabil e a base do ISS considera o desconto incondicionado; em Servico, o desconto fica no campo 30 do registro 3000.'
  })
  @ApiOkResponse({ type: DownloadDocumentDto, description: 'Arquivo TXT do LeitorXML retornado em Base64.' })
  @TenantScope({ source: 'body', key: 'clienteId', injectWhenMissing: true })
  exportarLeituraFiscalDominio(@Body() dto: ExportarLeituraFiscalDominioDto) {
    return this.nfseService.exportarLeituraFiscalDominio(dto);
  }

  @Get('numeracao-excecoes')
  @ApiOkResponse({ type: NfseNumeracaoExcecaoResponseDto, isArray: true })
  @TenantScope({ source: 'query', key: 'clienteId', injectWhenMissing: true })
  listNumberingExceptions(@Query() query: ListNfseNumeracaoExcecoesQueryDto) {
    return this.nfseService.listNumberingExceptions(query);
  }

  @Post('numeracao-excecoes')
  @ApiOkResponse({ type: NfseNumeracaoExcecaoResponseDto })
  @TenantScope({ source: 'body', key: 'clienteId', required: true })
  createNumberingException(@Body() dto: CreateNfseNumeracaoExcecaoDto) {
    return this.nfseService.createNumberingException(dto);
  }

  @Delete('numeracao-excecoes/:id')
  @ApiOkResponse({ type: NfseNumeracaoExcecaoResponseDto })
  @ApiQuery({ name: 'clienteId', required: true, description: 'Escopo do cliente para remover a excecao de numeracao' })
  @TenantScope({ source: 'query', key: 'clienteId', required: true })
  deleteNumberingException(@Param('id') id: string, @Query() query: ClienteScopeQueryDto) {
    return this.nfseService.deleteNumberingException(id, query.clienteId);
  }

  @Get('contas-contabeis')
  @ApiOkResponse({ type: NfseContaContabilConfigResponseDto, isArray: true })
  @TenantScope({ source: 'query', key: 'clienteId', injectWhenMissing: true })
  listContaContabilConfigs(@Query() query: ListNfseContaContabilConfigQueryDto) {
    return this.nfseService.listContaContabilConfigs(query);
  }

  @Post('contas-contabeis')
  @ApiOkResponse({ type: NfseContaContabilConfigResponseDto })
  @TenantScope({ source: 'body', key: 'clienteId', required: true })
  createContaContabilConfig(@Body() dto: CreateNfseContaContabilConfigDto) {
    return this.nfseService.createContaContabilConfig(dto);
  }

  @Patch('contas-contabeis/:id')
  @ApiOkResponse({ type: NfseContaContabilConfigResponseDto })
  @ApiQuery({ name: 'clienteId', required: true, description: 'Escopo do cliente para editar a configuracao de conta contabil' })
  @TenantScope({ source: 'query', key: 'clienteId', required: true })
  updateContaContabilConfig(@Param('id') id: string, @Body() dto: UpdateNfseContaContabilConfigDto, @Query() query: ClienteScopeQueryDto) {
    return this.nfseService.updateContaContabilConfig(id, dto, query.clienteId);
  }

  @Delete('contas-contabeis/:id')
  @ApiOkResponse({ type: NfseContaContabilConfigResponseDto })
  @ApiQuery({ name: 'clienteId', required: true, description: 'Escopo do cliente para remover a configuracao de conta contabil' })
  @TenantScope({ source: 'query', key: 'clienteId', required: true })
  deleteContaContabilConfig(@Param('id') id: string, @Query() query: ClienteScopeQueryDto) {
    return this.nfseService.deleteContaContabilConfig(id, query.clienteId);
  }

  @Post('dominio/codigo-empresa')
  @TenantScope({ source: 'body', key: 'clienteId', required: true })
  buscarCodigoEmpresaDominioPorCnpj(@Body() dto: BuscarCodigoEmpresaDominioDto) {
    return this.nfseService.buscarCodigoEmpresaDominioPorCnpj(dto.clienteId);
  }

  @Post(':id/validacao-numeracao')
  @TenantScope({ source: 'body', key: 'clienteId', required: true })
  updateDocumentNumberingValidation(@Param('id') id: string, @Body() dto: UpdateNfseDocumentNumberingValidationDto) {
    return this.nfseService.updateDocumentNumberingValidation(id, dto);
  }

  @Patch(':id/valor-servico')
  @ApiOperation({
    summary: 'Altera manualmente o valor de servico de uma NFS-e elegivel',
    description:
      'Disponivel para NFS-e autorizada com cStat 102 ou nota tomada, autorizada, com valor oficial zerado e emitida pela VR Beneficios ou Empresa Brasileira de Beneficios. Preserva o valor oficial do XML e grava o valor informado como ajuste manual persistente.'
  })
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        valorServico: { type: 'string', nullable: true },
        valorServicoManual: { type: 'string', nullable: true },
        updatedAt: { type: 'string', format: 'date-time' }
      }
    }
  })
  @TenantScope({ source: 'body', key: 'clienteId', required: true })
  updateManualServiceValue(@Param('id') id: string, @Body() dto: UpdateNfseValorServicoDto) {
    return this.nfseService.updateManualServiceValue(id, dto);
  }

  @Get('separadas')
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: {
        cnpjConsulta: { type: 'string' },
        totais: {
          type: 'object',
          properties: {
            emitidas: { type: 'number' },
            tomadas: { type: 'number' }
          }
        },
        validacaoNumeracaoEmitidas: {
          allOf: [{ $ref: getSchemaPath(NfseNumeracaoValidationDto) }]
        },
        emitidas: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: true
          }
        },
        tomadas: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: true
          }
        }
      }
    }
  })
  @TenantScope({ source: 'query', key: 'clienteId', injectWhenMissing: true })
  findSeparated(@Query() query: QueryNfseDto) {
    return this.nfseService.findSeparated(query);
  }

  @Get(':id')
  @ApiQuery({ name: 'clienteId', required: true, description: 'Escopo do cliente para acesso ao documento' })
  @TenantScope({ source: 'query', key: 'clienteId', required: true })
  findOne(@Param('id') id: string, @Query() query: ClienteScopeQueryDto) {
    return this.nfseService.findOne(id, query.clienteId);
  }

  @Get(':id/xml')
  @ApiOkResponse({ type: DownloadDocumentDto })
  @ApiQuery({ name: 'clienteId', required: true, description: 'Escopo do cliente para acesso ao documento' })
  @TenantScope({ source: 'query', key: 'clienteId', required: true })
  getXml(@Param('id') id: string, @Query() query: ClienteScopeQueryDto) {
    return this.nfseService.getXml(id, query.clienteId);
  }

  @Get(':id/danfse')
  @ApiOkResponse({ type: DownloadDocumentDto })
  @ApiQuery({ name: 'clienteId', required: true, description: 'Escopo do cliente para acesso ao documento' })
  @TenantScope({ source: 'query', key: 'clienteId', required: true })
  getDanfse(@Param('id') id: string, @Query() query: ClienteScopeQueryDto) {
    return this.nfseService.getDanfse(id, query.clienteId);
  }

  @Post('importar-xml')
  @TenantScope({ source: 'body', key: 'clienteId', required: true })
  importXml(@Body() dto: ImportXmlDto) {
    return this.nfseService.importXml(dto);
  }

  @Post('recuperar-por-chave')
  @TenantScope({ source: 'body', key: 'clienteId', required: true })
  recuperarPorChave(@Body() dto: RecuperarNfsePorChaveDto) {
    return this.nfseService.recuperarPorChave(dto);
  }

  @Post('recuperar-por-dps')
  @TenantScope({ source: 'body', key: 'clienteId', required: true })
  recuperarPorDps(@Body() dto: RecuperarNfsePorDpsDto) {
    return this.nfseService.recuperarPorDps(dto);
  }

  @Post('download-lote')
  @ApiOkResponse({ type: DownloadLoteResponseDto })
  @TenantScope({ source: 'body', key: 'clienteId', injectWhenMissing: true })
  downloadLote(@Body() dto: DownloadLoteDto) {
    return this.nfseService.downloadLote(dto);
  }

  @Post('reprocessar-xmls')
  @TenantScope({ source: 'body', key: 'clienteId', injectWhenMissing: true })
  reprocessarXmls(@Body() dto: ReprocessarXmlsDto) {
    return this.nfseService.reprocessarXmls(dto);
  }

  @Post('reprocessar-danfses')
  @ApiOkResponse({ type: ReprocessarDanfsesResponseDto })
  @TenantScope({ source: 'body', key: 'clienteId', injectWhenMissing: true })
  reprocessarDanfses(@Body() dto: ReprocessarDanfsesDto) {
    return this.nfseService.reprocessarDanfses(dto);
  }

  @Post('eventos/sincronizar')
  @ApiOkResponse({ type: SincronizarNfseEventosResponseDto })
  @TenantScope({ source: 'body', key: 'clienteId', injectWhenMissing: true })
  sincronizarEventos(@Body() dto: SincronizarNfseEventosDto) {
    return this.nfseService.sincronizarEventos(dto);
  }
}
