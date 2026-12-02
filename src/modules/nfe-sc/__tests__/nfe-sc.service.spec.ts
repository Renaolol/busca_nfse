import { NfeAmbiente, NfeSyncStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { NfeScService } from '../nfe-sc.service';

describe('NfeScService', () => {
  const prisma = {
    cliente: { findUnique: jest.fn() },
    clienteEstabelecimento: { findFirst: jest.fn(), findMany: jest.fn() },
    certificado: { findFirst: jest.fn() },
    nfeScSyncControle: { findUnique: jest.fn(), upsert: jest.fn() }
  };
  const nfeService = {};
  const client = {};
const service = new NfeScService(prisma as unknown as PrismaService, nfeService as never, client as never);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.cliente.findUnique.mockResolvedValue({ id: 'cliente-1' });
    prisma.clienteEstabelecimento.findFirst.mockResolvedValue({
      id: 'estab-nova',
      clienteId: 'cliente-1',
      cnpj: '52998224725',
      inscricaoEstadual: '251040852',
      ativo: true
    });
    prisma.clienteEstabelecimento.findMany.mockResolvedValue([{ id: 'estab-original' }, { id: 'estab-nova' }]);
    prisma.certificado.findFirst.mockResolvedValue({ id: 'cert-novo' });
    prisma.nfeScSyncControle.findUnique.mockResolvedValue({
      id: 'controle-1',
      estabelecimentoId: 'estab-original',
      ultimoNsuConsultado: 42n,
      indAtor: 3,
      status: NfeSyncStatus.ativo
    });
    prisma.nfeScSyncControle.upsert.mockImplementation(async (args: { update: Record<string, unknown> }) => ({
      id: 'controle-1',
      estabelecimentoId: args.update.estabelecimentoId,
      ultimoNsuConsultado: 42n,
      status: NfeSyncStatus.ativo
    }));
  });

  it('preserva cursor e estabelecimento âncora ao trocar propriedade ou certificado', async () => {
    const result = await service.configure({
      clienteId: 'cliente-1',
      estabelecimentoId: 'estab-nova',
      certificadoId: 'cert-novo',
      ambiente: NfeAmbiente.producao,
      indAtor: 3,
      autorizacaoContabilistaConfirmada: true
    }, 'admin-1');

    expect(prisma.certificado.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        AND: expect.arrayContaining([
          { OR: [{ estabelecimentoId: { in: ['estab-original', 'estab-nova'] } }, { estabelecimentoId: null }] }
        ])
      })
    }));
    expect(prisma.nfeScSyncControle.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: expect.objectContaining({ estabelecimentoId: 'estab-original', certificadoId: 'cert-novo' })
    }));
    expect(result).toMatchObject({ estabelecimentoId: 'estab-original', ultimoNsuConsultado: '42' });
  });
});
