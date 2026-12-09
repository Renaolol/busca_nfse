# Distribuicao de NF-e modelo 55 pela SEF/SC

Esta integracao e separada da distribuicao nacional DF-e e do servico de NFC-e SC. O adapter fica em `src/integrations/nfe-sc`, o modulo NestJS em `src/modules/nfe-sc`, e o NSU e a relacao documento/NSU ficam nas tabelas `nfe_sc_sync_controle` e `nfe_sc_documentos_distribuidos`.

## Regras oficiais verificadas

O boletim tecnico vigente publicado pela SEF/SC e a versao 2.02-1, atualizada em 31/08/2026. Ele especifica o Web Service `NfeDownload`, metodo `NfeDownloadContab`, endpoint de producao `https://satnfe.sef.sc.gov.br/ws/distribuicao/nfedownloadV2.asmx`, SOAP com autenticacao mutua ICP-Brasil e TLS 1.2. O servico e publicado somente em producao.

O envelope SOAP segue o WSDL publicado: a operacao e `NfeDownloadContab`, o conteudo vai dentro do parametro `pXml`, e o cabecalho `SOAPAction` usa `http://www.satnfe.sef.sc.gov.br/ws/distribuicao-v2/NfeDownloadContab`.

O pedido envia CPF ou CNPJ consultado, `indXML=1`, `indAtor` (1 emitente, 2 destinatario, 3 emitente ou destinatario, 9 emitente e destinatario) e `ultNuNSU`. Para esta integracao o CPF e lido do estabelecimento cadastrado; nao e aceito um CPF arbitrario no corpo da API. O lote e compactado em GZIP, contem no maximo 50 documentos e pode trazer `nfeProc` ou `procEventoNFe`.

O controle SEF/SC e por interessado e ambiente. O primeiro pedido usa NSU zero. Lotes de 50 podem ser continuados imediatamente; respostas `cStat=117` ou `cStat=118` com menos de 50 documentos significam sincronismo completo no momento e pedem espera de 12 horas. Para `cStat=110` o manual pede uma hora; `cStat=657` e bloqueio por excesso de tentativas, entao o cliente espera 12 horas por seguranca. `cStat=632` indica solicitacao fora do periodo de disponibilidade: o cursor fica parado e nao ha nova tentativa automatica. O manual informa disponibilidade do mes atual e das duas referencias anteriores. A pagina de servico tambem publica limite de 8 requisicoes por segundo por IP e 40 simultaneas em producao; o NotaSync espaça os inicios das chamadas desta integracao por processo.

O requisitante precisa ser contabilista e estar vinculado ao CPF/CNPJ consultado. O e-CPF do contabilista ou e-CNPJ da empresa contabil com o CPF responsavel no certificado podem autenticar. A SEF/SC verifica esse vinculo e responde `cStat=8002` quando o requisitante nao e contabilista do alvo; `8001`/`8004` tambem indicam falta de vinculo entre alvo e NSU/chave. Erros de certificado incluem `280` a `286`. A confirmacao registrada no NotaSync e uma declaracao administrativa de que o vinculo foi verificado externamente; ela nao substitui a verificacao que a SEF/SC faz em cada consulta.

## Configuracao segura

