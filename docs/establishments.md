# Estabelecimentos

O formulário `Clientes > Estabelecimentos > Adicionar estabelecimento` aceita o CEP e permite consultar o endereço e o código IBGE do município antes de salvar.

- `GET /estabelecimentos/cep/:cep` recebe o CEP com oito dígitos (com ou sem pontuação) e retorna `cep`, `logradouro`, `bairro`, `municipioNome`, `municipioCodigoIbge` e `uf`. A consulta é encaminhada pelo adapter ViaCEP.
- `POST /clientes/:clienteId/estabelecimentos` cadastra o estabelecimento. Um CNPJ já cadastrado para o mesmo cliente retorna `409 Conflict`; cliente inexistente retorna `404 Not Found`.
- `GET /clientes/:clienteId/estabelecimentos` lista estabelecimentos do cliente.
- `PATCH /estabelecimentos/:id?clienteId=<uuid>` atualiza o estabelecimento dentro do escopo do cliente.

Na tela de detalhes do cliente, use `Editar` na linha do estabelecimento para preencher ou corrigir a IE existente. Use `Adicionar estabelecimento` apenas para cadastrar outra propriedade. Para cliente produtor cadastrado por CPF, cada propriedade usa o mesmo CPF e exige uma inscricao estadual rural distinta. A combinacao CPF + IE duplicada retorna `409 Conflict`.

A migration `20261202103000_drop_legacy_establishment_cnpj_unique` remove o antigo indice unico por cliente+documento, que impedia cadastrar uma segunda propriedade com o mesmo CPF mesmo tendo IE diferente. O campo `inscricaoEstadual` aparece no cadastro e nos detalhes; o painel SEF/SC da tela `Buscas NF-e` usa CPF + IE para vincular cada XML a propriedade, mantendo um unico cursor por CPF e ambiente.
