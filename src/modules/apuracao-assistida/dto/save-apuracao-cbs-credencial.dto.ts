import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class SaveApuracaoCBSCredencialDto {
  @ApiProperty({ maxLength: 120, description: 'Nome interno para identificar o escritório, procurador ou empresa titular.' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  nome!: string;

  @ApiPropertyOptional({ description: 'Client ID. Em atualização, pode ser omitido para manter o valor atual.' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  clientId?: string;

  @ApiPropertyOptional({ description: 'Client Secret. Em atualização, pode ser omitido para manter o valor atual.' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  clientSecret?: string;

  @ApiProperty({ enum: ['producao', 'producao_restrita'], default: 'producao_restrita' })
  @IsIn(['producao', 'producao_restrita'])
  ambiente!: 'producao' | 'producao_restrita';

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  ativo?: boolean;
}
