import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { CryptoService } from '../../shared/crypto.service';
import { LocalStorageService } from '../../storage/storage.service';
import { ApuracaoCBSClient, ApuracaoCBSError } from '../../../integrations/apuracao-cbs/apuracao-cbs.types';
import { ApuracaoAssistidaService } from '../apuracao-assistida.service';

describe('ApuracaoAssistidaService', () => {
  const originalMasterKey = process.env.CERT_MASTER_KEY;
  let service: ApuracaoAssistidaService;
  let prisma: {
    cliente: { findUnique: jest.Mock };
    apuracaoCBSCredencial: { findUnique: jest.Mock; findMany: jest.Mock; create: jest.Mock; update: jest.Mock };
    apuracaoCBSConfiguracao: { findUnique: jest.Mock; findMany: jest.Mock; count: jest.Mock; upsert: jest.Mock };
    apuracaoCBSLote: { findUnique: jest.Mock; update: jest.Mock };
    apuracaoCBSSolicitacao: { findMany: jest.Mock; findUnique: jest.Mock; update: jest.Mock; updateMany: jest.Mock };
    apuracaoCBSQuota: { findUnique: jest.Mock; create: jest.Mock; updateMany: jest.Mock };
  };
  let storage: { putObject: jest.Mock };
  let cbsClient: { limparToken: jest.Mock };

  beforeEach(() => {
    process.env.CERT_MASTER_KEY = 'test-master-key-para-apuracao-cbs';
    prisma = {
      cliente: { findUnique: jest.fn() },
      apuracaoCBSCredencial: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
      apuracaoCBSConfiguracao: { findUnique: jest.fn(), findMany: jest.fn(), count: jest.fn(), upsert: jest.fn() },
      apuracaoCBSLote: { findUnique: jest.fn(), update: jest.fn() },
      apuracaoCBSSolicitacao: { findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
      apuracaoCBSQuota: { findUnique: jest.fn(), create: jest.fn(), updateMany: jest.fn() }
    };
    storage = { putObject: jest.fn() };
    cbsClient = { limparToken: jest.fn() };
    service = new ApuracaoAssistidaService(
      prisma as unknown as PrismaService,
      new CryptoService(),
      storage as unknown as LocalStorageService,
      cbsClient as unknown as ApuracaoCBSClient
    );
  });

  afterAll(() => {
    if (originalMasterKey === undefined) delete process.env.CERT_MASTER_KEY;
    else process.env.CERT_MASTER_KEY = originalMasterKey;
  });

  it('cifra Client ID e Secret, preserva raiz alfanumerica e nao devolve segredos', async () => {
    const cliente = { id: 'cliente-1', razaoSocial: 'Empresa Teste', cnpj: 'AB.CD.EF12/0001-90' };
    prisma.cliente.findUnique.mockResolvedValue(cliente);
    prisma.apuracaoCBSConfiguracao.findUnique.mockResolvedValue(null);
    prisma.apuracaoCBSConfiguracao.upsert.mockImplementation(async (args) => ({
      id: 'config-1',
      clienteId: args.where.clienteId,
      cnpjBase: args.create.cnpjBase,
      ambiente: args.create.ambiente,
      ativo: args.create.ativo,
      clientIdCriptografado: args.create.clientIdCriptografado,
      clientSecretCriptografado: args.create.clientSecretCriptografado,
      updatedAt: new Date('2026-12-18T12:00:00.000Z'),
      cliente
    }));

    const result = await service.saveConfiguracao('cliente-1', {
      clientId: 'client-id-secreto',
      clientSecret: 'client-secret-secreto',
      ambiente: 'producao_restrita',
      ativo: true
    }, { userId: 'user-1', username: 'admin', role: 'admin', sessionId: 'session-1', sessionExpiresAt: '2026-12-19T12:00:00.000Z' });

    const savedArgs = prisma.apuracaoCBSConfiguracao.upsert.mock.calls[0][0];
    expect(savedArgs.create.cnpjBase).toBe('ABCDEF12');
    expect(savedArgs.create.clientIdCriptografado).not.toBe('client-id-secreto');
    expect(savedArgs.create.clientSecretCriptografado).not.toBe('client-secret-secreto');
    expect(new CryptoService().decrypt(savedArgs.create.clientIdCriptografado).toString()).toBe('client-id-secreto');
    expect(new CryptoService().decrypt(savedArgs.create.clientSecretCriptografado).toString()).toBe('client-secret-secreto');
    expect(result).toMatchObject({ clienteId: 'cliente-1', cnpjBase: 'ABCDEF12', credenciaisConfiguradas: true });
    expect(result).not.toHaveProperty('clientId');
    expect(result).not.toHaveProperty('clientSecret');
    expect(cbsClient.limparToken).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{64}$/));
  });

  it('exige as duas credenciais na primeira configuracao', async () => {
    prisma.cliente.findUnique.mockResolvedValue({ id: 'cliente-1', razaoSocial: 'Empresa Teste', cnpj: '12345678000190' });
    prisma.apuracaoCBSConfiguracao.findUnique.mockResolvedValue(null);

    await expect(service.saveConfiguracao('cliente-1', { ambiente: 'producao_restrita' }, { userId: 'user-1', username: 'admin', role: 'admin', sessionId: 'session-1', sessionExpiresAt: '2026-12-19T12:00:00.000Z' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.apuracaoCBSConfiguracao.upsert).not.toHaveBeenCalled();
  });

  it('cifra um perfil compartilhado e nao devolve Client ID ou Secret', async () => {
    prisma.apuracaoCBSCredencial.create.mockImplementation(async (args) => ({
      id: '00000000-0000-4000-8000-000000000001',
      ...args.data,
      updatedAt: new Date('2026-12-19T12:00:00.000Z'),
      _count: { configuracoes: 0 }
    }));

    const result = await service.saveCredencial(null, {
      nome: 'Escritorio contabilidade',
      clientId: 'id-do-escritorio',
      clientSecret: 'secret-do-escritorio',
      ambiente: 'producao_restrita',
      ativo: true
    });

    const savedArgs = prisma.apuracaoCBSCredencial.create.mock.calls[0][0];
    expect(savedArgs.data.clientIdCriptografado).not.toBe('id-do-escritorio');
    expect(savedArgs.data.clientSecretCriptografado).not.toBe('secret-do-escritorio');
    expect(result).toMatchObject({ id: '00000000-0000-4000-8000-000000000001', nome: 'Escritorio contabilidade', empresasAssociadas: 0 });
    expect(result).not.toHaveProperty('clientId');
    expect(result).not.toHaveProperty('clientSecret');
  });

  it('associa uma empresa ao perfil compartilhado sem duplicar os segredos', async () => {
    const crypto = new CryptoService();
    const credential = {
      id: '00000000-0000-4000-8000-000000000001',
      nome: 'Escritorio contabilidade',
      clientIdCriptografado: crypto.encrypt('id-do-escritorio'),
      clientSecretCriptografado: crypto.encrypt('secret-do-escritorio'),
      ambiente: 'producao_restrita',
      ativo: true
    };
    const cliente = { id: 'cliente-1', razaoSocial: 'Empresa Teste', cnpj: '12345678000190' };
    prisma.cliente.findUnique.mockResolvedValue(cliente);
    prisma.apuracaoCBSConfiguracao.findUnique.mockResolvedValue(null);
    prisma.apuracaoCBSCredencial.findUnique.mockResolvedValue(credential);
    prisma.apuracaoCBSConfiguracao.upsert.mockImplementation(async (args) => ({
      id: 'config-1',
      ...args.create,
      updatedAt: new Date('2026-12-19T12:00:00.000Z'),
      cliente,
      credencial: { id: credential.id, nome: credential.nome, ativo: credential.ativo, ambiente: credential.ambiente }
    }));

    const result = await service.saveConfiguracao('cliente-1', {
      credencialId: '00000000-0000-4000-8000-000000000001',
      ambiente: 'producao_restrita',
      ativo: true
    }, { userId: 'user-1', username: 'admin', role: 'admin', sessionId: 'session-1', sessionExpiresAt: '2026-12-19T12:00:00.000Z' });

    const savedArgs = prisma.apuracaoCBSConfiguracao.upsert.mock.calls[0][0];
    expect(savedArgs.create).toMatchObject({ credencialId: '00000000-0000-4000-8000-000000000001', clientIdCriptografado: null, clientSecretCriptografado: null });
    expect(result).toMatchObject({ tipoCredencial: 'compartilhada', credencialId: '00000000-0000-4000-8000-000000000001', credencialNome: 'Escritorio contabilidade' });
  });

  it('filtra solicitacoes e contadores do lote pelo escopo da empresa', async () => {
    const solicitacao = (id: string, clienteId: string) => ({
      id,
      tipo: 'debitos',
      status: 'processando',
      tempoEstimadoSegundos: null,
      codigoErro: null,
      mensagemErro: null,
      resumo: null,
      solicitadoEm: new Date('2026-12-18T12:00:00.000Z'),
      enviadoEm: null,
      concluidoEm: null,
      configuracao: {
        clienteId,
        cnpjBase: clienteId === 'cliente-1' ? '12345678' : '87654321',
        cliente: { id: clienteId, razaoSocial: clienteId, cnpj: '12345678000190' }
      }
    });
    prisma.apuracaoCBSLote.findUnique.mockResolvedValue({
      id: 'lote-1',
      status: 'processando',
      totalEmpresas: 2,
      createdAt: new Date('2026-12-18T12:00:00.000Z'),
      solicitacoes: [solicitacao('sol-1', 'cliente-1'), solicitacao('sol-2', 'cliente-2')]
    });

    const result = await service.getLote('lote-1', 'cliente-1');

    expect(result.totalEmpresas).toBe(1);
    expect(result.totalSolicitacoes).toBe(1);
    expect(result.solicitacoes).toHaveLength(1);
    expect(result.solicitacoes[0].clienteId).toBe('cliente-1');
  });

  it('envia uma consulta, baixa o arquivo e persiste o resumo por competencia', async () => {
    const config = {
      id: 'config-1',
      clienteId: 'cliente-1',
      cnpjBase: '12345678',
      clientIdCriptografado: null,
      clientSecretCriptografado: null,
      credencialId: '00000000-0000-4000-8000-000000000001',
      credencial: {
        id: '00000000-0000-4000-8000-000000000001',
        nome: 'Escritorio contabilidade',
        clientIdCriptografado: new CryptoService().encrypt('client-id'),
        clientSecretCriptografado: new CryptoService().encrypt('client-secret'),
        ambiente: 'producao_restrita',
        ativo: true
      },
      ambiente: 'producao_restrita',
      ativo: true
    };
    const client = {
      obterToken: jest.fn().mockResolvedValue('token-cbs'),
      iniciarSolicitacao: jest.fn().mockResolvedValue({ tiqueteSolicitacao: 'ticket-1', tempoEstimadoSegundos: 30 }),
      consultarSituacao: jest.fn()
        .mockRejectedValueOnce(new ApuracaoCBSError('Consulta do status: API rate limit exceeded (HTTP 429)', 'ERRO_RECEITA_FEDERAL', 429, 'status'))
        .mockResolvedValueOnce({ situacao: 'CONCLUIDA' }),
      obterUrlDownload: jest.fn().mockResolvedValue({ urlAssinada: 'https://bucket.s3.amazonaws.com/file', urlAssinadaExpiraEm: null }),
      baixarArquivo: jest.fn().mockResolvedValue(Buffer.from(JSON.stringify({
        tiqueteSolicitacao: 'ticket-1',
        ni: '12345678000199',
        niConsumidor: '12345678000199',
        geradoEm: '2026-12-18T12:00:00.000Z',
        apuracao: [{ pa: '12/2026', debitos: [{ cbs: { apurado: 12.5, saldoDevedor: 10.25 } }] }]
      })))
    };
    const candidate = { id: 'sol-1', status: 'aguardando', solicitadoEm: new Date('2026-12-18T12:00:00.000Z') };
    let currentStatus = 'aguardando';
    let currentTicket: string | null = null;
    let currentLeaseId: string | null = null;
    let savedRequestData: Record<string, unknown> = {};
    let retryRequestData: Record<string, unknown> = {};
    prisma.apuracaoCBSSolicitacao.findMany.mockImplementation((args) => {
      if (args.where?.loteId) return Promise.resolve([{ status: currentStatus }]);
      return Promise.resolve(currentStatus === 'concluida' ? [] : [{ ...candidate, status: currentStatus }]);
    });
    prisma.apuracaoCBSSolicitacao.findUnique.mockImplementation((args) => {
      if (args.select) return Promise.resolve({ loteId: 'lote-1' });
      return Promise.resolve({
        ...candidate,
        loteId: 'lote-1',
        configuracaoId: 'config-1',
        tipo: 'debitos',
        status: currentStatus,
        leaseId: currentLeaseId,
        tiqueteSolicitacao: currentTicket,
        tentativasConsulta: 0,
        proximaConsultaEm: new Date('2026-12-18T12:00:00.000Z'),
        enviadoEm: currentStatus === 'processando' ? new Date() : null,
        configuracao: config
      });
    });
    prisma.apuracaoCBSSolicitacao.updateMany.mockImplementation((args) => {
      if (args.data.leaseId && args.data.leaseId !== null) currentLeaseId = args.data.leaseId;
      if (args.data.leaseId === null) currentLeaseId = null;
      if (args.data.status) currentStatus = args.data.status;
      if (args.data.codigoErro === 'RATE_LIMIT_RETRY') retryRequestData = args.data;
      return Promise.resolve({ count: 1 });
    });
    prisma.apuracaoCBSSolicitacao.update.mockImplementation((args) => {
      savedRequestData = args.data;
      if (args.data.status) currentStatus = args.data.status;
      if (args.data.tiqueteSolicitacao) currentTicket = args.data.tiqueteSolicitacao;
      return Promise.resolve({});
    });
    prisma.apuracaoCBSQuota.findUnique.mockResolvedValue(null);
    prisma.apuracaoCBSQuota.create.mockResolvedValue({});
    storage.putObject.mockResolvedValue('storage-key');
    service = new ApuracaoAssistidaService(
      prisma as unknown as PrismaService,
      new CryptoService(),
      storage as unknown as LocalStorageService,
      client as unknown as ApuracaoCBSClient
    );

    await service.processPending();
    expect(client.obterToken).toHaveBeenCalledWith(expect.objectContaining({
      clientId: 'client-id',
      clientSecret: 'client-secret',
      credentialFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/)
    }));
    expect(client.iniciarSolicitacao).toHaveBeenCalledWith({ ambiente: 'producao_restrita', tipo: 'debitos', cnpjBase: '12345678', token: 'token-cbs' });
    expect(prisma.apuracaoCBSQuota.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ credentialFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/), tipo: 'debitos', chamadas: 1 })
    });
    expect(currentStatus).toBe('processando');

    await service.processPending();

    expect(client.consultarSituacao).toHaveBeenCalledWith({ ambiente: 'producao_restrita', tiqueteSolicitacao: 'ticket-1', token: 'token-cbs' });
    expect(currentStatus).toBe('processando');
    expect(retryRequestData).toMatchObject({ status: 'processando', codigoErro: 'RATE_LIMIT_RETRY' });
    expect(retryRequestData.proximaConsultaEm).toBeInstanceOf(Date);

    await service.processPending();

    expect(storage.putObject).toHaveBeenCalledWith(expect.stringMatching(/12345678\/sol-1\.json$/), expect.any(Buffer));
    expect(currentStatus).toBe('concluida');
    expect(savedRequestData.resumo).toMatchObject({
      quantidadePeriodos: 1,
      quantidadeRegistros: 1,
      periodos: [{ pa: '12/2026', totalApurado: 12.5, saldoDevedor: 10.25 }]
    });
  });

  it('retoma ticket legado divergente e mostra as duas raizes de CNPJ para diagnostico', async () => {
    const crypto = new CryptoService();
    const config = {
      id: 'config-1',
      clienteId: 'cliente-1',
      cnpjBase: '12345678',
      clientIdCriptografado: crypto.encrypt('client-id'),
      clientSecretCriptografado: crypto.encrypt('client-secret'),
      credencialId: null,
      credencial: null,
      ambiente: 'producao_restrita',
      ativo: true
    };
    const client = {
      obterToken: jest.fn().mockResolvedValue('token-cbs'),
      iniciarSolicitacao: jest.fn(),
      consultarSituacao: jest.fn().mockResolvedValue({ situacao: 'CONCLUIDA' }),
      obterUrlDownload: jest.fn().mockResolvedValue({ urlAssinada: 'https://bucket.s3.amazonaws.com/file', urlAssinadaExpiraEm: null }),
      baixarArquivo: jest.fn().mockResolvedValue(Buffer.from(JSON.stringify({
        tiqueteSolicitacao: 'ticket-legado',
        ni: '87654321',
        niConsumidor: '99999999000199',
        apuracao: []
      })))
    };
    const candidate = { id: 'sol-legada', status: 'erro', solicitadoEm: new Date() };
    let currentLeaseId: string | null = null;
    let failureData: Record<string, unknown> = {};
    prisma.apuracaoCBSSolicitacao.findMany.mockImplementation((args) => {
      if (args.where?.loteId) return Promise.resolve([{ status: 'erro' }]);
      return Promise.resolve([{ ...candidate }]);
    });
    prisma.apuracaoCBSSolicitacao.findUnique.mockImplementation((args) => {
      if (args.select) return Promise.resolve({ loteId: 'lote-1' });
      return Promise.resolve({
        ...candidate,
        loteId: 'lote-1',
        configuracaoId: 'config-1',
        tipo: 'debitos',
        codigoErro: 'CONTRIBUINTE_DIVERGENTE',
        mensagemErro: 'O CNPJ base do arquivo de retorno diverge da configuracao.',
        status: 'erro',
        leaseId: currentLeaseId,
        tiqueteSolicitacao: 'ticket-legado',
        tentativasConsulta: 0,
        enviadoEm: new Date(),
        configuracao: config
      });
    });
    prisma.apuracaoCBSSolicitacao.updateMany.mockImplementation((args) => {
      if (args.data.leaseId && args.data.leaseId !== null) currentLeaseId = args.data.leaseId;
      if (args.data.leaseId === null) currentLeaseId = null;
      if (args.data.codigoErro === 'CNPJ_BASE_RETORNO_DIVERGENTE_CONFIRMADO') failureData = args.data;
      return Promise.resolve({ count: 1 });
    });
    service = new ApuracaoAssistidaService(
      prisma as unknown as PrismaService,
      crypto,
      storage as unknown as LocalStorageService,
      client as unknown as ApuracaoCBSClient
    );

    await service.processPending();

    expect(client.iniciarSolicitacao).not.toHaveBeenCalled();
    expect(client.consultarSituacao).toHaveBeenCalledWith({ ambiente: 'producao_restrita', tiqueteSolicitacao: 'ticket-legado', token: 'token-cbs' });
    expect(failureData).toMatchObject({
      codigoErro: 'CNPJ_BASE_RETORNO_DIVERGENTE_CONFIRMADO',
      mensagemErro: 'CNPJ base no retorno (87654321) diverge do cadastrado (12345678).'
    });
  });

  it('separa pagamentos PCONT de recolhimentos RAD no resumo por competencia', () => {
    const summarize = (service as unknown as {
      summarize: (tipo: 'pagamentos' | 'recolhimentos', payload: Record<string, unknown>) => { periodos: Array<{ pa: string; totalPago: number | null }> };
    }).summarize.bind(service);
    const payload = {
      geradoEm: '2026-12-21T12:00:00.000Z',
      apuracao: [{
        pagamentos: [
          { tipo: 1, composicao: [{ pa: '12/2026', total: 103 }] },
          { tipo: 2, composicao: [{ pa: '12/2026', total: 81.75 }] }
        ]
      }]
    };

    expect(summarize('pagamentos', payload).periodos).toEqual([{ pa: '12/2026', quantidadeRegistros: 1, totalApurado: null, saldoDevedor: null, saldoCredor: null, totalPago: 81.75 }]);
    expect(summarize('recolhimentos', payload).periodos).toEqual([{ pa: '12/2026', quantidadeRegistros: 1, totalApurado: null, saldoDevedor: null, saldoCredor: null, totalPago: 103 }]);
  });
});
