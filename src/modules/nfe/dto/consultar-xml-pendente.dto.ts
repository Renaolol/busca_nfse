import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class ConsultarXmlPendenteDto {
  @ApiProperty()
  @IsUUID()
  clienteId!: string;

  @ApiProperty()
  @IsUUID()
  estabelecimentoId!: string;
}
