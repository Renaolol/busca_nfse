import { RealApuracaoCBSClient } from '../real-apuracao-cbs.client';

describe('RealApuracaoCBSClient', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('usa OAuth client credentials e envia consulta assincrona com CNPJ base', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'token-cbs', expires_in: 3600 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ tiqueteSolicitacao: 'ticket-1', tEASegundos: 15 }), { status: 200 }));
    global.fetch = fetchMock as typeof fetch;
    const client = new RealApuracaoCBSClient();

    const token = await client.obterToken({ credentialFingerprint: 'fingerprint-1', clientId: 'id-teste', clientSecret: 'secret-teste' });
    const result = await client.iniciarSolicitacao({ ambiente: 'producao_restrita', tipo: 'debitos', cnpjBase: '12345678', token });

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.receitafederal.gov.br/token');
    expect(String(fetchMock.mock.calls[0][1]?.body)).toContain('client_id=id-teste');
    expect(String(fetchMock.mock.calls[0][1]?.body)).toContain('client_secret=secret-teste');
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.receitafederal.gov.br/prr-apuracao-cbs/v2/debitos/12345678');
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({ Authorization: 'Bearer token-cbs' });
    expect(fetchMock.mock.calls[1][1]?.body).toBe(JSON.stringify({ urlRetorno: '' }));
    expect(result).toEqual({ tiqueteSolicitacao: 'ticket-1', tempoEstimadoSegundos: 15 });
  });

  it('identifica a etapa e preserva os detalhes devolvidos pela Receita em erros OAuth', async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'invalid_client', error_description: 'Client authentication failed' }), { status: 400 })) as typeof fetch;
    const client = new RealApuracaoCBSClient();

    await expect(client.obterToken({ credentialFingerprint: 'fingerprint-erro', clientId: 'id-teste', clientSecret: 'secret-teste' }))
      .rejects.toMatchObject({
        codigo: 'invalid_client',
        httpStatus: 400,
        etapa: 'autenticacao',
        message: 'Autenticacao do token: Client authentication failed (HTTP 400)'
      });
  });

  it('baixa URL assinada sem encaminhar o token OAuth e aceita storage AWS ou governamental', async () => {
    const fetchMock = jest.fn().mockImplementation(() => Promise.resolve(new Response('{"apuracao":[]}', { status: 200 })));
    global.fetch = fetchMock as typeof fetch;
    const client = new RealApuracaoCBSClient();

    const result = await client.baixarArquivo('https://bucket.s3.us-east-1.amazonaws.com/resultado?signature=private');
    const govResult = await client.baixarArquivo('https://storage.exemplo.gov.br/arquivo?signature=private');

    expect(result.toString('utf8')).toBe('{"apuracao":[]}');
    expect(govResult.toString('utf8')).toBe('{"apuracao":[]}');
    expect(fetchMock.mock.calls[0][1]?.headers).toBeUndefined();
    expect(fetchMock.mock.calls[1][1]?.headers).toBeUndefined();
    await expect(client.baixarArquivo('https://example.com/resultado')).rejects.toThrow('URL assinada usa um host HTTPS nao autorizado');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('preserva o Retry-After devolvido em um HTTP 429', async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
      status: 429,
      headers: { 'Retry-After': '120' }
    })) as typeof fetch;
    const client = new RealApuracaoCBSClient();

    await expect(client.consultarSituacao({ ambiente: 'producao_restrita', tiqueteSolicitacao: 'ticket-429', token: 'token-cbs' }))
      .rejects.toMatchObject({ httpStatus: 429, etapa: 'status', retryAfterMs: 120_000 });
  });
});
