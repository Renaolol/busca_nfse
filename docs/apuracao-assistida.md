# Apuracao assistida CBS

## Escopo inicial

A primeira entrega acompanha consultas em lote das empresas cadastradas no app para as APIs de debitos, creditos, pagamentos e recolhimentos da CBS. Cada resultado fica associado a empresa e ao lote que o originou. A tela apresenta status, periodos encontrados, totais resumidos e acesso ao JSON integral devolvido pela Receita Federal.

IBS permanece fora do fluxo executavel enquanto o acesso ao piloto do CGIBS nao for validado. `APURACAO_IBS_ENABLED` fica desativada por padrao; habilitar a variavel nao cria acesso ao piloto nem substitui a implementacao e validacao do adapter IBS.

## Credenciais e ambientes

Configure um Client ID e Client Secret da Receita Integra por empresa. O backend cifra ambos com `CryptoService` (AES-256-GCM e `CERT_MASTER_KEY`); as credenciais nunca sao devolvidas pela API nem incluídas nos logs. O ambiente `producao_restrita` e o padrao da tela para validacao inicial. Credenciais de producao devem ser configuradas apenas depois da autorizacao do contribuinte.

Em desenvolvimento, `APURACAO_CBS_CLIENT_MODE=mock` usa respostas locais de teste. Em `NODE_ENV=production`, o adapter real e sempre selecionado para impedir que resultados simulados sejam apresentados como apuracao oficial.

## Fluxo operacional

1. Um usuario configura credenciais CBS e o ambiente para cada cliente.
2. Na tela **Apuracao assistida**, seleciona empresas habilitadas e inicia o lote.
3. O backend cria quatro solicitacoes por empresa. Um worker persistente envia cada consulta, registra o ticket remoto e volta a consultar a situacao ate o processamento concluir.
4. Para respostas concluidas, baixa a URL assinada sem encaminhar o token OAuth, guarda o JSON no storage e salva um resumo por periodo.
5. A tela atualiza lotes em andamento a cada 15 segundos. O JSON integral pode ser baixado por solicitacao concluida.

O worker usa leases para que duas instancias nao processem a mesma solicitacao ao mesmo tempo. O limite local e de quatro chamadas de inicio por API, por credencial e por dia no fuso `America/Sao_Paulo`; respostas de quota esgotada ficam visiveis como erro no lote. A consulta remota e assincrona, entao iniciar um lote nao significa que os dados ja estao prontos.

## API interna

- `GET /apuracao-assistida/configuracoes`: lista empresas configuradas, sem dados secretos.
- `PUT /apuracao-assistida/configuracoes/:clienteId`: cria ou atualiza credenciais, ambiente e status.
- `POST /apuracao-assistida/lotes`: cria o lote para os IDs informados.
- `GET /apuracao-assistida/lotes?limit=30`: lista lotes recentes e seus itens.
- `GET /apuracao-assistida/lotes/:id`: consulta o estado atual do lote.
- `GET /apuracao-assistida/solicitacoes/:id/resultado`: devolve o JSON integral de uma solicitacao concluida.

Os endpoints aplicam autenticacao, papel e escopo por cliente. Usuario com papel `cliente` so pode configurar e consultar sua empresa. A documentacao OpenAPI fica em `/api/docs` quando `ENABLE_SWAGGER=true`.

## Referencias oficiais

- [Documentacao das APIs de apuracao CBS da Receita Federal](https://docs.receitafederal.gov.br/apuracao-cbs/)
- [Guia oficial das APIs assincronas da CBS](https://docs.receitafederal.gov.br/apuracao-cbs/guiaapiassincrona.html)
- [FAQ oficial da apuracao CBS](https://docs.receitafederal.gov.br/apuracao-cbs/faq.html)
- [Manual da API de apuracao assistida IBS do CGIBS](https://cgibs.gov.br/upload/arquivos/202609/23171119-moc-api-apuracao-assistida-ibs-v1-10-23092026.pdf)
