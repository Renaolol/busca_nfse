# NF-e Distribuicao

Para a integracao separada de NF-e modelo 55 pela SEF/SC, consulte [docs/nfe-sc.md](nfe-sc.md). A NFC-e SC modelo 65 continua em [docs/nfce-sc.md](nfce-sc.md).

## Objetivo

Criar a base de captura de NF-e de compra e venda sem acoplar regras da SEFAZ ao fluxo existente de NFS-e.

## Escopo desta entrega

- Novas tabelas `nfe_sync_controle` e `nfe_documentos`.
- Novo modulo NestJS `nfe` com controller, service, DTOs e testes.
- Novo parser de XML para `resNFe` e `procNFe`.
- Novo adapter `nfe-distribuicao` com implementacao `mock` para desenvolvimento e testes.
- Implementacao `real` com SOAP 1.2, mTLS, leitura de `distNSU` e descompactacao de `docZip`.

## Reaproveitamento

- Certificados A1 ja cadastrados.
- Cliente e estabelecimento como escopo operacional.
- Storage local para XMLs.
- Prisma, Swagger e trilha de testes do projeto.

## Endpoints

- `GET /nfe`
- `GET /nfe/:id`
- `GET /nfe/:id/xml`
- `GET /nfe/dashboard-stats`
- `GET /cte`
- `GET /cte/:id`
- `GET /cte/:id/xml`
- `GET /cte/dashboard-stats`
- `POST /cte/consultar-chave`
- `POST /cte/eventos/sincronizar`
- `GET /nfe/sync/status?clienteId=...`
- `POST /nfe/importar-dominio`
- `POST /nfe/dominio/xml`
- `POST /nfe/importar-xml`
- `POST /nfe/sync/iniciar`
- `POST /nfe/sync/ativar`
- `POST /nfe/sync/ativar-todos`
- `POST /nfe/sync/pausar`
- `POST /nfe/sync/rodar-agora`
- `POST /nfe/sync/rodar-agora-geral`
- `POST /nfe/sync/rodar-sefaz-cpf`
- `POST /nfe/sync/download-por-chave/preview`
- `POST /nfe/sync/download-por-chave/preview-global`
- `POST /nfe/sync/download-por-chave/executar`
- `POST /nfe/sync/download-por-chave/executar-global`
- `POST /nfe/sync/consultar-nsu`
- `POST /nfe/sync/consultar-chave`
- `GET /nfe/:id/manifestacoes?clienteId=...` (admin)
- `POST /nfe/:id/manifestacoes` (admin; evento somente com autorização expressa)
- `GET /nfe/sync/diagnostico-sefaz/status` (admin)
- `POST /nfe/sync/diagnostico-sefaz/iniciar` (admin)
- `POST /nfe/sync/diagnostico-sefaz/consultar` (admin)
- `POST /nfe/sync/diagnostico-sefaz/encerrar` (admin)
- `POST /clientes/:id/nfe/ativar`
- `POST /clientes/:id/nfe/pausar`

## Observacoes

