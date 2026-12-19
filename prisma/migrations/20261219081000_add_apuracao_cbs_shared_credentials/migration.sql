CREATE TABLE "apuracao_cbs_credenciais" (
    "id" UUID NOT NULL,
    "nome" VARCHAR(120) NOT NULL,
    "client_id_criptografado" TEXT NOT NULL,
    "client_secret_criptografado" TEXT NOT NULL,
    "ambiente" "ApuracaoCBSAmbiente" NOT NULL DEFAULT 'producao_restrita',
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "apuracao_cbs_credenciais_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "apuracao_cbs_configuracoes"
    ALTER COLUMN "client_id_criptografado" DROP NOT NULL,
    ALTER COLUMN "client_secret_criptografado" DROP NOT NULL,
    ADD COLUMN "credencial_id" UUID;

CREATE INDEX "apuracao_cbs_configuracoes_credencial_id_idx"
    ON "apuracao_cbs_configuracoes"("credencial_id");

ALTER TABLE "apuracao_cbs_configuracoes"
    ADD CONSTRAINT "apuracao_cbs_configuracoes_credencial_id_fkey"
    FOREIGN KEY ("credencial_id") REFERENCES "apuracao_cbs_credenciais"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
