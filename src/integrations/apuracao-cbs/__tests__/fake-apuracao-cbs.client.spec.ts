import { FakeApuracaoCBSClient } from '../fake-apuracao-cbs.client';

describe('FakeApuracaoCBSClient', () => {
  it('mantem o tipo e a raiz de CNPJ de cada ticket independente', async () => {
    const client = new FakeApuracaoCBSClient();
    const debitos = await client.iniciarSolicitacao({ ambiente: 'producao_restrita', tipo: 'debitos', cnpjBase: '12345678', token: 'token' });
    const creditos = await client.iniciarSolicitacao({ ambiente: 'producao_restrita', tipo: 'creditos', cnpjBase: 'ABCDEFGH', token: 'token' });

    const debitosUrl = await client.obterUrlDownload({ ambiente: 'producao_restrita', tiqueteSolicitacao: debitos.tiqueteSolicitacao, token: 'token' });
    const creditosUrl = await client.obterUrlDownload({ ambiente: 'producao_restrita', tiqueteSolicitacao: creditos.tiqueteSolicitacao, token: 'token' });
    const debitosPayload = JSON.parse((await client.baixarArquivo(debitosUrl.urlAssinada)).toString('utf8'));
    const creditosPayload = JSON.parse((await client.baixarArquivo(creditosUrl.urlAssinada)).toString('utf8'));

    expect(debitosPayload.ni).toBe('12345678');
    expect(debitosPayload.apuracao[0]).toHaveProperty('debitos');
    expect(creditosPayload.ni).toBe('ABCDEFGH');
    expect(creditosPayload.apuracao[0]).toHaveProperty('creditos');
  });
});