- NF-e e NFS-e mantem controles de NSU independentes.
- A deduplicacao de NF-e ocorre por `ambiente + chave_acesso`.
- `NFE_DISTRIBUICAO_CLIENT_MODE=real` usa por padrao:
- Sem essa variavel definida exatamente como `real`, o modulo seleciona o cliente mock. O `.env.example` vem com `mock`, e o instalador do servico Windows nao injeta a variavel; confirme o valor efetivo no processo do NotaSync em producao antes de interpretar uma consulta como retorno da SEFAZ.
- producao: `https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx`
- homologacao: `https://hom1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx`
- As URLs acima seguem a relacao oficial de servicos web do portal da NF-e e podem ser sobrescritas por env var.
- O fluxo atual implementa `distNSU`, `consNSU` e `consChNFe`.
- O modo temporario `Diagnostico manual SEFAZ` e exclusivo para administradores, dura 30 minutos e exige `NFE_DISTRIBUICAO_CLIENT_MODE=real`. Seleciona um controle e certificado ativo vinculado, suspende temporariamente as consultas automaticas para o mesmo ator/ambiente e oferece uma chamada manual `distNSU` ou `consChNFe`. `distNSU` usa o cursor existente, persiste os documentos e so o avanca depois de processar todos sem perda; `consChNFe` nao altera o cursor e so persiste se solicitado. O diagnostico mostra HTTP, `cStat`/`xMotivo`, `ultNSU`/`maxNSU`, schemas, contagens, `processingResult` (`concluido`, `sem_documentos`, `aguardando_sefaz` ou `falha`) e etapa de falha sem gravar chave, CPF/CNPJ ou XML nos logs.
- As excecoes do modo manual se limitam a bloqueios internos incrementais de sem-avanco/recuperacao historica. Elas nao ignoram `cStat 137` no proprio `distNSU`, `cStat 656`, a cota de 20 consultas pontuais por ator/hora, falhas de certificado ou outros bloqueios oficiais. O `cStat 137` de `distNSU` pausa apenas novas chamadas incrementais; nao e aplicado a `consNSU`/`consChNFe`, que sao consultas pontuais distintas. `cStat 656` continua bloqueando todas as operacoes para aquele ator durante uma hora.
- As respostas de sincronizacao incremental incluem `sefazDiagnostics` por chamada `distNSU`: modo real/mock efetivo, ambiente, HTTP, `cStat`/`xMotivo`, `ultNSU`/`maxNSU`, `docZip` recebidos, schemas, itens descompactados, descartados, tentados/processados e falhas. O log estruturado nao inclui CPF/CNPJ, certificado, chave, XML nem resposta bruta; CPFs/CNPJs que eventualmente aparecam em `xMotivo` sao mascarados. `documentsFiltered=0` porque o fluxo incremental nao descarta por periodo ou destinatario; `docZipDiscarded` identifica item sem schema ou com payload invalido e `failureStage` separa resposta, descompactacao e persistencia.
- Consultas por estabelecimento aceitam CPF (11 digitos) ou CNPJ (14 digitos). O adapter oficial envia CPF como `<CPF>` no pedido DF-e e CNPJ como `<CNPJ>`.
- Quando `NFE_SYNC_SOURCE_MODE=dominio` ou `dominio_chave`, os estabelecimentos cadastrados por CPF continuam pela distribuicao oficial da SEFAZ; estabelecimentos cadastrados por CNPJ seguem a origem Dominio configurada.
- Um cliente produtor rural pode ter varias propriedades cadastradas pelo mesmo CPF e IE distinta. O cursor nacional da distribuicao DF-e continua unico por cliente/CPF/ambiente; para downloads da SEF/SC modelo 55, consulte o painel e as regras independentes em [docs/nfe-sc.md](nfe-sc.md).
- `POST /nfe/sync/rodar-sefaz-cpf` consulta controles CPF usando a distribuicao oficial DF-e e certificado ativo vinculado ao produtor. Sem datas, continua do `ultimo_nsu_consultado` salvo via `distNSU`. Com datas, executa uma recuperacao pontual via `consNSU` a partir do maior NSU conhecido, filtra a data localmente e preserva o cursor incremental. A SEFAZ nao oferece filtro por periodo nessa API: a NT 2014.002 recomenda `distNSU` para consumir sequencialmente o conjunto de documentos, e `consNSU` para consultar um NSU pontual. A recuperacao por periodo e uma varredura limitada, nao uma garantia de que todo o historico do intervalo sera retornado; ela cobre apenas documentos ainda disponiveis (ate 90 dias) e no maximo 10.000 NSUs conhecidos. Cada ciclo consulta ate 15 NSUs; o limite oficial publicado para consultas `consNSU`/`consChNFe` e 20 por hora. O cursor e o certificado escolhidos ficam salvos e o ciclo automatico retoma a varredura depois da pausa, se auto-sync ou a busca noturna estiver habilitada. A resposta `cpfDiagnostics` diferencia consulta concluida, parcial, aguardando SEFAZ, falha e sem documentos e informa metodo, cStat/xMotivo, periodo, quantidades retornadas/importadas, resumos, eventos, documentos fora do periodo e proximo NSU. Eventos de NF-e recebidos durante a varredura sao importados pelo mesmo fluxo de eventos da distribuicao e mantidos para consistencia, mesmo quando a data do evento e diferente da data de emissao filtrada. `cStat 656` pausa consultas do ator por uma hora; `cStat 137` da distribuicao incremental tambem exige esperar uma hora antes da proxima chamada `distNSU`. A consulta nao acessa o SAT/SC.
- Para uma busca manual por CPF, o certificado precisa estar ativo e valido, ter titular exatamente igual ao CPF do produtor e estar vinculado ao mesmo cliente; se estiver vinculado a um estabelecimento, deve ser o estabelecimento do produtor. Um certificado de CNPJ diferente nao e oferecido para a consulta desse CPF.
- `GET /nfe` aceita CPF ou CNPJ em `cnpjConsulta` para filtrar documentos emitidos ou recebidos pelo produtor.
- A listagem normal de `GET /nfe` retorna somente `xmlCompletoDisponivel=true`; `somenteResumos=true` e a selecao explicita para ver `resNFe`, e `somenteXmlCompleto=false` inclui ambos. Resumo continua como pendente, nao conta como XML completo e pode ser complementado/substituido quando o XML integral chegar.
- O atalho `Ver NF-e e resumos` na busca simplificada abre os documentos do cliente em todos os ambientes e inclui resumos para mostrar os itens que o controle NSU ja armazenou.
- Ocultar resumos da listagem nao solicita nem libera o XML. O documento completo continua sujeito ao servico, ao papel do interessado, a manifestacao quando aplicavel, a janela de disponibilidade e a autorizacao SEFAZ.
- O modulo `cte` implementa consulta manual por chave via `CteConsultaV4` e tentativa de captura de eventos retornados pelo autorizador.
- As rotas manuais permitem testar o ambiente real e recuperar documentos pontuais sem depender do ciclo incremental.
- Na tela `XMLs NF-e`, a acao `Baixar NF-e por chave` aceita chaves informadas diretamente e consulta cada uma por `consChNFe`, sem depender da listagem da Dominio. A resposta identifica quando a SEFAZ devolve apenas um resumo, sem XML completo. A consulta nao modifica o cursor NSU.
- A importacao via Dominio consulta `bethadba.EFATENDIMENTO_NFE_CATALOGO` e prioriza XMLs em `bethadba.EFATENDIMENTO_NFE_XML_V2`, usando `bethadba.EFATENDIMENTO_NFE_XML` como fallback. O vinculo local e feito pelo CNPJ de `bethadba.geempre.cgce_emp` e, quando o cliente tiver `codigoEmpresaDominio`, tambem por `EFATENDIMENTO_NFE_CATALOGO.CODI_EMP`.
- `POST /nfe/importar-dominio` aceita filtros por `chavesAcesso` e `catalogoIds`, permitindo reimportacao pontual a partir do painel operacional.
- `POST /nfe/dominio/xml` devolve o XML bruto de um `catalogoId` da Dominio para visualizacao interna mesmo quando a persistencia falhou por chave ausente.
- O adapter real da Dominio fica desacoplado em `src/integrations/dominio-nfe` e usa `pyodbc` via script Python para evitar acoplamento de driver nativo ao build Node.
- Quando `NFE_SYNC_SOURCE_MODE=dominio`, as rotas operacionais usam a base Dominio para controles com CNPJ. Controles com CPF continuam inicializando e consultando NSU na SEFAZ.
- Mesmo em `NFE_SYNC_SOURCE_MODE=dominio`, o operador pode usar o fluxo manual `POST /nfe/sync/download-por-chave/preview` + `POST /nfe/sync/download-por-chave/executar` para baixar notas faltantes por chave sem trocar o modo principal.
- Nesse fluxo manual, o backend pagina todo o catalogo da Dominio desde `2026-01-02`, ignora o cursor incremental salvo e preserva `ultimo_nsu_consultado`/`max_nsu` ao concluir a execucao.
- O mesmo fluxo manual aceita `dataEmissaoInicio` opcional no body para retroagir a busca, por exemplo `2026-01-01` quando o catalogo da empresa tiver notas no primeiro dia do ano.
- Quando `NFE_SYNC_SOURCE_MODE=dominio_chave`, essas mesmas rotas passam a ler a `EFATENDIMENTO_NFE_CATALOGO` incrementalmente e consultar cada NF-e por `consChNFe`, usando o certificado ja cadastrado do estabelecimento correspondente.
- Nesse modo, o catalogo da Dominio e filtrado para considerar apenas notas com emissao a partir de `2026-01-02`, isto e, com data maior que `2026-01-01`.
- Nesse modo, `nfe_sync_controle.ultimo_nsu_consultado` passa a guardar o ultimo `EFATENDIMENTO_NFE_CATALOGO.ID` importado com sucesso para cada `cliente/cnpj/ambiente`.
- Nesse modo, a leitura por chave da Dominio ocorre apenas nas execucoes manuais/esporadicas para controles com CNPJ; controles com CPF continuam consultando NSU pela SEFAZ no ciclo automatico.
- Nesse modo, o painel manual usa `POST /nfe/sync/download-por-chave/preview` e `POST /nfe/sync/download-por-chave/preview-global` para abrir um overlay de auditoria com as chaves pendentes antes do download oficial.
- O uso por chave (`consChNFe`) e uma trilha auxiliar/esporadica e tambem esta sujeito a janela de disponibilidade de 90 dias da distribuicao NF-e. Esse prazo e distinto do prazo de 90 dias para registrar manifestacao conclusiva, vigente desde 01/06/2026; nenhum dos dois deve ser tratado como promessa de recuperacao historica ilimitada.
- XMLs da Dominio com assinatura ABRASF/NFS-e sao redirecionados para `NfseService.importXml`, preservando a deduplicacao do armazenamento de servicos por `ambiente + chave_acesso`.
- XMLs da Dominio com raiz `Baixas` sao descartados na importacao, porque representam baixa financeira sem XML fiscal util para os modulos de NF-e/NFS-e.
- XMLs de CT-e (`cteProc`, `CTe`, `resCTe`, `eventoCTe`, `procEventoCTe`, modelo `57`) continuam bloqueados no modulo de NF-e. Quando vierem da Dominio, o importador os roteia para o modulo dedicado de CT-e para nao contaminar `nfe_documentos` e manter eventos/documentos de transporte no storage compartilhado correto.
- O endpoint `POST /nfe/importar-dominio` devolve `resumoImportacao` com a composicao dos XMLs persistidos (`nfeDocumentos`, `nfeEventos`, `cteDocumentos`, `cteEventos`, `nfseDocumentos`, `outrosDocumentos`). Esse resumo existe para diferenciar o total bruto importado da contagem de documentos principais exibida nos cards do dashboard.
- No modo `dominio_chave`, chaves de CT-e do catalogo passam a ser processadas automaticamente pelo backend, mas a consulta oficial e a persistencia continuam sendo feitas pelo modulo dedicado de CT-e para manter a separacao operacional entre NF-e e CT-e.
- O modulo `cte` nao persiste mais resumos invalidos de rejeicao (`retConsSitCTe_v4.00` com `Rejeicao`) como documento util e tambem os oculta das listagens `XMLs CT-e`.
- O painel da ultima importacao em `Buscas NF-e` pode abrir o XML bruto do catalogo e reimportar um item isolado ou todos os `catalogoIds` retornados na execucao manual.
- O script `npm run nfe:separar-cte -- --apply` varre `nfe_documentos`, classifica os XMLs salvos e marca CT-es ja persistidos em `schemaDoc`, permitindo que o modulo de NF-e os exclua das listagens e do dashboard sem migration adicional.
- O modulo `cte` reaproveita `nfe_documentos` como armazenamento, mas expoe consulta separada para documentos de transporte, incluindo `GET /cte`, `GET /cte/:id`, `GET /cte/:id/xml`, `GET /cte/dashboard-stats`, `POST /cte/consultar-chave` e `POST /cte/eventos/sincronizar`.
- Na tela `XMLs CT-e`, cada documento com XML completo ou resumo armazenado pode ser selecionado individualmente ou junto com todos os documentos visiveis; `Baixar XMLs selecionados` gera um ZIP por `POST /cte/download-lote`, mantendo o escopo do cliente.
- `GET /nfe` aceita o filtro opcional `modelo` (por exemplo, `55` para NF-e e `65` para NFC-e); os painéis `XMLs NF-e` e `Leitor XML 3.0` usam `modelo=55` para manter NFC-e fora dessas consultas.
- O leitor DIFAL identifica a aliquota interestadual de 4% pelo XML da NF-e, priorizando `ICMSUFDest/pICMSInter` e usando `ICMS/pICMS` como alternativa. Quando usa `pICMSInter`, tambem usa a base `ICMSUFDest/vBCUFDest` quando informada.
- `GET /nfe` e `GET /cte` agora aceitam `page` e `pageSize` (padrao `100`, maximo `200`) e retornam `{ items, total, page, pageSize, totalPages }`, permitindo paginacao real no painel de armazenados.
- Quando `CTE_CONSULTA_CLIENT_MODE=real`, o cliente SOAP de CT-e aplica fallback automatico de namespace, SOAPAction, versao SOAP e formato de `cteDadosMsg` para reduzir rejeicoes tecnicas de consulta por chave. Se ainda retornar `cStat 243`, a resposta deve ser tratada como falha da requisicao ao autorizador, nao como XML de CT-e valido.