- O modo padrao e mock. Use `NFE_SC_CLIENT_MODE=mock` para desenvolvimento/testes; respostas simuladas informam que nenhuma consulta foi enviada e nao criam a espera oficial de 12 horas. O cliente real so e selecionado fora de `NODE_ENV=test` quando a variavel for exatamente `real`; respostas reais `cStat=117` ou `cStat=118` com lote abaixo de 50 aplicam a espera oficial de 12 horas.
- A pagina `Buscas NF-e` exibe para administradores o painel `NF-e modelo 55 de produtores rurais — SEF/SC`, com configuracao, cursor, status, acoes de consulta/pausa e ultimos documentos importados. No modo mock, nenhuma consulta e enviada a SEF/SC e nenhum certificado real e usado.
- Configure pelo endpoint administrativo somente depois de confirmar, fora do NotaSync, que o titular do A1 contabilista tem vinculo com o produtor na SEF/SC. O servico retorna `8002` se a autorizacao nao estiver reconhecida.
- A configuracao aceita somente estabelecimento ativo com CPF valido e IE rural cadastrada, alem de certificado A1 ativo, nao vencido e vinculado ao cliente ou a uma das propriedades do mesmo CPF. A IE precisa ser unica por produtor. Trocar propriedade ou certificado preserva o cursor; o controle continua associado ao primeiro estabelecimento que o criou. O filtro `indAtor` fica imutavel depois do primeiro NSU para evitar pular documentos.
- Cada CPF tem um unico cursor SEF/SC por cliente e ambiente, ainda que possua varias propriedades/IEs. O XML identifica a propriedade pela IE do lado em que o CPF consultado atua; quando nao houver IE correspondente, usa-se o estabelecimento associado ao controle. A IE do emitente e do destinatario tambem fica armazenada no documento normalizado.
- O agendamento automatico e opt-in: mantenha `NFE_SC_AUTO_RUN_ENABLED=false` (padrao) para execucao manual; com `true`, somente controles criados e confirmados por administrador, ativos e vencidos entram na fila. Controles pausados ficam fora. O consumidor conserva leases, cursor independente, espera configurada e limites de requisicoes por processo.
- A integracao nao envia manifestacao do destinatario e nao consulta certificado real durante a configuracao. O XML do certificado e a senha continuam usando o storage criptografado existente.
- Logs nao registram CPF/CNPJ, certificado, chave, XML ou resposta SOAP. Mensagens de status redigem identificadores que possam aparecer em `xMotivo`.
- Falhas do cliente real exibem categoria segura: transporte inclui codigo de rede/TLS quando disponivel, erro HTTP inclui status, e falha ao carregar o A1 aparece como erro de certificado. Detalhes tecnicos inesperados sao omitidos; senha, conteudo do certificado, CPF/CNPJ e resposta SOAP nao sao incluidos na mensagem.

### Certificado em outra propriedade do mesmo produtor

O controle por CPF pode manter como ancora a primeira propriedade cadastrada. O certificado A1 do contabilista pode estar vinculado a essa propriedade, a outra propriedade ativa com o mesmo CPF ou ao cliente. O adapter confere o cliente e o CPF da propriedade vinculada antes de abrir a conexao TLS; certificado de outra propriedade ou cliente continua bloqueado.

## Endpoints

Todos os endpoints sao administrativos e respeitam o escopo de `clienteId`.

- `GET /nfe-sc/status` informa somente `clientMode: mock|real`, sem dados de certificados.
- `GET /nfe-sc/controles?clienteId=<uuid>` lista o cursor, estado, certificado selecionado e a confirmacao administrativa.
- `POST /nfe-sc/controles` configura `{ clienteId, estabelecimentoId, certificadoId, ambiente: "producao", indAtor, autorizacaoContabilistaConfirmada: true }`. A confirmacao e obrigatoria.
- `POST /nfe-sc/controles/:id/rodar-agora` inicia a busca em segundo plano; `GET /nfe-sc/controles` mostra progresso e proxima tentativa.
- `POST /nfe-sc/controles/:id/pausar` pausa o controle sem alterar o ultimo NSU confirmado nem apagar uma janela de espera oficial ja definida.
- `GET /nfe-sc/documentos?clienteId=<uuid>&page=1&pageSize=100` lista NF-e/eventos recebidos desta origem junto com o NSU SEF/SC, ordenados do NSU mais recente ao mais antigo. `pageSize` aceita até 1000 para consultar todo o histórico paginado.

O cursor so avanca depois que o documento e validado pelo parser, persistido pelo fluxo comum da NF-e e o par controle/NSU/documento e gravado. Falha entre essas etapas deixa o NSU atual intacto; a repeticao e idempotente por controle/NSU e a NF-e continua deduplicada por ambiente + chave de acesso. O NSU SEF/SC nao e gravado na coluna de NSU da distribuicao nacional.

## Diferenca das cinco consultas

