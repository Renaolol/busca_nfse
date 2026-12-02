import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Cliente, ClienteEstabelecimento, NfeSyncStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateClientDto } from './dto/create-client.dto';
import { UpdateClientDto } from './dto/update-client.dto';

@Injectable()
export class ClientsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    dto: CreateClientDto
  ): Promise<Cliente & { estabelecimentoPrincipal: ClienteEstabelecimento }> {
    const cnpj = dto.cnpj.replace(/\D/g, '');
    const uf = this.normalizeUf(dto.uf);
    const cep = this.normalizeCep(dto.cep);

    return this.prisma.$transaction(async (tx) => {
      const client = await tx.cliente.create({
        data: {
          razaoSocial: dto.razaoSocial,
          nomeFantasia: dto.nomeFantasia,
          cnpj,
          responsavelInterno: dto.responsavelInterno,
          emailResponsavel: dto.emailResponsavel,
          telefone: dto.telefone,
          ativo: dto.ativo ?? true,
          nfeHabilitado: dto.nfeHabilitado ?? true,
          codigoEmpresaDominio: dto.codigoEmpresaDominio
        }
      });

      const estabelecimentoPrincipal = await tx.clienteEstabelecimento.create({
        data: {
          clienteId: client.id,
          cnpj,
          razaoSocial: dto.razaoSocial,
          inscricaoEstadual: this.normalizeIe(dto.inscricaoEstadual) ?? '',
          inscricaoMunicipal: dto.inscricaoMunicipal,
          logradouro: dto.logradouro,
          bairro: dto.bairro,
          cep,
          uf,
          municipioCodigoIbge: dto.municipioCodigoIbge,
          municipioNome: dto.municipioNome,
          ativo: true
        }
      });

      return {
        ...client,
        estabelecimentoPrincipal
      };
    });
  }

  async findAll(clienteId?: string): Promise<Cliente[]> {
    return this.prisma.cliente.findMany({
      where: clienteId
        ? {
            id: clienteId
          }
        : undefined,
      orderBy: { createdAt: 'desc' }
    });
  }

  async findOne(id: string): Promise<Cliente> {
    const client = await this.prisma.cliente.findUnique({ where: { id } });
    if (!client) {
      throw new NotFoundException('Cliente nao encontrado');
    }
    return client;
  }

  async update(id: string, dto: UpdateClientDto): Promise<Cliente> {
    await this.findOne(id);

    const cnpjNormalizado = dto.cnpj?.replace(/\D/g, '');
    const uf = this.normalizeUf(dto.uf);
    const cep = this.normalizeCep(dto.cep);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const updatedClient = await tx.cliente.update({
          where: { id },
          data: {
            razaoSocial: dto.razaoSocial,
            cnpj: cnpjNormalizado,
            nomeFantasia: dto.nomeFantasia,
            responsavelInterno: dto.responsavelInterno,
            emailResponsavel: dto.emailResponsavel,
            telefone: dto.telefone,
            ativo: dto.ativo,
            nfeHabilitado: dto.nfeHabilitado,
            codigoEmpresaDominio: dto.codigoEmpresaDominio
          }
        });

        const principalEstablishment = await tx.clienteEstabelecimento.findFirst({
          where: { clienteId: id },
          orderBy: { createdAt: 'asc' }
        });

        if (principalEstablishment) {
          await tx.clienteEstabelecimento.update({
            where: { id: principalEstablishment.id },
            data: {
              cnpj: cnpjNormalizado,
              razaoSocial: dto.razaoSocial,
              inscricaoEstadual: this.normalizeIe(dto.inscricaoEstadual),
              inscricaoMunicipal: dto.inscricaoMunicipal,
              logradouro: dto.logradouro,
              bairro: dto.bairro,
              cep,
              uf,
              municipioCodigoIbge: dto.municipioCodigoIbge,
              municipioNome: dto.municipioNome
            }
          });
        }

        if (dto.nfeHabilitado === false) {
          await tx.nfeSyncControle.updateMany({
            where: {
              clienteId: id,
              status: {
                in: [NfeSyncStatus.ativo, NfeSyncStatus.erro_api]
              }
            },
            data: {
              status: NfeSyncStatus.pausado,
              ultimaMensagem: 'Busca de NF-e pausada no cadastro do cliente'
            }
          });
        }

        return updatedClient;
      });
    } catch (error) {
      if (this.isPrismaErrorCode(error, 'P2002')) {
        throw new ConflictException('Ja existe um estabelecimento deste cliente com esse documento e inscricao estadual');
      }
      throw error;
    }
  }

  async setActive(id: string, ativo: boolean): Promise<Cliente> {
    await this.findOne(id);
    return this.prisma.cliente.update({
      where: { id },
      data: { ativo }
    });
  }

  async setNfeEnabled(id: string, nfeHabilitado: boolean): Promise<Cliente> {
    await this.findOne(id);

    return this.prisma.$transaction(async (tx) => {
      const client = await tx.cliente.update({
        where: { id },
        data: { nfeHabilitado }
      });

      if (!nfeHabilitado) {
        await tx.nfeSyncControle.updateMany({
          where: {
            clienteId: id,
            status: {
              in: [NfeSyncStatus.ativo, NfeSyncStatus.erro_api]
            }
          },
          data: {
            status: NfeSyncStatus.pausado,
            ultimaMensagem: 'Busca de NF-e pausada no cadastro do cliente'
          }
        });
      }

      return client;
    });
  }

  private normalizeUf(value?: string | null): string | undefined {
    const normalized = String(value || '').trim().toUpperCase();
    return normalized || undefined;
  }

  private normalizeCep(value?: string | null): string | undefined {
    const normalized = String(value || '').replace(/\D/g, '').slice(0, 8);
    return normalized || undefined;
  }

  private normalizeIe(value?: string | null): string | undefined {
    const normalized = String(value || '').trim().toUpperCase();
    return normalized || undefined;
  }

  private isPrismaErrorCode(error: unknown, code: string): boolean {
    return Boolean(error && typeof error === 'object' && 'code' in error && error.code === code);
  }
}