## Confianca TLS da Recepcao de Eventos

O endpoint oficial de producao `www.nfe.fazenda.gov.br/NFeRecepcaoEvento4` pode apresentar uma cadeia emitida pela raiz ISRG Root YR. O cliente acrescenta a raiz oficial `src/integrations/nfe-distribuicao/certs/isrg-root-yr.pem` somente para esse host e caminho, mantendo a validacao TLS habilitada. As CAs padrao do Node continuam confiaveis e o endpoint de distribuicao nao recebe essa excecao. O certificado PEM e copiado para o build pelos assets do Nest.

## Manifestações e disponibilidade do XML

A tela `Buscas NF-e` exibe, para administradores, o painel `Resumos e recuperação de XML completo`. Selecione o controle por estabelecimento e ambiente para consultar os resumos pendentes, o estado da autorização e o diagnóstico de cada tentativa. A Ciência é desligada por padrão; sem autorização expressa, nenhum evento é enviado. A recuperação faz `consChNFe` sem alterar o cursor nacional e grava estado, tentativas e diagnóstico sanitizado. A busca SEF/SC não chama esse worker.

No painel, a ação `Consultar XML` em cada linha chama `POST /nfe/:id/recuperacao-xml/consultar` com `clienteId` e `estabelecimentoId`. A API executa uma consulta pontual `consChNFe` usando a chave armazenada no documento, sem enviar ou repetir manifestação e sem avançar o cursor NSU. O resultado informa se o XML completo foi salvo ou se a SEFAZ retornou apenas resumo/nenhum documento; a tentativa e o próximo agendamento ficam registrados na própria pendência. A ação é administrativa e continua sujeita aos limites oficiais de consulta por chave.

