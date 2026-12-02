import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CreateEstablishmentDto {
  @ApiProperty({ description: 'CNPJ com 14 digitos ou CPF com 11 digitos para propriedade de produtor rural' })
  @IsString()
  @Matches(/^(?:\d{11}|\d{14})$/)
  cnpj!: string;

  @ApiPropertyOptional({ description: 'Inscricao estadual da propriedade; obrigatoria para novo estabelecimento vinculado a produtor rural CPF' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  inscricaoEstadual?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  razaoSocial?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  inscricaoMunicipal?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  logradouro?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  bairro?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cep?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  uf?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  municipioCodigoIbge?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  municipioNome?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  ativo?: boolean;
}
