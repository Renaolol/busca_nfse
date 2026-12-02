import { NfeXmlParserService } from '../nfe-xml-parser.service';

describe('NfeXmlParserService', () => {
  const service = new NfeXmlParserService();

  it('extrai somente itens ICMS60, incluindo valores de retencao', () => {
    const xml = `<NFe><infNFe><det nItem="1"><prod><cProd>A</cProd><vProd>100.00</vProd></prod><imposto><ICMS><ICMS00><CST>00</CST></ICMS00></ICMS></imposto></det><det nItem="2"><prod><cProd>OLEO</cProd><xProd>OLEO DE MOTOR</xProd><NCM>27101932</NCM><CFOP>5656</CFOP><qCom>2.0000</qCom><vUnCom>635.60</vUnCom><vProd>1271.20</vProd><vDesc>31.78</vDesc></prod><imposto><ICMS><ICMS60><orig>0</orig><CST>60</CST><vBCSTRet>1354.50</vBCSTRet><pST>17.0026</pST><vICMSSubstituto>0.00</vICMSSubstituto><vICMSSTRet>230.30</vICMSSTRet></ICMS60></ICMS></imposto></det><det nItem="3"><prod><cProd>B</cProd><xProd>OLEO</xProd><vProd>720.63</vProd><vDesc>18.02</vDesc></prod><imposto><ICMS><ICMS60><orig>0</orig><CST>60</CST><vICMSSTRet>130.56</vICMSSTRet></ICMS60></ICMS></imposto></det></infNFe></NFe>`;
    const items = service.extractCst060Items(xml);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ itemNumero: 2, codigoProduto: 'OLEO', valorProduto: 1271.2, desconto: 31.78, vICMSSTRet: 230.3 });
    expect(items[1]).toMatchObject({ itemNumero: 3, valorProduto: 720.63, desconto: 18.02, vICMSSTRet: 130.56 });
  });

  it('parseia XML completo de NF-e', () => {
    const parsed = service.parse(`<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe">
  <NFe>
    <infNFe Id="NFe35260612345678000199550010000001231000001231">
      <ide>
        <mod>55</mod>
        <serie>1</serie>
        <nNF>123</nNF>
        <tpAmb>2</tpAmb>
        <dhEmi>2026-06-29T10:00:00-03:00</dhEmi>
      </ide>
      <emit><CNPJ>12345678000199</CNPJ><IE>123456789</IE><xNome>Emitente Teste</xNome></emit>
      <dest>
        <CNPJ>99888777000166</CNPJ>
        <IE>987654321</IE>
        <xNome>Destinatario Teste</xNome>
        <enderDest>
          <xLgr>Rua Principal</xLgr>
          <nro>123</nro>
          <xCpl>Sala 2</xCpl>
          <xBairro>Centro</xBairro>
          <xMun>Sao Paulo</xMun>
          <UF>SP</UF>
          <CEP>89700000</CEP>
        </enderDest>
      </dest>
      <total><ICMSTot><vNF>199.90</vNF></ICMSTot></total>
    </infNFe>
  </NFe>
  <protNFe><infProt><cStat>100</cStat><dhRecbto>2026-06-29T10:00:01-03:00</dhRecbto></infProt></protNFe>
</nfeProc>`);

    expect(parsed).toMatchObject({
      chaveAcesso: '35260612345678000199550010000001231000001231',
      numeroNfe: '123',
      serie: '1',
      modelo: '55',
      tpAmb: '2',
      cnpjEmitente: '12345678000199',
      ieEmitente: '123456789',
      razaoSocialEmitente: 'Emitente Teste',
      cnpjDestinatario: '99888777000166',
      ieDestinatario: '987654321',
      razaoSocialDestinatario: 'Destinatario Teste',
      destinatarioEnderecoLogradouro: 'Rua Principal',
      destinatarioEnderecoNumero: '123',
      destinatarioEnderecoComplemento: 'Sala 2',
      destinatarioEnderecoBairro: 'Centro',
      destinatarioEnderecoMunicipio: 'Sao Paulo',
      destinatarioEnderecoUf: 'SP',
      destinatarioEnderecoCep: '89700000',
      valorTotal: '199.90',
      schemaDoc: 'procNFe_v4.00',
      contentType: 'completo'
    });
  });

  it('mantem data de emissao separada da data de autorizacao do protocolo', () => {
    const parsed = service.parse(`<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe">
  <historicoImportacao><dhRecbto>2026-08-01T08:00:00-03:00</dhRecbto></historicoImportacao>
  <NFe>
    <infNFe Id="NFe35260705867856000182550070001327501003399509">
      <ide>
        <mod>55</mod>
        <serie>7</serie>
        <nNF>132750</nNF>
        <dhEmi>2026-07-31T21:12:00-03:00</dhEmi>
      </ide>
      <emit><CNPJ>05867856000182</CNPJ><xNome>AUTO POSTO MONTE CARLO ONDA VERDE LTDA</xNome></emit>
      <dest><CNPJ>00907302000148</CNPJ><xNome>BAIERLE E BAIERLE LTDA</xNome></dest>
      <total><ICMSTot><vNF>2943.45</vNF></ICMSTot></total>
    </infNFe>
  </NFe>
  <protNFe><infProt><cStat>100</cStat><dhRecbto>2026-07-31T21:12:31-03:00</dhRecbto></infProt></protNFe>
</nfeProc>`);

    expect(parsed.numeroNfe).toBe('132750');
    expect(parsed.dataEmissao?.toISOString()).toBe('2026-08-01T00:12:00.000Z');
    expect(parsed.dataAutorizacao?.toISOString()).toBe('2026-08-01T00:12:31.000Z');
  });

  it('parseia emissao em agosto e autorizacao posterior em setembro sem trocar as datas', () => {
    const parsed = service.parse(`<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe">
  <NFe>
    <infNFe Id="NFe41260809428424000126550050002928671603343500">
      <ide>
        <mod>55</mod>
        <serie>5</serie>
        <nNF>292867</nNF>
        <dhEmi>2026-08-31T16:06:00-03:00</dhEmi>
      </ide>
      <emit><CNPJ>09428424000126</CNPJ><xNome>POSTO ALDO MARINGA LTDA</xNome></emit>
      <dest><CNPJ>00907302000148</CNPJ><xNome>BAIERLE BAIERLE LTDA</xNome></dest>
      <total><ICMSTot><vNF>1935.42</vNF></ICMSTot></total>
    </infNFe>
  </NFe>
  <protNFe><infProt><cStat>100</cStat><dhRecbto>2026-09-02T11:46:47-03:00</dhRecbto></infProt></protNFe>
</nfeProc>`);

    expect(parsed.numeroNfe).toBe('292867');
    expect(parsed.dataEmissao?.toISOString()).toBe('2026-08-31T19:06:00.000Z');
    expect(parsed.dataAutorizacao?.toISOString()).toBe('2026-09-02T14:46:47.000Z');
  });

  it('parseia resumo resNFe', () => {
    const parsed = service.parse(`<?xml version="1.0" encoding="UTF-8"?>
<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
  <chNFe>35260612345678000199550010000001231000001231</chNFe>
  <CNPJ>12345678000199</CNPJ>
  <xNome>Fornecedor Resumo</xNome>
  <dhEmi>2026-06-29T10:00:00-03:00</dhEmi>
  <vNF>88.15</vNF>
  <cSitNFe>1</cSitNFe>
</resNFe>`);

    expect(parsed).toMatchObject({
      chaveAcesso: '35260612345678000199550010000001231000001231',
      cnpjEmitente: '12345678000199',
      razaoSocialEmitente: 'Fornecedor Resumo',
      valorTotal: '88.15',
      schemaDoc: 'resNFe_v1.01',
      contentType: 'resumo'
    });
  });

  it('usa dhRecbto do resumo resNFe como data de autorizacao para validar prazo de Ciencia', () => {
    const parsed = service.parse(`<?xml version="1.0" encoding="UTF-8"?>
<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
  <chNFe>35260612345678000199550010000001231000001231</chNFe>
  <CNPJ>12345678000199</CNPJ>
  <xNome>Fornecedor Resumo</xNome>
  <dhEmi>2026-06-29T10:00:00-03:00</dhEmi>
  <dhRecbto>2026-06-29T10:02:00-03:00</dhRecbto>
  <vNF>88.15</vNF>
  <cSitNFe>1</cSitNFe>
</resNFe>`);

    expect(parsed.dataAutorizacao?.toISOString()).toBe('2026-06-29T13:02:00.000Z');
  });

  it('parseia CPF do emitente no resumo resNFe e preserva zeros a esquerda', () => {
    const parsed = service.parse(`<?xml version="1.0" encoding="UTF-8"?>
<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
  <chNFe>35260612345678000199550010000001231000001231</chNFe>
  <CPF>00186102097</CPF>
  <xNome>Produtor Rural</xNome>
  <IE>251040852</IE>
  <dhEmi>2026-06-29T10:00:00-03:00</dhEmi>
  <vNF>88.15</vNF>
  <cSitNFe>1</cSitNFe>
</resNFe>`);

    expect(parsed).toMatchObject({
      cnpjEmitente: '00186102097',
      razaoSocialEmitente: 'Produtor Rural',
      contentType: 'resumo'
    });
  });

  it('inspeciona numero da NF-e mesmo sem chave de acesso valida', () => {
    const inspected = service.inspect(`<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe">
  <NFe>
    <infNFe>
      <ide>
        <mod>55</mod>
        <serie>7</serie>
        <nNF>456</nNF>
      </ide>
    </infNFe>
  </NFe>
</nfeProc>`);

    expect(inspected).toEqual({
      chaveAcesso: undefined,
      numeroNfe: '456',
      serie: '7',
      modelo: '55'
    });
  });

  it('classifica CT-e e rejeita parse no fluxo de NF-e', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<cteProc xmlns="http://www.portalfiscal.inf.br/cte" versao="4.00">
  <CTe>
    <infCte Id="CTe42260795849600000135570010000319691243772228">
      <ide>
        <mod>57</mod>
        <serie>1</serie>
        <nCT>31969</nCT>
        <dhEmi>2026-07-04T08:45:12-03:00</dhEmi>
      </ide>
    </infCte>
  </CTe>
  <protCTe><infProt><chCTe>42260795849600000135570010000319691243772228</chCTe></infProt></protCTe>
</cteProc>`;

    expect(service.classify(xml)).toEqual({
      documentType: 'cte',
      schemaDoc: 'cteProc_v4.00',
      contentType: 'completo'
    });
    expect(() => service.parse(xml)).toThrow('XML de CT-e informado no fluxo de NF-e');
  });

  it('classifica e parseia evento de cancelamento de NF-e', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<procEventoNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">
  <evento versao="1.00">
    <infEvento Id="ID1101113526061234567800019955001000000123100000123101">
      <cOrgao>35</cOrgao>
      <tpAmb>1</tpAmb>
      <CNPJ>12345678000199</CNPJ>
      <chNFe>35260612345678000199550010000001231000001231</chNFe>
      <dhEvento>2026-07-13T14:10:00-03:00</dhEvento>
      <tpEvento>110111</tpEvento>
      <nSeqEvento>1</nSeqEvento>
      <detEvento versao="1.00">
        <descEvento>Cancelamento</descEvento>
        <xJust>Cancelamento homologado</xJust>
      </detEvento>
    </infEvento>
  </evento>
</procEventoNFe>`;

    expect(service.classify(xml)).toEqual({
      documentType: 'nfe',
      schemaDoc: 'procEventoNFe_v1.00',
      contentType: 'evento'
    });
    expect(service.parseEvento(xml)).toMatchObject({
      documentType: 'nfe',
      chaveAcesso: '35260612345678000199550010000001231000001231',
      tipoEvento: '110111',
      tpAmb: '1',
      descricao: 'Cancelamento',
      numeroSequencial: '1',
      schemaDoc: 'procEventoNFe_v1.00',
      isCancelamento: true
    });
    expect(() => service.parse(xml)).toThrow('XML de evento informado no fluxo de NF-e');
  });

  it('classifica e parseia evento de CT-e', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<procEventoCTe xmlns="http://www.portalfiscal.inf.br/cte" versao="4.00">
  <eventoCTe versao="4.00">
    <infEvento Id="ID1101114226079584960000013557001000031969124377222801">
      <cOrgao>42</cOrgao>
      <tpAmb>1</tpAmb>
      <CNPJ>12345678000199</CNPJ>
      <chCTe>42260795849600000135570010000319691243772228</chCTe>
      <dhEvento>2026-07-13T14:15:00-03:00</dhEvento>
      <tpEvento>110111</tpEvento>
      <nSeqEvento>1</nSeqEvento>
      <detEvento versaoEvento="4.00">
        <descEvento>Cancelamento</descEvento>
      </detEvento>
    </infEvento>
  </eventoCTe>
</procEventoCTe>`;

    expect(service.classify(xml)).toEqual({
      documentType: 'cte',
      schemaDoc: 'procEventoCTe_v4.00',
      contentType: 'evento'
    });
    expect(service.parseEvento(xml)).toMatchObject({
      documentType: 'cte',
      chaveAcesso: '42260795849600000135570010000319691243772228',
      tipoEvento: '110111',
      tpAmb: '1',
      descricao: 'Cancelamento',
      numeroSequencial: '1',
      schemaDoc: 'procEventoCTe_v4.00',
      isCancelamento: true
    });
  });

  it('classifica resEvento como resumo de evento de NF-e', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<resEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
  <cOrgao>35</cOrgao><CNPJ>12345678000199</CNPJ>
  <chNFe>35260612345678000199550010000001231000001231</chNFe>
  <dhEvento>2026-07-13T14:10:00-03:00</dhEvento><tpEvento>110111</tpEvento>
  <nSeqEvento>1</nSeqEvento><xEvento>Cancelamento</xEvento>
  <dhRegEvento>2026-07-13T14:11:00-03:00</dhRegEvento><nProt>135260000000001</nProt>
</resEvento>`;

    expect(service.classify(xml)).toEqual({
      documentType: 'nfe', schemaDoc: 'resEvento_v1.01', contentType: 'evento'
    });
    expect(service.parseEvento(xml)).toMatchObject({
      documentType: 'nfe',
      chaveAcesso: '35260612345678000199550010000001231000001231',
      tipoEvento: '110111',
      descricao: 'Cancelamento',
      cnpjAutor: '12345678000199',
      numeroSequencial: '1',
      schemaDoc: 'resEvento_v1.01',
      isCancelamento: true
    });
  });

  it('rejeita XML desconhecido mesmo que contenha uma chave de acesso', () => {
    expect(() => service.parse('<retorno><chNFe>35260612345678000199550010000001231000001231</chNFe></retorno>'))
      .toThrow('XML desconhecido ou sem schema reconhecido para NF-e');
  });
});

