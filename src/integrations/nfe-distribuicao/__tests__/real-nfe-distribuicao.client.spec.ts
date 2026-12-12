import { gunzipSync, gzipSync } from 'node:zlib';
import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import { NfeAmbiente } from '@prisma/client';
import { SignedXml } from 'xml-crypto';
import { RealNfeDistribuicaoClient } from '../real-nfe-distribuicao.client';
import { NFE_MANIFESTACAO_EVENT_CODES } from '../nfe-manifestacao.types';

function manifestationWsdl(
  operation: 'nfeRecepcaoEvento' | 'nfeRecepcaoEventoNF',
  inputShape: 'string' | 'any'
): string {
  const payloadType = inputShape === 'string'
    ? '<xsd:element name="nfeDadosMsg" type="xsd:string" />'
    : '<xsd:element name="nfeDadosMsg"><xsd:complexType><xsd:sequence><xsd:any minOccurs="0" maxOccurs="unbounded" processContents="lax" /></xsd:sequence></xsd:complexType></xsd:element>';
  return `
    <wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"
      xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/"
      xmlns:xsd="http://www.w3.org/2001/XMLSchema"
      xmlns:tns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4"
      targetNamespace="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">
      <wsdl:types><xsd:schema targetNamespace="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">
        <xsd:element name="${operation}"><xsd:complexType><xsd:sequence>${payloadType}</xsd:sequence></xsd:complexType></xsd:element>
      </xsd:schema></wsdl:types>
      <wsdl:message name="${operation}Input"><wsdl:part name="parameters" element="tns:${operation}" /></wsdl:message>
      <wsdl:portType name="NFeRecepcaoEvento4Soap"><wsdl:operation name="${operation}"><wsdl:input message="tns:${operation}Input" /></wsdl:operation></wsdl:portType>
      <wsdl:binding name="NFeRecepcaoEvento4Soap12" type="tns:NFeRecepcaoEvento4Soap">
        <soap12:binding transport="http://schemas.xmlsoap.org/soap/http" />
        <wsdl:operation name="${operation}"><soap12:operation soapAction="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/${operation}" /></wsdl:operation>
      </wsdl:binding>
    </wsdl:definitions>`;
}

function bareManifestationWsdl(inputShape: 'string' | 'any'): string {
  const payloadType = inputShape === 'string'
    ? 'type="xsd:string"'
    : '<xsd:complexType><xsd:sequence><xsd:any minOccurs="0" maxOccurs="unbounded" processContents="lax" /></xsd:sequence></xsd:complexType>';
  return `
    <wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"
      xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/"
      xmlns:xsd="http://www.w3.org/2001/XMLSchema"
      xmlns:tns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4"
      targetNamespace="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">
      <wsdl:types><xsd:schema targetNamespace="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">
        <xsd:element name="nfeDadosMsg" ${payloadType.startsWith('type=') ? payloadType : ''}>${payloadType.startsWith('<') ? payloadType : ''}</xsd:element>
      </xsd:schema></wsdl:types>
      <wsdl:message name="nfeRecepcaoEventoNFInput"><wsdl:part name="nfeDadosMsg" element="tns:nfeDadosMsg" /></wsdl:message>
      <wsdl:portType name="NFeRecepcaoEvento4Soap"><wsdl:operation name="nfeRecepcaoEventoNF"><wsdl:input message="tns:nfeRecepcaoEventoNFInput" /></wsdl:operation></wsdl:portType>
      <wsdl:binding name="NFeRecepcaoEvento4Soap12" type="tns:NFeRecepcaoEvento4Soap">
        <soap12:binding transport="http://schemas.xmlsoap.org/soap/http" />
        <wsdl:operation name="nfeRecepcaoEventoNF"><soap12:operation soapAction="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEventoNF" /><wsdl:input><soap12:body use="literal" /></wsdl:input></wsdl:operation>
      </wsdl:binding>
    </wsdl:definitions>`;
}

