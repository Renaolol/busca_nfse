import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiAcceptedResponse, ApiCreatedResponse, ApiOkResponse, ApiParam, ApiTags } from '@nestjs/swagger';
import { AuthenticatedRequest } from '../auth/auth.types';
import { Roles } from '../auth/decorators/roles.decorator';
import { TenantScope } from '../auth/decorators/tenant-scope.decorator';
import { ApuracaoAssistidaService } from './apuracao-assistida.service';
import { ApuracaoCBSConfiguracaoDto, ApuracaoCBSCredencialDto, ApuracaoCBSLoteDto, ApuracaoCBSLotesPageDto } from './dto/apuracao-cbs-response.dto';
import { ListApuracaoCBSLotesQueryDto } from './dto/list-apuracao-cbs-lotes-query.dto';
import { SaveApuracaoCBSConfiguracaoDto } from './dto/save-apuracao-cbs-configuracao.dto';
import { SaveApuracaoCBSCredencialDto } from './dto/save-apuracao-cbs-credencial.dto';
import { StartApuracaoCBSLoteDto } from './dto/start-apuracao-cbs-lote.dto';

@ApiTags('apuracao-assistida')
@Controller('apuracao-assistida')
export class ApuracaoAssistidaController {
  constructor(private readonly apuracaoAssistidaService: ApuracaoAssistidaService) {}

  @Get('configuracoes')
  @Roles('admin', 'comum', 'cliente')
  @TenantScope({ source: 'query', key: 'clienteId', injectWhenMissing: true })
  @ApiOkResponse({ type: ApuracaoCBSConfiguracaoDto, isArray: true })
  listConfiguracoes(@Query() query: ListApuracaoCBSLotesQueryDto) {
    return this.apuracaoAssistidaService.listConfiguracoes(query.clienteId);
  }

  @Get('credenciais')
  @Roles('admin', 'comum')
  @ApiOkResponse({ type: ApuracaoCBSCredencialDto, isArray: true })
  listCredenciais() {
    return this.apuracaoAssistidaService.listCredenciais();
  }

  @Post('credenciais')
  @Roles('admin', 'comum')
  @ApiCreatedResponse({ type: ApuracaoCBSCredencialDto })
  createCredencial(@Body() dto: SaveApuracaoCBSCredencialDto) {
    return this.apuracaoAssistidaService.saveCredencial(null, dto);
  }

  @Put('credenciais/:id')
  @Roles('admin', 'comum')
  @ApiParam({ name: 'id', description: 'ID do perfil de credencial compartilhado.' })
  @ApiOkResponse({ type: ApuracaoCBSCredencialDto })
  updateCredencial(@Param('id') id: string, @Body() dto: SaveApuracaoCBSCredencialDto) {
    return this.apuracaoAssistidaService.saveCredencial(id, dto);
  }

  @Put('configuracoes/:clienteId')
  @Roles('admin', 'comum', 'cliente')
  @TenantScope({ source: 'params', key: 'clienteId', required: true })
  @ApiParam({ name: 'clienteId', description: 'ID do cliente cadastrado no app.' })
  @ApiOkResponse({ type: ApuracaoCBSConfiguracaoDto })
  saveConfiguracao(@Param('clienteId') clienteId: string, @Body() dto: SaveApuracaoCBSConfiguracaoDto, @Req() request: AuthenticatedRequest) {
    return this.apuracaoAssistidaService.saveConfiguracao(clienteId, dto, request.authUser!);
  }

  @Post('lotes')
  @HttpCode(202)
  @Roles('admin', 'comum', 'cliente')
  @TenantScope({ source: 'body', key: 'clienteId', injectWhenMissing: true })
  @ApiAcceptedResponse({ type: ApuracaoCBSLoteDto })
  startBatch(@Body() dto: StartApuracaoCBSLoteDto, @Req() request: AuthenticatedRequest) {
    return this.apuracaoAssistidaService.startBatch(dto, request.authUser!);
  }

  @Get('lotes')
  @Roles('admin', 'comum', 'cliente')
  @TenantScope({ source: 'query', key: 'clienteId', injectWhenMissing: true })
  @ApiOkResponse({ type: ApuracaoCBSLotesPageDto })
  listLotes(@Query() query: ListApuracaoCBSLotesQueryDto) {
    return this.apuracaoAssistidaService.listLotes(query.clienteId, query.limit);
  }

  @Get('lotes/:id')
  @Roles('admin', 'comum', 'cliente')
  @TenantScope({ source: 'query', key: 'clienteId', injectWhenMissing: true })
  @ApiParam({ name: 'id', description: 'ID do lote de consultas.' })
  @ApiOkResponse({ type: ApuracaoCBSLoteDto })
  getLote(@Param('id') id: string, @Query() query: ListApuracaoCBSLotesQueryDto) {
    return this.apuracaoAssistidaService.getLote(id, query.clienteId);
  }

  @Get('solicitacoes/:id/resultado')
  @Roles('admin', 'comum', 'cliente')
  @TenantScope({ source: 'query', key: 'clienteId', injectWhenMissing: true })
  @ApiParam({ name: 'id', description: 'ID da solicitacao CBS concluida.' })
  @ApiOkResponse({ type: Object, description: 'Arquivo JSON de retorno da Receita Federal.' })
  getResultado(@Param('id') id: string, @Query() query: ListApuracaoCBSLotesQueryDto) {
    return this.apuracaoAssistidaService.getResultado(id, query.clienteId);
  }
}
