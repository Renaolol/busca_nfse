import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ApuracaoCBSCredencialDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  nome!: string;

  @ApiProperty({ enum: ['producao', 'producao_restrita'] })
  ambiente!: 'producao' | 'producao_restrita';

  @ApiProperty()
  ativo!: boolean;

  @ApiProperty()
  empresasAssociadas!: number;

  @ApiProperty()
  atualizadoEm!: string;
}

export class ApuracaoCBSConfiguracaoDto {
  @ApiProperty()
  clienteId!: string;

  @ApiProperty()
  razaoSocial!: string;

  @ApiProperty()
  cnpj!: string;

  @ApiProperty()
  cnpjBase!: string;

  @ApiProperty({ enum: ['producao', 'producao_restrita'] })
  ambiente!: 'producao' | 'producao_restrita';

  @ApiProperty()
  ativo!: boolean;

  @ApiProperty({ enum: ['empresa', 'compartilhada'] })
  tipoCredencial!: 'empresa' | 'compartilhada';

  @ApiPropertyOptional({ nullable: true })
  credencialId!: string | null;

  @ApiPropertyOptional({ nullable: true })
  credencialNome!: string | null;

  @ApiProperty()
  credencialAtiva!: boolean;

  @ApiProperty()
  credenciaisConfiguradas!: boolean;

  @ApiProperty()
  atualizadoEm!: string;
}

export class ApuracaoCBSPeriodoResumoDto {
  @ApiProperty({ description: 'Competencia no formato MM/AAAA, quando presente no retorno.' })
  pa!: string;

  @ApiProperty()
  quantidadeRegistros!: number;

  @ApiPropertyOptional({ nullable: true })
  totalApurado!: number | null;

  @ApiPropertyOptional({ nullable: true })
  saldoDevedor!: number | null;

  @ApiPropertyOptional({ nullable: true })
  saldoCredor!: number | null;

  @ApiPropertyOptional({ nullable: true })
  totalPago!: number | null;
}

export class ApuracaoCBSSolicitacaoDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  clienteId!: string;

  @ApiProperty()
  razaoSocial!: string;

  @ApiProperty()
  cnpj!: string;

  @ApiProperty()
  cnpjBase!: string;

  @ApiProperty({ enum: ['debitos', 'creditos', 'pagamentos', 'recolhimentos'] })
  tipo!: 'debitos' | 'creditos' | 'pagamentos' | 'recolhimentos';

  @ApiProperty({ enum: ['aguardando', 'processando', 'concluida', 'erro', 'expirada', 'limite_diario'] })
  status!: 'aguardando' | 'processando' | 'concluida' | 'erro' | 'expirada' | 'limite_diario';

  @ApiPropertyOptional({ nullable: true })
  tempoEstimadoSegundos!: number | null;

  @ApiPropertyOptional({ nullable: true })
  codigoErro!: string | null;

  @ApiPropertyOptional({ nullable: true })
  mensagemErro!: string | null;

  @ApiPropertyOptional({ type: [ApuracaoCBSPeriodoResumoDto] })
  periodos!: ApuracaoCBSPeriodoResumoDto[];

  @ApiProperty()
  solicitadoEm!: string;

  @ApiPropertyOptional({ nullable: true })
  enviadoEm!: string | null;

  @ApiPropertyOptional({ nullable: true })
  concluidoEm!: string | null;
}

export class ApuracaoCBSLoteDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: ['processando', 'concluido', 'concluido_com_erro', 'erro'] })
  status!: 'processando' | 'concluido' | 'concluido_com_erro' | 'erro';

  @ApiProperty()
  totalEmpresas!: number;

  @ApiProperty()
  totalSolicitacoes!: number;

  @ApiProperty()
  concluidas!: number;

  @ApiProperty()
  pendentes!: number;

  @ApiProperty()
  erros!: number;

  @ApiProperty({ type: [ApuracaoCBSSolicitacaoDto] })
  solicitacoes!: ApuracaoCBSSolicitacaoDto[];

  @ApiProperty()
  criadoEm!: string;
}

export class ApuracaoCBSLotesPageDto {
  @ApiProperty({ type: [ApuracaoCBSLoteDto] })
  items!: ApuracaoCBSLoteDto[];
}
