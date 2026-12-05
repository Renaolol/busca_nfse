# NFSe API Adapter

As integracoes oficiais devem ser encapsuladas em adapters separados:

- `src/integrations/nfse-adn`: consulta por NSU e eventos no ADN.
- `src/integrations/nfse-emissor-publico`: recuperacao de NFS-e por chave no Emissor Publico.

## Interface alvo

- `getDFeByNsu(...)`: retorna o XML principal em `xml` para compatibilidade e, quando a API responder lote, retorna todos os itens em `documents`.
- `getEventosByChave(...)`
- `getNfseByChave(...)`
- `getNfseByDpsId(...)`: tentativa de recuperar a NFS-e final a partir do `Id` oficial da DPS inferido para lacunas de numeracao.

## Implementacoes

- `FakeNfseAdnClient`: resposta deterministica para desenvolvimento local.
- `RealNfseAdnClient`: chamada HTTPS mTLS ao ADN usando certificado A1 cadastrado e criptografado no sistema.

## Selecao por ambiente

- `NFSE_ADN_CLIENT_MODE=mock` usa o client fake.
- `NFSE_ADN_CLIENT_MODE=real` usa o client real.

## Variaveis de apoio do client real

- `NFSE_API_BASE_URL_PRODUCAO` (ex.: `https://adn.nfse.gov.br`)
- `NFSE_API_BASE_URL_RESTRITA` (ex.: `https://adn.producaorestrita.nfse.gov.br`)
- `NFSE_ADN_PATH_PREFIX` (padrao: `contribuintes`)
- `NFSE_EMISSOR_PUBLICO_API_BASE_URL_PRODUCAO` (ex.: `https://sefin.nfse.gov.br`)
- `NFSE_EMISSOR_PUBLICO_API_BASE_URL_RESTRITA` (ex.: `https://sefin.producaorestrita.nfse.gov.br`)
- `NFSE_EMISSOR_PUBLICO_PATH_PREFIX` (padrao: `SefinNacional`)
- `NFSE_ADN_TIMEOUT_MS` (padrao: `30000`)
- `NFSE_ADN_REJECT_UNAUTHORIZED` (padrao: `true`)

## Exportacao fiscal para Dominio

- Na exibicao de NFS-e, `cStat=102` nao significa numeracao inutilizada: aparece como `Autorizada - 102`. A classificacao `102 - Inutilizada` continua aplicavel aos outros documentos fiscais.
- NFS-e com `cStat=102` podem receber um ajuste manual pelo endpoint `PATCH /nfse/{id}/valor-servico`, com `clienteId` e `valorServico`. A mesma acao fica disponivel para notas tomadas, autorizadas e com valor oficial zerado, emitidas pela VR Beneficios ou pela Empresa Brasileira de Beneficios, desde que o CNPJ do cliente seja o tomador da nota. O ajuste fica em `valorServicoManual`, preserva o valor oficial `valorServico` do XML e prevalece na exibicao, nos totais fiscais e na exportacao Dominio ate uma nova alteracao.
- Depois de salvar o ajuste manual nas notas armazenadas, a busca fiscal do mesmo cliente e atualizada automaticamente; o leitor e seus totais passam a usar o valor salvo.
- Na tela **Arquivos encontrados**, a coluna `Valor` e o total somado consideram o desconto incondicionado do XML. Os detalhes da nota continuam mostrando separadamente o valor bruto dos servicos, o desconto e o valor apos o desconto.
- Para NFS-e `cStat=102` da Caixa com valor oficial zerado e descricao contendo `Total de Credito Auxilio Alimentacao`, o leitor fiscal desconsidera os totais agregados de retencao inconsistentes com os campos individuais sem retencao. Essas notas nao devem aparecer como retidas nos alertas nem na exportacao fiscal.

