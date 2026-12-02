import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsEmail, IsInt, IsOptional, IsString, Matches, Min } from 'class-validator';

export class CreateClientDto {
  @ApiProperty()
  @IsString()
  razaoSocial!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  nomeFantasia?: string;

  @ApiProperty({ description: 'CPF com 11 ou CNPJ com 14 digitos numericos' })
  @IsString()
  @Matches(/^(?:\d{11}|\d{14})$/)
  cnpj!: string;

  @ApiPropertyOptional({ description: 'Inscricao municipal do estabelecimento principal' })
  @IsOptional()
  @IsString()
  inscricaoMunicipal?: string;

  @ApiPropertyOptional({ description: 'Inscricao estadual do estabelecimento principal, usada para identificar propriedades rurais' })
  @IsOptional()
  @IsString()
  inscricaoEstadual?: string;

  @ApiPropertyOptional({ description: 'Logradouro do estabelecimento principal' })
  @IsOptional()
  @IsString()
  logradouro?: string;

  @ApiPropertyOptional({ description: 'Bairro do estabelecimento principal' })
  @IsOptional()
  @IsString()
  bairro?: string;

  @ApiPropertyOptional({ description: 'CEP do estabelecimento principal' })
  @IsOptional()
  @IsString()
  cep?: string;

  @ApiPropertyOptional({ description: 'UF do estabelecimento principal' })
  @IsOptional()
  @IsString()
  uf?: string;

  @ApiPropertyOptional({ description: 'Codigo IBGE do municipio do estabelecimento principal' })
  @IsOptional()
  @IsString()
  municipioCodigoIbge?: string;

  @ApiPropertyOptional({ description: 'Municipio do estabelecimento principal' })
  @IsOptional()
  @IsString()
  municipioNome?: string;

  @ApiPropertyOptional({ description: 'Responsavel interno pelo cliente' })
  @IsOptional()
  @IsString()
  responsavelInterno?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  emailResponsavel?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  telefone?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  ativo?: boolean;

  @ApiPropertyOptional({ default: true, description: 'Controla se o cliente participa das rotinas de busca de NF-e' })
  @IsOptional()
  @IsBoolean()
  nfeHabilitado?: boolean;

  @ApiPropertyOptional({ description: 'Codigo da empresa no Dominio/Contabil, usado para preencher a exportacao Dominio automaticamente' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  codigoEmpresaDominio?: number;
}