Para processar várias notas sem ações individuais, use `Ativar Ciência e baixa automática`, selecione os escopos CPF/CNPJ e autorize expressamente. O NotaSync habilita Ciência e recuperação automática para os resumos existentes e futuros desses escopos; a fila envia a Ciência e consulta o XML após a aceitação, em lotes graduais de até três notas por ciclo (padrão de cinco minutos, configurável por `NFE_SYNC_AUTO_RUN_INTERVAL_MS`). A rotina `NFE_SYNC_AUTO_RUN_ENABLED` precisa estar ligada. A autorização pode ser revogada no painel; eventos já transmitidos não podem ser desfeitos.

Para habilitar Ciência automática, um administrador precisa marcar a autorização expressa no painel e salvar a configuração do estabelecimento e ambiente selecionados. A tela também registra o aceite do termo vigente e o usuário autorizador. Ciência envia um evento fiscal à SEFAZ e não pode ser desfeita depois do envio; não substitui uma manifestação conclusiva. A recuperação automática de XML pode ser habilitada separadamente, mas só consulta e salva o XML se a SEFAZ o disponibilizar. Revogar a autorização bloqueia novos envios. `NFE_SYNC_AUTO_RUN_ENABLED=false` desliga o ciclo automático nacional e sua fila de recuperação.