1. **Distribuicao nacional DF-e (`distNSU`)**: lote incremental por CPF/CNPJ interessado, com cursor nacional e documentos/eventos que o Ambiente Nacional disponibiliza para aquele ator. Pode retornar `resNFe` em vez do XML completo.
2. **Consulta nacional pontual (`consNSU`/`consChNFe`)**: consulta de um NSU faltante ou de uma chave, sem alterar o cursor incremental. A resposta depende das regras e da disponibilidade do documento para o certificado/ator.
3. **Manifestacao do destinatario**: evento fiscal explicito. O XML completo pode ficar disponivel depois de evento aceito e consulta pontual posterior, mas o evento nao garante liberacao. O NotaSync nao manifesta automaticamente; Ciencia nao confirma recebimento nem deve ser enviada apenas para tentar obter XML.
4. **Distribuicao de NF-e modelo 55 SEF/SC**: servico estadual acima, voltado a contabilistas com vinculo reconhecido, janela propria e NSU proprio por interessado.
5. **Distribuicao NFC-e SC**: integracao existente em `src/integrations/nfce-sc` e `/nfce-sc`, para modelo 65, com outro endpoint, regras e cursor `nfce_sc_sync_controle`.

## Referencias oficiais

- [Pagina SEF/SC: Web service para Download de NFe](https://www.sef.sc.gov.br/saiba-mais/web-service-para-download-de-nfe)
- [WSDL oficial do Web service](https://satnfe.sef.sc.gov.br/ws/distribuicao/nfedownloadV2.asmx?WSDL)
- [Boletim tecnico SEF/SC v2.02-1 e schemas](https://www.sef.sc.gov.br/api/download?id=8611&mime=application%2Fx-zip-compressed&nomeArquivo=Boletim+Tecnico+com+a+Documenta%C3%A7%C3%A3o+do+Web+Service+-+Vers%C3%A3o+2.02-1.zip)
- [Pagina SEF/SC: Web service para Download de NFCe](https://www.sef.sc.gov.br/saiba-mais/web-service-para-download-de-nfce)
- [Pagina oficial de Notas Tecnicas NF-e, com NT 2014.002 v1.40](https://www.nfe.fazenda.gov.br/portal/consulta.aspx/listaConteudo.aspx?AspxAutoDetectCookieSupport=1&tipoConteudo=04BIflQt1aY%3D)
- [NT 2014.002 v1.40 - arquivo oficial](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=uWO2d%2FgTuWg%3D)

## Operacao pela interface

1. Cadastre o cliente produtor com CPF e informe a IE no estabelecimento principal. Se ele ja existir sem IE, abra os detalhes do cliente e use `Editar` na linha desse estabelecimento para preencher a IE. Use `Adicionar estabelecimento` para cada outra propriedade, sempre com o mesmo CPF e uma IE distinta.
2. Em `Buscas NF-e`, abra `NF-e modelo 55 de produtores rurais — SEF/SC`, selecione produtor, propriedade/IE, certificado A1 de contabilista, filtro de ator e confirme que o vinculo foi verificado na SEF/SC.
3. Salve a configuracao e use `Consultar agora`; o painel mostra o cursor, a ultima atividade, mensagens de retorno, quantidade importada e os NSUs recentes. A consulta roda em segundo plano e pode ser pausada sem perder o cursor.
4. Os documentos persistidos tambem aparecem nas telas normais de NF-e e podem ser baixados conforme as permissoes e disponibilidade do XML.

Se o titular do A1 selecionado for o proprio produtor, isso nao comprova que ele esteja cadastrado como contabilista na SEF/SC. A caixa de confirmacao so deve ser marcada depois de verificar esse vinculo externo; ela nao transforma o certificado do produtor em certificado de contabilista nem contorna a autorizacao da SEF/SC. Para buscar NF-e com o certificado do produtor como destinatario, use a distribuicao nacional DF-e e o fluxo de resumos/manifestacao descrito em [docs/nfe-distribuicao.md](nfe-distribuicao.md).

A migration `20261201120000_add_rural_nfe_ie_support` adiciona IE ao estabelecimento e aos dados da NF-e. A migration `20261202103000_drop_legacy_establishment_cnpj_unique` remove o indice antigo por cliente+CPF/CNPJ que impedia cadastrar varias propriedades para o mesmo produtor. Em conjunto, elas permitem varias propriedades por CPF/IE e mantem um indice unico parcial para impedir duplicidade de CNPJ empresarial. O cursor nacional existente tambem e deduplicado por CPF ao ativar a busca quando o produtor possui varias propriedades.
