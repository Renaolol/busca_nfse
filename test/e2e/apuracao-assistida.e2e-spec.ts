import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { ApuracaoAssistidaController } from '../../src/modules/apuracao-assistida/apuracao-assistida.controller';
import { ApuracaoAssistidaService } from '../../src/modules/apuracao-assistida/apuracao-assistida.service';

describe('ApuracaoAssistidaController (e2e)', () => {
  let app: INestApplication;
  const apuracaoService = {
    listConfiguracoes: jest.fn().mockResolvedValue([]),
    listCredenciais: jest.fn().mockResolvedValue([]),
    saveCredencial: jest.fn().mockResolvedValue({ id: '550e8400-e29b-41d4-a716-446655440002', nome: 'Escritorio', ativo: true }),
    saveConfiguracao: jest.fn().mockResolvedValue({ clienteId: '550e8400-e29b-41d4-a716-446655440001', credenciaisConfiguradas: true }),
    startBatch: jest.fn().mockResolvedValue({ id: 'lote-1', totalEmpresas: 1, totalSolicitacoes: 4 }),
    listLotes: jest.fn().mockResolvedValue({ items: [] }),
    getLote: jest.fn().mockResolvedValue({ id: 'lote-1', solicitacoes: [] }),
    getResultado: jest.fn().mockResolvedValue({ ni: '12345678', apuracao: [] })
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ApuracaoAssistidaController],
      providers: [{ provide: ApuracaoAssistidaService, useValue: apuracaoService }]
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidUnknownValues: false }));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('valida ambiente e aceita atualizacao de credenciais CBS', async () => {
    const clienteId = '550e8400-e29b-41d4-a716-446655440001';
    await request(app.getHttpServer())
      .put(`/apuracao-assistida/configuracoes/${clienteId}`)
      .send({ clientId: 'id-teste', clientSecret: 'segredo-teste', ambiente: 'desconhecido', ativo: true })
      .expect(400);
    expect(apuracaoService.saveConfiguracao).not.toHaveBeenCalled();

    await request(app.getHttpServer())
      .put(`/apuracao-assistida/configuracoes/${clienteId}`)
      .send({ clientId: 'id-teste', clientSecret: 'segredo-teste', ambiente: 'producao_restrita', ativo: true })
      .expect(200);
    expect(apuracaoService.saveConfiguracao).toHaveBeenCalledWith(
      clienteId,
      expect.objectContaining({ ambiente: 'producao_restrita' }),
      undefined
    );

    await request(app.getHttpServer())
      .put(`/apuracao-assistida/configuracoes/${clienteId}`)
      .send({ credencialId: '550e8400-e29b-41d4-a716-446655440002', ambiente: 'producao_restrita', ativo: true })
      .expect(200);
    expect(apuracaoService.saveConfiguracao).toHaveBeenLastCalledWith(
      clienteId,
      expect.objectContaining({ credencialId: '550e8400-e29b-41d4-a716-446655440002' }),
      undefined
    );
  });

  it('lista e grava perfis compartilhados sem expor a chamada externa', async () => {
    const credencialId = '550e8400-e29b-41d4-a716-446655440002';
    await request(app.getHttpServer()).get('/apuracao-assistida/credenciais').expect(200, []);
    await request(app.getHttpServer())
      .post('/apuracao-assistida/credenciais')
      .send({ nome: 'Escritorio', clientId: 'id-teste', clientSecret: 'segredo-teste', ambiente: 'producao_restrita' })
      .expect(201);
    expect(apuracaoService.saveCredencial).toHaveBeenCalledWith(null, expect.objectContaining({ nome: 'Escritorio' }));

    await request(app.getHttpServer())
      .put(`/apuracao-assistida/credenciais/${credencialId}`)
      .send({ nome: 'Escritorio', ambiente: 'producao_restrita', ativo: false })
      .expect(200);
    expect(apuracaoService.saveCredencial).toHaveBeenCalledWith(credencialId, expect.objectContaining({ ativo: false }));
  });

  it('cria lote para IDs validos e rejeita identificador malformado', async () => {
    await request(app.getHttpServer())
      .post('/apuracao-assistida/lotes')
      .send({ clienteIds: ['nao-e-uuid'] })
      .expect(400);
    expect(apuracaoService.startBatch).not.toHaveBeenCalled();

    const clienteId = '550e8400-e29b-41d4-a716-446655440001';
    await request(app.getHttpServer()).post('/apuracao-assistida/lotes').send({ clienteIds: [clienteId] }).expect(202);
    expect(apuracaoService.startBatch).toHaveBeenCalledWith({ clienteIds: [clienteId] }, undefined);
  });

  it('expõe lista e resultado sem chamar a API externa no controller', async () => {
    await request(app.getHttpServer()).get('/apuracao-assistida/configuracoes').expect(200, []);
    await request(app.getHttpServer()).get('/apuracao-assistida/lotes?limit=10').expect(200, { items: [] });
    await request(app.getHttpServer()).get('/apuracao-assistida/solicitacoes/sol-1/resultado').expect(200, { ni: '12345678', apuracao: [] });
    expect(apuracaoService.getResultado).toHaveBeenCalledWith('sol-1', undefined);
  });
});