describe('RealNfeDistribuicaoClient', () => {
  it('aplica a raiz ISRG YR somente ao endpoint oficial de manifestacao e preserva TLS validado', () => {
    const originalRejectUnauthorized = process.env.NFE_DISTRIBUICAO_REJECT_UNAUTHORIZED;
    process.env.NFE_DISTRIBUICAO_REJECT_UNAUTHORIZED = 'false';

    try {
      const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
        getTlsTrustOptions(url: URL): { ca?: Array<string | Buffer>; rejectUnauthorized: boolean };
      };
      const manifestation = client.getTlsTrustOptions(
        new URL('https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx')
      );
      const distribution = client.getTlsTrustOptions(
        new URL('https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx')
      );
      const homologation = client.getTlsTrustOptions(
        new URL('https://hom1.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx')
      );
      const otherPath = client.getTlsTrustOptions(new URL('https://www.nfe.fazenda.gov.br/outro-servico'));

      expect(manifestation.rejectUnauthorized).toBe(true);
      expect(manifestation.ca).toHaveLength(rootCertificates.length + 1);
      expect(new X509Certificate(manifestation.ca![rootCertificates.length]).subject).toContain('CN=Root YR');
      expect(homologation).toEqual({ rejectUnauthorized: true });
      expect(distribution).toEqual({ rejectUnauthorized: false });
      expect(otherPath).toEqual({ rejectUnauthorized: false });
    } finally {
      if (originalRejectUnauthorized === undefined) {
        delete process.env.NFE_DISTRIBUICAO_REJECT_UNAUTHORIZED;
      } else {
        process.env.NFE_DISTRIBUICAO_REJECT_UNAUTHORIZED = originalRejectUnauthorized;
      }
    }
  });

  it('extrai retDistDFeInt com docZip compactado em SOAP', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      parseSoapResponse(body: string): {
        cStat?: string;
        xMotivo?: string;
        ultNsu: bigint;
        maxNsu: bigint;
        documents: Array<{
          nsu?: bigint;
          schema: string;
          xml: string;
          chaveAcesso?: string;
        }>;
        documentExtraction: {
          docZipCount: number;
          discardedCount: number;
          schemaCounts: Record<string, number>;
        };
      };
    };

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
  <chNFe>35260612345678000199550010000001231000001231</chNFe>
  <CNPJ>12345678000199</CNPJ>
  <xNome>Fornecedor Teste</xNome>
  <IE>123456789</IE>
  <dhEmi>2026-06-29T10:00:00-03:00</dhEmi>
  <tpNF>0</tpNF>
  <vNF>88.15</vNF>
  <dhRecbto>2026-06-29T10:00:01-03:00</dhRecbto>
  <nProt>135260000000001</nProt>
  <cSitNFe>1</cSitNFe>
</resNFe>`;
    const docZip = gzipSync(Buffer.from(xml, 'utf8')).toString('base64');
    const soap = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope">
  <soap:Body>
    <nfeDistDFeInteresseResponse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">
      <nfeDistDFeInteresseResult>&lt;retDistDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"&gt;&lt;tpAmb&gt;1&lt;/tpAmb&gt;&lt;verAplic&gt;1.7.1&lt;/verAplic&gt;&lt;cStat&gt;138&lt;/cStat&gt;&lt;xMotivo&gt;Documentos localizados&lt;/xMotivo&gt;&lt;dhResp&gt;2026-06-29T10:00:02-03:00&lt;/dhResp&gt;&lt;ultNSU&gt;000000000000011&lt;/ultNSU&gt;&lt;maxNSU&gt;000000000000099&lt;/maxNSU&gt;&lt;loteDistDFeInt&gt;&lt;docZip NSU="000000000000011" schema="resNFe_v1.01.xsd"&gt;${docZip}&lt;/docZip&gt;&lt;/loteDistDFeInt&gt;&lt;/retDistDFeInt&gt;</nfeDistDFeInteresseResult>
    </nfeDistDFeInteresseResponse>
  </soap:Body>
</soap:Envelope>`;

    const result = client.parseSoapResponse(soap);

    expect(result.cStat).toBe('138');
    expect(result.xMotivo).toBe('Documentos localizados');
    expect(result.ultNsu).toBe(11n);
    expect(result.maxNsu).toBe(99n);
    expect(result.documents).toEqual([
      {
        nsu: 11n,
        schema: 'resNFe_v1.01.xsd',
        xml,
        chaveAcesso: '35260612345678000199550010000001231000001231'
      }
    ]);
    expect(result.documentExtraction).toEqual({
      docZipCount: 1,
      discardedCount: 0,
      schemaCounts: { 'resNFe_v1.01.xsd': 1 }
    });
    expect(gunzipSync(Buffer.from(docZip, 'base64')).toString('utf8')).toBe(xml);
  });

  it('conta docZip recebidos e descartados sem persistir ou registrar seus conteudos', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      parseSoapResponse(body: string): {
        documents: Array<{ schema: string; xml: string }>;
        documentExtraction: {
          docZipCount: number;
          discardedCount: number;
          schemaCounts: Record<string, number>;
        };
      };
    };
    const soap = `<retDistDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">
  <cStat>138</cStat><xMotivo>Documentos localizados</xMotivo><ultNSU>1</ultNSU><maxNSU>2</maxNSU>
  <loteDistDFeInt>
    <docZip NSU="1" schema="resNFe_v1.01.xsd">nao-e-gzip</docZip>
    <docZip NSU="2">YWJj</docZip>
  </loteDistDFeInt>
</retDistDFeInt>`;

    const result = client.parseSoapResponse(soap);

    expect(result.documents).toEqual([]);
    expect(result.documentExtraction).toEqual({
      docZipCount: 2,
      discardedCount: 2,
      schemaCounts: { 'resNFe_v1.01.xsd': 1, sem_schema: 1 }
    });
  });

  it('monta envelope SOAP com header da AN e payload distNSU', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      buildRequestXml(params: {
        cnpjConsulta: string;
        ambiente: 'producao' | 'homologacao';
        consulta:
          | {
              kind: 'distNSU';
              ultNsu: bigint;
            }
          | {
              kind: 'consNSU';
              nsu: bigint;
            }
          | {
              kind: 'consChNFe';
              chaveAcesso: string;
            };
      }): string;
      buildSoapEnvelope(xml: string, soapVersion?: '1.1' | '1.2', profile?: Record<string, unknown>): string;
    };

    const request = client.buildRequestXml({
      cnpjConsulta: '12.345.678/0001-99',
      ambiente: 'producao',
      consulta: {
        kind: 'distNSU',
        ultNsu: 7n
      }
    });
    const envelope = client.buildSoapEnvelope(request);

    expect(request).toContain('<tpAmb>1</tpAmb>');
    expect(request).toContain('<CNPJ>12345678000199</CNPJ>');
    expect(request).toContain('<ultNSU>000000000000007</ultNSU>');
    expect(request).toContain('versao="1.01"');
    expect(request).not.toContain('<?xml');
    expect(envelope).toContain('<soap12:Header>');
    expect(envelope).toContain('<versaoDados>1.01</versaoDados>');
    expect(envelope).toContain('<nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">');
    expect(envelope).toContain('<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">');
    expect(envelope).toContain(request);
  });

  it('consulta produtor rural por CPF usando o elemento CPF do DF-e', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      buildRequestXml(params: {
        cnpjConsulta: string;
        ambiente: 'producao' | 'homologacao';
        consulta: { kind: 'distNSU'; ultNsu: bigint };
      }): string;
    };

    const request = client.buildRequestXml({
      cnpjConsulta: '018.610.209-70',
      ambiente: 'producao',
      consulta: { kind: 'distNSU', ultNsu: 0n }
    });

    expect(request).toContain('<CPF>01861020970</CPF>');
    expect(request).not.toContain('<CNPJ>');
  });

  it('monta e assina um evento de manifestação CPF referenciando infEvento, sem chamar rede', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      buildManifestacaoEventXml(params: {
        cnpjConsulta: string;
        chaveAcesso: string;
        tipo: 'ciencia_operacao' | 'confirmacao_operacao' | 'desconhecimento_operacao' | 'operacao_nao_realizada';
        sequencia: number;
        ambiente: NfeAmbiente;
      }): string;
      signManifestacaoEvent(xml: string, privateKey: string, certificatePem: string): string;
      validateManifestacaoEventXml(xml: string): void;
      assertManifestacaoEventNoNamespacePrefixes(xml: string): void;
    };
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const params = {
      cnpjConsulta: '018.610.209-70',
      chaveAcesso: '4'.repeat(44),
      tipo: 'ciencia_operacao' as const,
      sequencia: 1,
      ambiente: NfeAmbiente.producao
    };
    const unsigned = client.buildManifestacaoEventXml(params);
    expect(unsigned).toMatch(/^<envEvento\b/);
    expect(unsigned).not.toMatch(/^<\?xml\b/i);
    const signed = client.signManifestacaoEvent(unsigned, privatePem, publicPem);
    client.assertManifestacaoEventNoNamespacePrefixes(signed);
    const verifier = new SignedXml({ publicCert: publicPem });
    const signatureXml = signed.match(/<(?:\w+:)?Signature\b[\s\S]*?<\/(?:\w+:)?Signature>/)?.[0];
    expect(signatureXml).toBeDefined();
    verifier.loadSignature(signatureXml!);
    expect(verifier.checkSignature(signed)).toBe(true);
    expect(signed).toContain(`<CPF>01861020970</CPF>`);
    expect(signed).toContain(`<tpEvento>${NFE_MANIFESTACAO_EVENT_CODES.ciencia_operacao}</tpEvento>`);
    expect(signed).toContain(`Id="ID${NFE_MANIFESTACAO_EVENT_CODES.ciencia_operacao}${params.chaveAcesso}01"`);
    expect(signed).toMatch(/<dhEvento>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00<\/dhEvento>/);
    expect(signed).toContain('<Signature');
  });

  it('rejects namespace prefixes anywhere in the fiscal event XML', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      assertManifestacaoEventNoNamespacePrefixes(xml: string): void;
    };

    const defaultNamespace = '<envEvento xmlns="http://www.portalfiscal.inf.br/nfe"><evento><infEvento /></evento></envEvento>';
    const prefixedNamespace = '<nfe:envEvento xmlns:nfe="http://www.portalfiscal.inf.br/nfe"><nfe:evento><nfe:infEvento /></nfe:evento></nfe:envEvento>';

    expect(() => client.assertManifestacaoEventNoNamespacePrefixes(defaultNamespace)).not.toThrow();
    expect(() => client.assertManifestacaoEventNoNamespacePrefixes(prefixedNamespace)).toThrow(/namespaces sem prefixos/);
  });

  it.each([
    ['CPF', '01861020970', '<CPF>01861020970</CPF>'],
    ['CNPJ', '12345678000199', '<CNPJ>12345678000199</CNPJ>']
  ])('validates the signed %s manifestation event against the official XSD', async (_identityType, identity, identityElement) => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      buildManifestacaoEventXml(params: {
        cnpjConsulta: string;
        chaveAcesso: string;
        tipo: 'ciencia_operacao';
        sequencia: number;
        ambiente: NfeAmbiente;
      }): string;
      signManifestacaoEvent(xml: string, privateKey: string, certificatePem: string): string;
      validateManifestacaoEventXml(xml: string): Promise<void>;
    };
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const certificatePem = '-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----';
    const unsigned = client.buildManifestacaoEventXml({
      cnpjConsulta: identity,
      chaveAcesso: '4'.repeat(44),
      tipo: 'ciencia_operacao',
      sequencia: 1,
      ambiente: NfeAmbiente.producao
    });
    const signed = client.signManifestacaoEvent(unsigned, privatePem, certificatePem);

    expect(signed).toContain(identityElement);
    await expect(client.validateManifestacaoEventXml(signed)).resolves.toBeUndefined();
  });

  it('valida os detalhes da Ciencia da Operacao contra o XSD e210210', async () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      buildManifestacaoEventXml(params: {
        cnpjConsulta: string;
        chaveAcesso: string;
        tipo: 'ciencia_operacao';
        sequencia: number;
        ambiente: NfeAmbiente;
      }): string;
      signManifestacaoEvent(xml: string, privateKey: string, certificatePem: string): string;
      validateManifestacaoEventXml(xml: string): Promise<void>;
    };
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const certificatePem = '-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----';
    const unsigned = client.buildManifestacaoEventXml({
      cnpjConsulta: '01861020970',
      chaveAcesso: '4'.repeat(44),
      tipo: 'ciencia_operacao',
      sequencia: 1,
      ambiente: NfeAmbiente.producao
    });

    await expect(client.validateManifestacaoEventXml(client.signManifestacaoEvent(unsigned, privatePem, certificatePem)))
      .resolves.toBeUndefined();
    const invalidDetail = unsigned.replace('Ciencia da Operacao', 'Confirmacao da Operacao');
    await expect(client.validateManifestacaoEventXml(client.signManifestacaoEvent(invalidDetail, privatePem, certificatePem)))
      .rejects.toThrow(/e210210_v1\.00\.xsd/);
  });

  it('seleciona o binding SOAP 1.2 e serializa/verifica nfeDadosMsg como string ou elemento XML', () => {
    type Contract = {
      operation: 'nfeRecepcaoEvento' | 'nfeRecepcaoEventoNF';
      soapAction: string;
      inputShape: 'string' | 'any';
      inputStyle: 'wrapped' | 'bare';
      inputElementName: string;
      inputElementNamespace: string;
      payloadElementName: string;
    };
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      parseManifestacaoWsdl(wsdl: string): Contract;
      buildManifestacaoSoapEnvelope(eventXml: string, contract: Contract): string;
      validateManifestacaoSoapEnvelope(envelope: string, eventXml: string, contract: Contract, certificatePem: string): void;
      buildManifestacaoEventXml(params: {
        cnpjConsulta: string;
        chaveAcesso: string;
        tipo: 'ciencia_operacao';
        sequencia: number;
        ambiente: NfeAmbiente;
      }): string;
      signManifestacaoEvent(xml: string, privateKey: string, certificatePem: string): string;
    };
    const anyContract = client.parseManifestacaoWsdl(manifestationWsdl('nfeRecepcaoEventoNF', 'any'));
    const stringContract = client.parseManifestacaoWsdl(manifestationWsdl('nfeRecepcaoEvento', 'string'));
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const eventXml = client.signManifestacaoEvent(client.buildManifestacaoEventXml({
      cnpjConsulta: '01861020970',
      chaveAcesso: '4'.repeat(44),
      tipo: 'ciencia_operacao',
      sequencia: 1,
      ambiente: NfeAmbiente.producao
    }), privatePem, publicPem);
    const anyEnvelope = client.buildManifestacaoSoapEnvelope(eventXml, anyContract);
    const stringEnvelope = client.buildManifestacaoSoapEnvelope(eventXml, stringContract);

    expect(anyContract).toEqual({
      operation: 'nfeRecepcaoEventoNF',
      soapAction: 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEventoNF',
      inputShape: 'any',
      inputStyle: 'wrapped',
      inputElementName: 'nfeRecepcaoEventoNF',
      inputElementNamespace: 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4',
      payloadElementName: 'nfeDadosMsg'
    });
    expect(stringContract.inputShape).toBe('string');
    expect(anyEnvelope).toContain('<nfeRecepcaoEventoNF xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">');
    expect(anyEnvelope).toContain('<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4"><envEvento');
    expect(anyEnvelope).not.toContain('xmlns:soap12');
    expect(stringEnvelope).toContain('&lt;envEvento');
    expect(() => client.validateManifestacaoSoapEnvelope(anyEnvelope, eventXml, anyContract, publicPem)).not.toThrow();
    expect(() => client.validateManifestacaoSoapEnvelope(stringEnvelope, eventXml, stringContract, publicPem)).not.toThrow();

    const bareContract = client.parseManifestacaoWsdl(bareManifestationWsdl('any'));
    const bareEnvelope = client.buildManifestacaoSoapEnvelope(eventXml, bareContract);
    expect(bareContract.inputStyle).toBe('bare');
    expect(bareEnvelope).toContain('<Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4"><envEvento');
    expect(() => client.validateManifestacaoSoapEnvelope(bareEnvelope, eventXml, bareContract, publicPem)).not.toThrow();
  });

  it('resolve o tipo de nfeDadosMsg pelo wrapper da operacao escolhida no WSDL', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      parseManifestacaoWsdl(wsdl: string): { operation: string; inputShape: 'string' | 'any' };
    };
    const unrelatedStringInput = '<xsd:element name="outraOperacao"><xsd:complexType><xsd:sequence>' +
      '<xsd:element name="nfeDadosMsg" type="xsd:string" />' +
      '</xsd:sequence></xsd:complexType></xsd:element>';
    const wsdl = manifestationWsdl('nfeRecepcaoEventoNF', 'any')
      .replace('</xsd:schema>', `${unrelatedStringInput}</xsd:schema>`);

    expect(client.parseManifestacaoWsdl(wsdl)).toMatchObject({
      operation: 'nfeRecepcaoEventoNF',
      inputShape: 'any'
    });
  });

  it('lê o retorno encapsulado pelo alias nfeRecepcaoEventoNF', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      parseManifestacaoResponse(response: string): {
        cStat: string | null;
        eventCStat: string | null;
        nProt: string | null;
      };
    };
    const response = '<nfeRecepcaoEventoNFResponse><nfeRecepcaoEventoNFResult>' +
      '&lt;retEnvEvento&gt;&lt;cStat&gt;128&lt;/cStat&gt;&lt;xMotivo&gt;Lote processado&lt;/xMotivo&gt;' +
      '&lt;retEvento&gt;&lt;infEvento&gt;&lt;cStat&gt;135&lt;/cStat&gt;&lt;nProt&gt;142260000000001&lt;/nProt&gt;' +
      '&lt;/infEvento&gt;&lt;/retEvento&gt;&lt;/retEnvEvento&gt;' +
      '</nfeRecepcaoEventoNFResult></nfeRecepcaoEventoNFResponse>';

    expect(client.parseManifestacaoResponse(response)).toEqual(expect.objectContaining({
      cStat: '128',
      eventCStat: '135',
      nProt: '142260000000001'
    }));
  });

  it('extrai código e motivo do SOAP Fault para diagnosticar HTTP 500', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      extractManifestacaoSoapFault(response: string): { code: string | null; message: string | null } | null;
      manifestacaoResponseErrorMessage(error: unknown, httpStatus: number, diagnostics: Record<string, unknown>): string;
    };
    const response = '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body>' +
      '<s:Fault><s:Code><s:Value>s:Receiver</s:Value></s:Code><s:Reason><s:Text xml:lang="pt-BR">Falha temporaria do autorizador</s:Text></s:Reason></s:Fault>' +
      '</s:Body></s:Envelope>';
    const fault = client.extractManifestacaoSoapFault(response);

    expect(fault).toEqual({ code: 's:Receiver', message: 'Falha temporaria do autorizador' });
    expect(client.manifestacaoResponseErrorMessage(null, 500, {
      soapFaultCode: fault?.code,
      soapFaultMessage: fault?.message
    })).toContain('Resposta SOAP de manifestacao sem cStat (HTTP 500); SOAP Fault (s:Receiver): Falha temporaria do autorizador');
  });

  it('identifies certificate-loading failures before any manifestation request is sent', async () => {
    const prisma = { certificado: { findUnique: jest.fn().mockResolvedValue(null) } };
    const client = new RealNfeDistribuicaoClient(prisma as never, {} as never, {} as never);

    await expect(client.sendManifestacao({
      cnpjConsulta: '01861020970',
      chaveAcesso: '4'.repeat(44),
      tipo: 'ciencia_operacao',
      sequencia: 1,
      ambiente: NfeAmbiente.producao,
      certificateId: 'certificado-ausente'
    })).rejects.toMatchObject({
      name: 'NfeManifestacaoClientError',
      requestMayHaveBeenSent: false,
      failureStage: 'certificate'
    });
  });

  it('serializa justificativa somente para Operação não Realizada e escapa conteúdo XML', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      buildManifestacaoEventXml(params: {
        cnpjConsulta: string;
        chaveAcesso: string;
        tipo: 'operacao_nao_realizada' | 'ciencia_operacao';
        sequencia: number;
        justificativa?: string;
        ambiente: NfeAmbiente;
      }): string;
    };
    const base = {
      cnpjConsulta: '12345678000199',
      chaveAcesso: '4'.repeat(44),
      sequencia: 1,
      ambiente: NfeAmbiente.producao
    };
    const withReason = client.buildManifestacaoEventXml({
      ...base,
      tipo: 'operacao_nao_realizada',
      justificativa: 'Entrega & produto <divergentes>'
    });
    const withoutReason = client.buildManifestacaoEventXml({ ...base, tipo: 'ciencia_operacao', justificativa: 'nao usar' });

    expect(withReason).toContain('<CNPJ>12345678000199</CNPJ>');
    expect(withReason).toContain('<xJust>Entrega &amp; produto &lt;divergentes&gt;</xJust>');
    expect(withoutReason).not.toContain('<xJust>');
  });

  it('monta envelope SOAP 1.1 para fallback em endpoints .asmx', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      buildSoapEnvelope(xml: string, soapVersion: '1.1' | '1.2', profile?: Record<string, unknown>): string;
    };

    const envelope = client.buildSoapEnvelope('<teste />', '1.1');

    expect(envelope).toContain('xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"');
    expect(envelope).toContain('<soap:Body>');
    expect(envelope).toContain('<teste />');
  });

  it('usa o parametro action no Content-Type SOAP 1.2 sem enviar o cabecalho SOAPAction legado', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      buildSoapRequestHeaders(
        version: '1.1' | '1.2',
        action: string,
        contentLength: number,
        includeSoapActionHeader?: boolean
      ): Record<string, string | number>;
    };
    const action = 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEventoNF';

    const soap12 = client.buildSoapRequestHeaders('1.2', action, 123, false);
    const soap11 = client.buildSoapRequestHeaders('1.1', action, 123);

    expect(soap12['Content-Type']).toBe(`application/soap+xml; charset=utf-8; action="${action}"`);
    expect(soap12).not.toHaveProperty('SOAPAction');
    expect(soap11.SOAPAction).toBe(`"${action}"`);
  });

  it('monta payload para consNSU e consChNFe', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      buildRequestXml(params: {
        cnpjConsulta: string;
        ambiente: 'producao' | 'homologacao';
        consulta:
          | {
              kind: 'distNSU';
              ultNsu: bigint;
            }
          | {
              kind: 'consNSU';
              nsu: bigint;
            }
          | {
              kind: 'consChNFe';
              chaveAcesso: string;
            };
      }): string;
    };

    const byNsu = client.buildRequestXml({
      cnpjConsulta: '12345678000199',
      ambiente: 'homologacao',
      consulta: {
        kind: 'consNSU',
        nsu: 15n
      }
    });
    const byChave = client.buildRequestXml({
      cnpjConsulta: '12345678000199',
      ambiente: 'producao',
      consulta: {
        kind: 'consChNFe',
        chaveAcesso: '35260612345678000199550010000001231000001231'
      }
    });
    const byCpf = client.buildRequestXml({
      cnpjConsulta: '00186102097',
      ambiente: 'producao',
      consulta: { kind: 'distNSU', ultNsu: 0n }
    });

    expect(byNsu).toContain('<tpAmb>2</tpAmb>');
    expect(byNsu).toContain('<consNSU><NSU>000000000000015</NSU></consNSU>');
    expect(byChave).toContain(
      '<consChNFe><chNFe>35260612345678000199550010000001231000001231</chNFe></consChNFe>'
    );
    expect(byCpf).toContain('<CPF>00186102097</CPF>');
    expect(byCpf).not.toContain('<CNPJ>');
  });

  it('extrai retDistDFeInt com namespace no payload SOAP escapado', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      parseSoapResponse(body: string): {
        cStat?: string;
        xMotivo?: string;
        ultNsu: bigint;
        maxNsu: bigint;
        documents: Array<{
          nsu?: bigint;
          schema: string;
          xml: string;
          chaveAcesso?: string;
        }>;
      };
    };

    const soap = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope">
  <soap:Body>
    <ns2:nfeDistDFeInteresseResponse xmlns:ns2="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">
      <ns2:nfeDistDFeInteresseResult>&lt;ns3:retDistDFeInt xmlns:ns3="http://www.portalfiscal.inf.br/nfe" versao="1.01"&gt;&lt;ns3:cStat&gt;137&lt;/ns3:cStat&gt;&lt;ns3:xMotivo&gt;Nenhum documento localizado&lt;/ns3:xMotivo&gt;&lt;ns3:ultNSU&gt;000000000000051&lt;/ns3:ultNSU&gt;&lt;ns3:maxNSU&gt;000000000000051&lt;/ns3:maxNSU&gt;&lt;/ns3:retDistDFeInt&gt;</ns2:nfeDistDFeInteresseResult>
    </ns2:nfeDistDFeInteresseResponse>
  </soap:Body>
