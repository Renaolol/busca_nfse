-- A migration de suporte rural substitui a unicidade por CPF+IE, mas a
-- constraint original foi criada como índice único e precisa ser removida
-- com DROP INDEX (DROP CONSTRAINT não remove esse índice).
ALTER TABLE "cliente_estabelecimentos"
DROP CONSTRAINT IF EXISTS "cliente_estabelecimentos_cliente_id_cnpj_key";

DROP INDEX IF EXISTS "cliente_estabelecimentos_cliente_id_cnpj_key";
