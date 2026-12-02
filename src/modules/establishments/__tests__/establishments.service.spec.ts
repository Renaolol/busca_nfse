import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { CepLookupClient } from '../../../integrations/cep-lookup/cep-lookup.types';
import { PrismaService } from '../../../prisma/prisma.service';
import { EstablishmentsService } from '../establishments.service';

describe('EstablishmentsService', () => {
  const prisma = {
    cliente: { findUnique: jest.fn() },
    clienteEstabelecimento: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn()
    }
  };
  const cepLookupClient: CepLookupClient = { lookup: jest.fn() };
  const service = new EstablishmentsService(prisma as unknown as PrismaService, cepLookupClient);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.cliente.findUnique.mockResolvedValue({ id: 'cliente-1', cnpj: '12345678000199' });
    prisma.clienteEstabelecimento.findFirst.mockResolvedValue(null);
  });

  it('cria estabelecimento normalizando CEP e UF', async () => {
    prisma.clienteEstabelecimento.create.mockResolvedValue({ id: 'est-1' });

    await service.create('cliente-1', {
      cnpj: '12345678000199',
      cep: '88.010-000',
      uf: 'sc'
    });

    expect(prisma.clienteEstabelecimento.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ clienteId: 'cliente-1', cnpj: '12345678000199', cep: '88010000', uf: 'SC', ativo: true })
    });
  });

  it('retorna conflito legivel para CNPJ repetido no cliente', async () => {
    prisma.clienteEstabelecimento.findFirst.mockResolvedValue({ id: 'est-1' });

    await expect(service.create('cliente-1', { cnpj: '12345678000199' })).rejects.toThrow(ConflictException);
    expect(prisma.clienteEstabelecimento.create).not.toHaveBeenCalled();
  });

  it('cadastra propriedade de produtor rural com CPF e IE normalizada', async () => {
    prisma.cliente.findUnique.mockResolvedValue({ id: 'cliente-1', cnpj: '52998224725' });
    prisma.clienteEstabelecimento.create.mockResolvedValue({ id: 'propriedade-2' });

    await service.create('cliente-1', {
      cnpj: '52998224725',
      inscricaoEstadual: '  sc-251040852 ',
      razaoSocial: 'Propriedade Rural'
    });

    expect(prisma.clienteEstabelecimento.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        clienteId: 'cliente-1',
        cnpj: '52998224725',
        inscricaoEstadual: 'SC-251040852'
      })
    }));
  });

  it('exige IE e o mesmo CPF do cliente para cadastrar outra propriedade rural', async () => {
    prisma.cliente.findUnique.mockResolvedValue({ id: 'cliente-1', cnpj: '52998224725' });
    await expect(service.create('cliente-1', { cnpj: '52998224725', razaoSocial: 'Sem IE' }))
      .rejects.toThrow(BadRequestException);
    await expect(service.create('cliente-1', { cnpj: '12345678901', inscricaoEstadual: '123', razaoSocial: 'Outro CPF' }))
      .rejects.toThrow(BadRequestException);
    expect(prisma.clienteEstabelecimento.create).not.toHaveBeenCalled();
  });

  it('mapeia conflito de CPF + IE duplicados para HTTP 409', async () => {
    prisma.cliente.findUnique.mockResolvedValue({ id: 'cliente-1', cnpj: '52998224725' });
    prisma.clienteEstabelecimento.create.mockRejectedValue({ code: 'P2002' });

    await expect(service.create('cliente-1', {
      cnpj: '52998224725',
      inscricaoEstadual: '251040852',
      razaoSocial: 'Propriedade duplicada'
    })).rejects.toThrow(ConflictException);
  });

  it('atualiza a IE da propriedade existente de produtor rural', async () => {
    prisma.clienteEstabelecimento.findUnique.mockResolvedValue({
      id: 'propriedade-1',
      clienteId: 'cliente-1',
      cnpj: '52998224725'
    });
    prisma.clienteEstabelecimento.update.mockResolvedValue({
      id: 'propriedade-1',
      inscricaoEstadual: 'SC-251040852'
    });

    await service.update('propriedade-1', { inscricaoEstadual: ' sc-251040852 ' }, 'cliente-1');

    expect(prisma.clienteEstabelecimento.update).toHaveBeenCalledWith({
      where: { id: 'propriedade-1' },
      data: expect.objectContaining({ inscricaoEstadual: 'SC-251040852' })
    });
  });

  it('busca o endereco e o codigo IBGE por CEP', async () => {
    (cepLookupClient.lookup as jest.Mock).mockResolvedValue({
      cep: '88010000',
      logradouro: 'Rua dos Ilheus',
      bairro: 'Centro',
      municipioNome: 'Florianopolis',
      municipioCodigoIbge: '4205407',
      uf: 'SC'
    });

    const result = await service.lookupCep('88010-000');

    expect(cepLookupClient.lookup).toHaveBeenCalledWith('88010000');
    expect(result.municipioCodigoIbge).toBe('4205407');
  });

  it('rejeita CEP invalido sem consultar o adapter', async () => {
    await expect(service.lookupCep('123')).rejects.toThrow(BadRequestException);
    expect(cepLookupClient.lookup).not.toHaveBeenCalled();
  });

  it('retorna 404 para CEP nao localizado', async () => {
    (cepLookupClient.lookup as jest.Mock).mockResolvedValue(null);

    await expect(service.lookupCep('00000000')).rejects.toThrow(NotFoundException);
  });

  it('retorna erro de servico indisponivel quando ViaCEP falha', async () => {
    (cepLookupClient.lookup as jest.Mock).mockRejectedValue(new Error('timeout'));

    await expect(service.lookupCep('88010000')).rejects.toThrow(ServiceUnavailableException);
  });
});
