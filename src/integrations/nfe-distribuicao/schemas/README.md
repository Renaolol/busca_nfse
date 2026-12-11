# Schemas de evento de manifestação do destinatário

Fonte dos artefatos: diretório oficial de schemas NF-e mantido pela SVRS,
<https://dfe-portal.svrs.rs.gov.br/Schemas/PRNFE/>. Consultado em 01/12/2026.
Os XSDs não devem ser atualizados sem conferir novamente a versão e o pacote
oficial aplicável à NT 2020.001 e ao formato de CNPJ alfanumérico.
O diretório oficial lista `tiposBasico_v1.03.xsd` com data de 18/11/2026.

| Arquivo | Uso | SHA-256 |
|---|---|---|
| `envEvento_v1.00.xsd` | Envelope do evento enviado | `e4d61ba81582b5f1f9a2a4b135d33f4c1ec1c8f9138a2343a9abfffa02bb2777` |
| `retEnvEvento_v1.00.xsd` | Envelope da resposta do serviço | `5eb93a244c5b26c983c08f725f8eafaa1923664a992181b9d78f60cc8523fa72` |
| `leiauteEvento_v1.00.xsd` | Tipos do evento e da resposta | `9a48df8603f685653dfde27dbda72e0f47b5d3c13be0090952f1e82f8d2bc476` |
| `e210210_v1.00.xsd` | Detalhe do evento Ciência da Operação | `ebc9171b9b64192599270cafdf51e13756b09cebce83d2e78ac0140dee4003e7` |
| `tiposBasico_v1.03.xsd` | Tipos básicos; `TCnpj` e `TCnpjOpc` aceitam CNPJ alfanumérico | `88bae738184e4af32286a4825392adf7da458dc1fa763e2feca3b90708aa7fff` |
| `xmldsig-core-schema_v1.01.xsd` | Estrutura XMLDSig importada pelo leiaute | `f56744a5f51c03f027de13f39f869307091781a9ef1d91b1ebe14719ce28e1ac` |

O envio valida o `envEvento` completo e também o elemento `detEvento` da
Ciência da Operação contra `e210210_v1.00.xsd`. A validação estrutural não
substitui a homologação de assinatura, SOAP/WSDL, certificado e respostas
reais com a SEFAZ.