Uma Ciência com resultado indeterminado não é repetida automaticamente. No menu da NF-e, um administrador pode escolher `Consultar e reconciliar Ciência`: o NotaSync sincroniza os eventos oficiais e reconcilia a tentativa. Se o envio estiver marcado `enviando` há mais de 10 minutos, a rotina o classifica como indeterminado. Sem evento correspondente, a tela exige confirmação de ausência consultada na SEFAZ e nova autorização expressa antes de um reenvio manual. Tentativas recentes e Ciências já encontradas na distribuição permanecem bloqueadas.

Na tela `Buscas NF-e`, abra o menu de ações da NF-e modelo 55 recebida que tenha somente `resNFe` e escolha `Enviar Ciência da Operação`. A ação aparece para administradores apenas quando a nota está no escopo do cliente, tem chave válida e ainda não possui XML completo. Antes do envio, verifique se a consulta estadual da SEF/SC já fornece o XML ao produtor elegível; ela é uma via independente e pode evitar uma manifestação nacional. O caminho SEF/SC está documentado em [docs/nfe-sc.md](nfe-sc.md), requer controle próprio por CPF/ambiente e não é chamado automaticamente por esta ação.

O modal exige autorização expressa para aquela nota e explica que Ciência declara conhecimento da existência da NF-e, sem confirmar recebimento de mercadoria. No sucesso individual `cStat=135`, o backend arquiva o XML assinado e o SOAP de retorno, registra `nProt`, usuário, certificado e identidade destinatária, e cria uma tarefa de recuperação isolada por cliente/estabelecimento. A tarefa consulta `NFeDistribuicaoDFe` por `consChNFe`, sem avançar NSU; se vier apenas resumo, preserva o estado pendente e reagenda. `cStat=136` aguarda a distribuição/vinculação do evento antes de consultar o XML. Lote `128` sozinho nunca é tratado como registro individual.

O retorno individual `cStat=573` é persistido como `resultado_indeterminado`: a duplicidade pode significar que a Ciência anterior já foi registrada. A interface sincroniza os eventos oficiais e chama `POST /nfe/:id/manifestacoes/reconciliar?clienteId=<uuid>`; se encontrar o mesmo tipo e sequência, atualiza o protocolo e libera a recuperação correspondente. Se não encontrar, mantém o resultado indeterminado e bloqueia reenvio automático. Só depois de conferir o portal oficial e confirmar a ausência do evento deve-se autorizar um reenvio manual; o endpoint exige um novo `requestId` UUID e a confirmação específica de reenvio. Outros retornos, como `575`, são armazenados como rejeição individual com o motivo do evento e o retorno do lote.

