ALTER TABLE "cliente_estabelecimentos"
ADD COLUMN "inscricao_estadual" VARCHAR(50) NOT NULL DEFAULT '';

ALTER TABLE "cliente_estabelecimentos"
DROP CONSTRAINT IF EXISTS "cliente_estabelecimentos_cliente_id_cnpj_key";

ALTER TABLE "cliente_estabelecimentos"
ADD CONSTRAINT "cliente_estabelecimentos_cliente_cnpj_ie_key"
UNIQUE ("cliente_id", "cnpj", "inscricao_estadual");

-- Mantem a regra de um cadastro por CNPJ e permite varias propriedades pelo CPF + IE.
CREATE UNIQUE INDEX "cliente_estabelecimentos_cliente_cnpj_cnpj_key"
ON "cliente_estabelecimentos" ("cliente_id", "cnpj")
WHERE length("cnpj") = 14;

ALTER TABLE "nfe_documentos"
ADD COLUMN "ie_emitente" VARCHAR(50),
ADD COLUMN "ie_destinatario" VARCHAR(50);