- O leitor fiscal de NFS-e expõe `POST /nfse/leitura-fiscal/exportar-dominio` para gerar o TXT no layout padrao do LeitorXML.
- A resposta de `GET /nfse/leitura-fiscal` inclui CST, cClassTrib, base de calculo, aliquotas e valores de IBS/CBS extraidos do XML. Na tabela do leitor, cada NFS-e tem a acao **Editar IBS/CBS**; os ajustes sao temporarios e vinculados ao documento selecionado. O editor em lote lista as NFS-e nao canceladas e permite selecionar todas ou somente algumas. Os campos preenchidos sao aplicados apenas as notas selecionadas; campos em branco mantem os valores do XML e os ajustes individuais existentes.
- O resumo `resumoPorMunicipio` dessa resposta mantém `valorIssTotal` para o ISS destacado e inclui `valorIssRetidoRealTotal` somente quando houver valor de ISS efetivamente retido nas notas daquele municipio. As tabelas por municipio mostram municipio, quantidade de notas, valor de servico e ISS retido disponivel.
- O campo opcional `ibscbsOverrides` do endpoint de exportacao recebe uma lista de ajustes por documento (`documentId`, `cstIbsCbs`, `cClassTribIbsCbs`, `baseCalculoIbsCbs`, `aliquotaIbsTotal`, `valorIbsTotal`, `aliquotaCbs` e `valorCbs`). Campo omitido conserva o valor do XML; envie `null` para limpar o valor. CST aceita 3 digitos e cClassTrib, 6 digitos, cujos tres primeiros devem corresponder ao CST. Decimais aceitam virgula ou ponto.
- Quando houver dados IBS/CBS, a exportacao gera os impostos Dominio `183` (IBS) e `184` (CBS) nos registros `1020` (Entrada) ou `3020` (Servico). Em Entrada, se o item `1030` estiver incluido, os valores IBS/CBS vao nos campos proprios desse item e os registros `1020` desses impostos sao omitidos para evitar duplicidade e rejeicao pelo Dominio. No item `1030`, os campos 104/108 recebem cClassTrib, 105/109 a base, 106/107 aliquota e valor do IBS, e 110/111 aliquota e valor da CBS. No item `3030` (Servico), os campos 36/37 recebem CST e cClassTrib.
- Os registros seguem as posicoes do Leiaute Dominio Separador: CFOP nos campos 6 do `1000` e 34 do `1030`; CFPS no campo 21 do `3000`. No registro `1000` de Entrada, o campo 93 recebe o Indicativo de Prestacao de Servico da EFD-Reinf (`0`, nao e obra de construcao civil) quando a NFS-e tem INSS retido; o campo 91 (ICMS ST) permanece vazio. Os campos de PIS/COFINS do item `1030` ficam em branco; os valores retidos permanecem nos campos proprios do registro `1500`.
- Na exportacao de Entrada (NFS-e tomada), o registro `1000` nao possui campo separado de desconto; por isso, o valor contabil e os valores de estoque, lancamento contabil e parcela sao gerados pelo valor dos servicos menos a soma dos descontos condicionado e incondicionado. A base do ISS deduz o desconto incondicionado. Na exportacao de Servico, o valor do desconto e informado no campo 30 do registro `3000`.
- O registro `3030` usa o leiaute de itens de NFS-e: codigo do produto no campo 2, data no 3, quantidade no 4, valor do produto no 5, ISS nos campos 8 a 14 e nenhum CFPS duplicado no registro de item.
- O endpoint reutiliza a leitura fiscal do DANFSE e aplica a logica fiscal corrigida do projeto para ISS e retencoes federais.
- A exportacao tambem inclui uma parcela por NFS-e: registro `1500` para Entrada e `3500` para Servico. Como o XML nacional nao informa vencimento comercial, o vencimento gerado e a data de emissao da nota; o valor e o total do servico e as retencoes seguem em seus campos proprios do registro.
- No layout nacional, a retencao de ISS segue `tpRetISSQN`: `1` nao retido, `2` retido pelo tomador e `3` retido pelo intermediario. O campo `vISSRet` isoladamente nao substitui essa classificacao.
- O campo opcional `produtoPadrao` aceita caracteres imprimiveis (por exemplo, `557`, `A12` ou `14.04`) e e usado nos registros `1030` e `3030`. Nao aceita caracteres de controle nem `|`, separador dos campos do arquivo. Quando omitido, esses registros sao gerados sem codigo de produto.
- O campo opcional `incluirEstoque` controla a geracao dos registros de produto `1030` (Entrada) e `3030` (Servico). O padrao e `true`; envie `false` para omiti-los mantendo os demais registros fiscais e contabeis.
- Em exportacoes de Entrada, cada configuracao de conta contabil por codigo de servico pode informar um `produto` opcional de ate 50 caracteres imprimiveis, como `14.04`; caracteres de controle e `|` nao sao aceitos. Quando houver correspondencia para a NFS-e, esse produto prevalece sobre `produtoPadrao` no registro `1030`; a mesma configuracao tambem define a conta de debito do registro `1300`.
- Informe os acumuladores conforme o tipo de registro: `acumuladorEntradaSemRetencoes` e `acumuladorEntradaComRetencoes` para `Entrada`; `acumuladorServicoSemRetencoes` e `acumuladorServicoComRetencoes` para `Servico`. A nota usa o acumulador **com retencoes** quando houver ISS, IRRF, INSS, CSLL, PIS ou COFINS retido; caso contrario, usa o acumulador **sem retencoes**. Os valores iniciais sao `802`/`804` para Entrada e `900`/`900` para Servico, mas podem ser alterados antes da exportacao.
- Quando a exportacao for enviada com `contas=PorFornecedor`, o backend consulta o banco Dominio via ODBC usando `DOMINIO_ODBC_CONNECTION_STRING` e o script `scripts/dominio_nfse_fornecedor_contas.py`.
- Em exportacoes de Entrada, `contas=Caixa` usa a conta contabil `5` no lugar da conta padrao/fornecedor.