Antes de transmitir, o adapter carrega o WSDL do mesmo endpoint oficial por HTTPS com certificado cliente, seleciona o binding SOAP 1.2 e usa o nome da operação publicado (`nfeRecepcaoEvento` ou `nfeRecepcaoEventoNF`). O campo `nfeDadosMsg` é serializado como texto XML ou elemento XML conforme o tipo declarado no WSDL. A mensagem final é validada localmente e a assinatura XMLDSig é verificada novamente no payload SOAP; falhas nessa etapa são classificadas como locais, antes do POST. O endpoint configurado é restrito ao host oficial correspondente ao ambiente, e TLS permanece validado também em Homologação.

### Procedimento para uma única NF-e de produtor rural

1. Em `Clientes > Estabelecimentos`, selecione o cliente do produtor e confirme que o CPF está cadastrado como identidade do estabelecimento.
2. Cadastre ou associe um certificado A1 de titular exatamente igual ao CPF do produtor em `Clientes > Certificados` (ou use `POST /clientes/:clienteId/certificados`). A senha e o arquivo são armazenados criptografados; certificado de contador não substitui o certificado do destinatário.
3. Em `Buscas NF-e`, selecione o cliente/estabelecimento, ambiente e a nota recebida que só tem resumo. Se a SEF/SC disponibilizar o XML diretamente, use esse resultado antes de enviar Ciência.
4. Abra as ações da linha e selecione `Enviar Ciência da Operação`; revise a chave e marque a autorização expressa. O envio só é liberado para usuário administrador e para a nota exibida no escopo selecionado.
5. A chamada interna é `POST /nfe/:id/manifestacoes` com autenticação de administrador e body `{ "clienteId": "<uuid>", "requestId": "<uuid-novo>", "tipo": "ciencia_operacao", "confirmacaoExpressa": true }`. O `requestId` torna a tentativa idempotente.
6. Confira `status`, `cStat`, `xMotivo`, `cStatLote`, `xMotivoLote`, `nProt`, `recuperacao.status`, `xmlCompletoDisponivel` e `proximaAcao` na resposta. Para consultar depois, use `GET /nfe/:id/manifestacoes?clienteId=<uuid>`; o protocolo e o histórico ficam associados à nota.
7. Quando a tarefa consultar a chave e a SEFAZ entregar `nfeProc`, o fluxo existente valida e persiste o XML completo, mantendo a deduplicação por ambiente/chave e o vínculo multi-tenant. Confirme `xmlCompletoDisponivel` e baixe a nota pela tela `XMLs NF-e`.

Antes de qualquer envio real, confirme que a aplicação está apontando para o banco operacional correto e que a migration `20261026190000_add_nfe_manifestacao_artifacts` está aplicada. Não aplique migration no banco principal fora do procedimento aprovado. O modo mock não transmite eventos; habilitar o cliente real e clicar na ação é uma operação fiscal real.

A recuperação histórica por NSU é independente da fila de XML completo. Enquanto houver uma recuperação histórica em andamento, uma execução incremental manual pode informar que está pausada e mostrar o próximo NSU; o ciclo automático retoma a recuperação histórica conforme o agendamento e, depois, a sincronização incremental pode continuar.

A listagem normal `XMLs NF-e` mostra somente documentos com XML completo. Resumos `resNFe` e eventos `resEvento` ficam classificados separadamente; resumo de evento é associado ao documento e nunca tratado como NF-e completa. Resumos `resNFe` podem ser consultados pela opção explícita de resumos; não são contados como XML completo nem transformados em XML fiscal. A interface não consegue fazer a SEFAZ fornecer um XML que o serviço não liberou: a obtenção continua sujeita ao serviço e à autorização aplicáveis.

## Certificados e escopo do produtor rural

Para distribuicao nacional por CPF, o certificado do destinatario precisa ter titular igual ao CPF do produtor. Se o cadastro tiver varias propriedades com o mesmo CPF, o certificado pode estar vinculado a qualquer estabelecimento ativo desse mesmo CPF ou ao cliente; a manifestacao e a recuperacao automatica usam a mesma regra. Um certificado de contador ou de outro CPF nao substitui o e-CPF do destinatario nessa trilha.

Na SEF/SC, o papel e diferente: o servico de NF-e modelo 55 e voltado ao contabilista com vinculo reconhecido pela SEF/SC. O certificado A1 do contabilista pode estar vinculado a outra propriedade ativa do mesmo CPF ou ao cliente, desde que a configuracao confirme o vinculo externo. A SEF/SC valida essa autorizacao em cada consulta.