</soap:Envelope>`;

    const result = client.parseSoapResponse(soap);

    expect(result.cStat).toBe('137');
    expect(result.xMotivo).toBe('Nenhum documento localizado');
    expect(result.ultNsu).toBe(51n);
    expect(result.maxNsu).toBe(51n);
    expect(result.documents).toEqual([]);
  });

  it('descompacta resposta HTTP gzip antes de parsear o SOAP', () => {
    const client = new RealNfeDistribuicaoClient({} as never, {} as never, {} as never) as unknown as {
      decodeHttpResponseBody(
        headers: Record<string, string>,
        payload: Buffer
      ): string;
    };

    const xml = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope">
  <soap:Body>
    <nfeDistDFeInteresseResponse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">
      <nfeDistDFeInteresseResult>&lt;retDistDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"&gt;&lt;cStat&gt;137&lt;/cStat&gt;&lt;xMotivo&gt;Nenhum documento localizado&lt;/xMotivo&gt;&lt;ultNSU&gt;000000000000051&lt;/ultNSU&gt;&lt;maxNSU&gt;000000000000051&lt;/maxNSU&gt;&lt;/retDistDFeInt&gt;</nfeDistDFeInteresseResult>
    </nfeDistDFeInteresseResponse>
  </soap:Body>
</soap:Envelope>`;

    const body = client.decodeHttpResponseBody({ 'content-encoding': 'gzip' }, gzipSync(Buffer.from(xml, 'utf8')));

    expect(body).toBe(xml);
  });
});
