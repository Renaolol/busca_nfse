# Apuracao assistida CBS

## Escopo inicial

A primeira entrega acompanha consultas em lote das empresas cadastradas no app para as APIs de debitos, creditos, pagamentos e recolhimentos da CBS. Cada resultado fica associado a empresa e ao lote que o originou. A tela apresenta status, uma tabela financeira consolidada por empresa e competencia, totais resumidos e acesso ao JSON integral devolvido pela Receita Federal. Pagamentos PCONT e recolhimentos RAD sao separados no resumo para evitar dupla contagem.

IBS permanece fora do fluxo executavel enquanto o acesso ao piloto do CGIBS nao for validado. `APURACAO_IBS_ENABLED` fica desativada por padrao; habilitar a variavel nao cria acesso ao piloto nem substitui a implementacao e validacao do adapter IBS.

## Credenciais e ambientes

O login interno do app e a autenticacao da Receita sao independentes: o backend precisa obter um token OAuth da Receita Integra para consultar a CBS. As credenciais podem ser configuradas de duas formas:

- **Credencial própria da empresa:** Client ID e Client Secret ficam associados somente à empresa cadastrada.
- **Perfil compartilhado:** Client ID e Client Secret ficam em um perfil interno de empresa/procurador e podem ser associados a varias empresas autorizadas.

O titular do perfil compartilhado precisa ter autorização para cada CNPJ consultado na Receita. Use o mesmo ambiente do perfil e da empresa. O backend cifra os segredos com `CryptoService` (AES-256-GCM e `CERT_MASTER_KEY`); a API nunca os devolve nem os inclui em logs. O ambiente `producao_restrita` e o padrao para validacao inicial. Configure credenciais de producao somente depois de confirmar a autorizacao do titular e do contribuinte.

Em desenvolvimento, `APURACAO_CBS_CLIENT_MODE=mock` usa respostas locais de teste. Em `NODE_ENV=production`, o adapter real e sempre selecionado para impedir que resultados simulados sejam apresentados como apuracao oficial.

## Fluxo operacional

1. Um usuario configura uma credencial própria para a empresa ou cria um perfil compartilhado e o associa às empresas autorizadas.
2. Na tela **Apuracao assistida**, seleciona empresas habilitadas e inicia o lote.
3. O backend cria quatro solicitacoes por empresa. Um worker persistente envia cada consulta, registra o ticket remoto e volta a consultar a situacao ate o processamento concluir.
4. O token OAuth e compartilhado em cache entre empresas que usam o mesmo perfil. Para respostas concluidas, o backend baixa a URL assinada sem encaminhar o token OAuth, guarda o JSON no storage e salva um resumo por periodo.
5. A tela atualiza lotes em andamento a cada 15 segundos. O JSON integral pode ser baixado por solicitacao concluida.

O worker usa leases para que duas instancias nao processem a mesma solicitacao ao mesmo tempo. O limite local e de quatro chamadas de inicio por API, por credencial e por dia no fuso `America/Sao_Paulo`; respostas de quota esgotada ficam visiveis como erro no lote. A consulta remota e assincrona, entao iniciar um lote nao significa que os dados ja estao prontos.

Respostas HTTP 429 durante consultas de status ou de download nao encerram imediatamente um ticket ja aceito: o worker agenda nova tentativa usando `Retry-After`, quando enviado, ou espera progressivamente entre cinco minutos e uma hora. Tickets antigos com erro de limite, URL de download ou divergencia de CNPJ sao retomados usando o mesmo ticket. Para validar o contribuinte, o adapter aceita `ni` com a raiz de oito caracteres ou com CNPJ completo de 14 caracteres, usando os oito primeiros; uma divergencia persistente mostra as duas raizes para diagnostico. URLs assinadas sao baixadas sem token ou headers extras e aceitas apenas por HTTPS em hosts `*.gov.br` ou AWS (`*.amazonaws.com`).

## API interna

- `GET /apuracao-assistida/credenciais`: lista perfis compartilhados, sem dados secretos (usuarios `admin` e `comum`).
- `POST /apuracao-assistida/credenciais`: cria um perfil compartilhado (usuarios `admin` e `comum`).
- `PUT /apuracao-assistida/credenciais/:id`: atualiza nome, ambiente, status ou credenciais de um perfil (usuarios `admin` e `comum`). Os campos de segredo podem ficar vazios para manter os valores atuais.
- `GET /apuracao-assistida/configuracoes`: lista empresas configuradas e a origem da credencial, sem dados secretos.
- `PUT /apuracao-assistida/configuracoes/:clienteId`: cria ou atualiza o ambiente, status e origem da credencial. Envie `credencialId` para associar um perfil compartilhado; envie `clientId` e `clientSecret` para usar credenciais próprias da empresa.
- `POST /apuracao-assistida/lotes`: cria o lote para os IDs informados.
- `GET /apuracao-assistida/lotes?limit=30`: lista lotes recentes e seus itens.
- `GET /apuracao-assistida/lotes/:id`: consulta o estado atual do lote.
- `GET /apuracao-assistida/solicitacoes/:id/resultado`: devolve o JSON integral de uma solicitacao concluida.

Os endpoints aplicam autenticacao, papel e escopo por cliente. Usuario com papel `cliente` so pode configurar e consultar sua empresa. A documentacao OpenAPI fica em `/api/docs` quando `ENABLE_SWAGGER=true`.

Erros retornados pela Receita mostram a etapa da integração (autenticação do token, abertura da consulta, consulta de status ou download), o código do provedor quando disponível e o HTTP status. Isso permite separar credenciais recusadas de erros no corpo da solicitação CBS.

## Referencias oficiais

- [Documentacao das APIs de apuracao CBS da Receita Federal](https://docs.receitafederal.gov.br/apuracao-cbs/)
- [Guia oficial das APIs assincronas da CBS](https://docs.receitafederal.gov.br/apuracao-cbs/guiaapiassincrona.html)
- [FAQ oficial da apuracao CBS](https://docs.receitafederal.gov.br/apuracao-cbs/faq.html)
- [Manual da API de apuracao assistida IBS do CGIBS](https://cgibs.gov.br/upload/arquivos/202609/23171119-moc-api-apuracao-assistida-ibs-v1-10-23092026.pdf)