## Operacao recomendada

- A distribuicao DF-e deve ter um consumidor coordenado por interessado (CPF/CNPJ) e ambiente.
- Se outro ERP, robo fiscal ou integrador tambem estiver consumindo a mesma trilha de NSU do cliente, a captura concorrente pode gerar divergencia operacional entre sistemas.
- Para esses casos, desabilite a NF-e do cliente no proprio cadastro (`nfe_habilitado=false`) e mantenha apenas um consumidor ativo para aquele interessado.
- O painel `Buscas NF-e` mostra somente clientes habilitados para NF-e; a tela `Clientes` e o ponto de controle dessa flag.

## Escopo por cliente e deduplicacao

O registro fiscal continua unico por `ambiente + chave_acesso`. `nfe_documento_vinculos` registra os clientes e estabelecimentos que receberam a mesma NF-e, com papel (`emitida`/`recebida`), origem e NSU de cada distribuicao. Listagens, detalhe, XML, downloads, analises e manifestacoes verificam esse vinculo antes de devolver dados; o papel apresentado e o do cliente consultado. A migration `20261026120000_add_nfe_document_tenant_links` cria os vinculos e backfilla os documentos existentes.

## Interface manual e resumos

A tela `Buscas NF-e` mantém os painéis de rotina, filtros, status, controles e consultas manuais existentes. O painel administrativo de Ciência e recuperação de XML fica separado do diagnóstico SEF/SC. A integração SEF/SC permanece disponível pelos endpoints administrativos documentados em [docs/nfe-sc.md](nfe-sc.md); seu agendamento fica desligado até `NFE_SC_AUTO_RUN_ENABLED=true`. A fila nacional de recuperação só executa com a sincronização automática habilitada e usa autorizações explicitamente registradas. Os dados e registros já persistidos permanecem no banco.

A busca SEF/SC usa um cursor próprio, exige confirmação administrativa de que o vínculo do contabilista foi verificado na SEF/SC e depende da autorização que a SEF/SC valida em cada chamada. No modo padrão `mock`, nenhuma requisição real é enviada e nenhum certificado real é usado. Consulte [docs/nfe-sc.md](nfe-sc.md) para configuração e regras oficiais.

`resNFe` continua identificado como resumo pendente, não é contado como XML completo e não é transformado em XML fiscal. Separar ou ocultar um resumo na interface não faz a SEFAZ disponibilizar o XML completo; o acesso continua sujeito ao serviço e à autorização aplicáveis.

## Diagnostico cruzado com o SAT/SC

Uma nota visivel no SAT/SC nao prova que o mesmo arquivo XML sera entregue pelo Ambiente Nacional. O SAT e uma plataforma estadual com consultas fiscais locais; o relatorio estadual `NFe / NFCe - Consulta` pode consolidar documentos de ambos os modelos. O modulo NotaSync `XMLs NF-e` lista NF-e modelo 55; NFC-e modelo 65 e NFP-e/documentos de outros modelos nao devem ser contados como falha de importacao de NF-e modelo 55. O parser nacional interpreta o elemento `<CPF>` de `resNFe` como identificador do emitente, mantendo zeros a esquerda, assim como o XML completo.

Para auditar um caso real sem gravar dados pessoais nos logs, o operador deve anotar em ambiente protegido: CPF e IE do produtor; chave, modelo, emissao e papel (emitente/destinatario); status e disponibilidade exibidos no SAT; ambiente e certificado usados; retorno bruto da distribuicao (cStat, xMotivo, ultNSU, maxNSU e schema/NSU de cada `docZip`); e o resultado da importacao. Compartilhe com suporte apenas CPF mascarado e chave parcialmente mascarada. Confirme que o certificado e-CPF/e-CNPJ esta ativo e vinculado ao CPF consultado. Se a nota aparece no SAT mas nao em `distNSU`/`consNSU`, a investigacao deve ir para a SEF/SC; nao se deve assumir que o login do SAT possa ser substituido por uma API nacional ou por uma automacao do portal.

## Referencias oficiais

