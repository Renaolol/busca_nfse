import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsOptional, IsUUID } from 'class-validator';

export class StartApuracaoCBSLoteDto {
  @ApiPropertyOptional({ description: 'IDs dos clientes selecionados. Sem IDs, o lote inclui todos os clientes ativos com CBS habilitada.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  clienteIds?: string[];

  @ApiPropertyOptional({ description: 'Injetado automaticamente para usuarios de cliente.' })
  @IsOptional()
  @IsUUID('4')
  clienteId?: string;
}
