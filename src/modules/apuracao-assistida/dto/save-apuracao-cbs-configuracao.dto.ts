import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class SaveApuracaoCBSConfiguracaoDto {
  @ApiPropertyOptional({ nullable: true, description: 'ID de um perfil de credencial compartilhado. Null ou omitido mantém a credencial própria quando compatível.' })
  @IsOptional()
  @IsUUID('4')
  credencialId?: string | null;

  @ApiPropertyOptional({ description: 'Client ID da Receita Integra. Pode ser omitido ao manter uma credencial existente.' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  clientId?: string;

  @ApiPropertyOptional({ description: 'Client Secret da Receita Integra. Pode ser omitido ao manter uma credencial existente.' })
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