- Portal NF-e - NT 2014.002 v.1.40 (distribuicao DF-e; publicada em 03/07/2026): `https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=P0U3lU1Fe40%3D`
- Portal NF-e - MOC 7.0: `https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=LrBx7WT9PuA%3D`
- Portal NF-e - NT 2018.001 (emitente pessoa fisica com IE e certificado e-CPF): `https://www.nfe.fazenda.gov.br/POrtal/exibirArquivo.aspx?conteudo=PSVK9st3J8U%3D`
- Portal NF-e - NT 2020.001 v.1.60 (manifestacao do destinatario, incluindo CPF; prazo atualizado em 2026): `https://www.nfe.fazenda.gov.br/Portal/exibirArquivo.aspx?AspxAutoDetectCookieSupport=1&conteudo=%2BWTd7iuD21s%3D`
- Portal NF-e - Web Services, incluindo Recepcao de Eventos do Ambiente Nacional: `https://www.nfe.fazenda.gov.br/PORTAL/WebServices.aspx?AspxAutoDetectCookieSupport=1`
- Portal NF-e - NT 2014.002 Web Service de Distribuicao de DF-e: `https://www.nfe.fazenda.gov.br/PORTAl/exibirArquivo.aspx?conteudo=C/xkRclIh74%3D`
- Portal NF-e - FAQ de consulta na internet: `https://www.nfe.fazenda.gov.br/Portal/perguntasFrequentes.aspx?AspxAutoDetectCookieSupport=1&tipoConteudo=auR4yGlWmRY%3D`
- Portal NF-e - Informe de manifestacao do destinatario em 90 dias (publicado em 27/05/2026, vigente a partir de 01/06/2026): `https://www.nfe.fazenda.gov.br/portal/informe.aspx?AspxAutoDetectCookieSupport=1&Informe=f9R6A+5SmSE%3D&ehCTG=false`
- Portal CT-e - FAQ de consulta na internet: `https://www.cte.fazenda.gov.br/portal/perguntasFrequentes.aspx?tipoConteudo=HC%2Fiuy94%2FRk%3D`
- SEF/SC - NFP-e e SAT para produtor primario: `https://www.sef.sc.gov.br/servicos/emitir-nfp-e-nota-fiscal-de-produtor-eletronica`
- SEF/SC - Consulta de notas em que o CPF consta como destinatario: `https://www.sef.sc.gov.br/noticias/fazenda-disponibiliza-ferramenta-que-permite-consultar-notas-fiscais-emitidas-com-cpf`
- SEF/SC - Nota Fiscal Facil para produtor primario: `https://www.sef.sc.gov.br/saiba-mais/nff-nota-fiscal-facil-produtor-primario`

## Diagnostico persistente das tentativas de manifestacao

Cada envio manual ou automatico cria um registro individual em `nfe_manifestacoes`. A resposta inclui e persiste `diagnostico` com etapa (`certificate`, `event_signing`, `wsdl`, `communication` ou `response`), indicacao se o POST pode ter sido enviado, status HTTP, codigo de transporte, operacao e `action` SOAP, estilo de entrada WSDL (`wrapped` ou `bare`), formato de `nfeDadosMsg` (`string` ou `any`), tipo e tamanho da resposta, Fault SOAP e duracao. O log estruturado `nfe_manifestacao_attempt` inclui esses metadados sem gravar chave de acesso, CPF/CNPJ, certificado ou corpo XML.

O SOAP bruto da resposta fica no armazenamento protegido e a tela administrativa `Buscas NF-e > Rotina e integracoes > Resumos e recuperacao de XML completo` mostra os dados da ultima tentativa. Quando houver retorno arquivado, use `Ver retorno SOAP`; esse conteudo e servido por `GET /nfe/:id/manifestacoes/:manifestacaoId/retorno?clienteId=...`, restrito a administrador e ao escopo do cliente/nota. A coluna de contagens distingue envios efetivos de consultas de XML, incluindo execucoes automaticas da fila e consultas sob demanda.

`requestMayHaveBeenSent=false` com etapa `wsdl` significa que a falha ocorreu ao carregar o contrato TLS/WSDL, antes do POST do evento. `transportErrorCode=UNABLE_TO_GET_ISSUER_CERT_LOCALLY` aponta para a cadeia de confianca TLS do processo servidor. HTTP 500 com etapa `response` guarda o Fault SOAP e o corpo bruto para diagnostico, mas permanece `resultado_indeterminado`: confirme os eventos na SEFAZ antes de autorizar um reenvio.

O envio usa o binding SOAP 1.2 e a operacao publicada no WSDL; mensagem, parte de entrada, elemento e tipo de `nfeDadosMsg` sao resolvidos pelas referencias do WSDL, respeitando entrada `wrapped` ou `bare`. O `action` segue no parametro do `Content-Type`, sem o cabecalho legado `SOAPAction`. O evento `210210` usa `dhEvento` em UTC (`+00:00`), valida o envelope pelo XSD `envEvento_v1.00.xsd` e o detalhe pelo XSD `e210210_v1.00.xsd`, e bloqueia prefixos de namespace no XML fiscal antes do POST, mantendo a assinatura valida apos a serializacao final.

