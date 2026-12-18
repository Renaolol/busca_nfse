CREATE TYPE "ApuracaoCBSAmbiente" AS ENUM ('producao', 'producao_restrita');
CREATE TYPE "ApuracaoCBSApiTipo" AS ENUM ('debitos', 'creditos', 'pagamentos', 'recolhimentos');
CREATE TYPE "ApuracaoCBSStatusLote" AS ENUM ('processando', 'concluido', 'concluido_com_erro', 'erro');
CREATE TYPE "ApuracaoCBSStatusSolicitacao" AS ENUM ('aguardando', 'processando', 'concluida', 'erro', 'expirada', 'limite_diario');

CREATE TABLE "apuracao_cbs_configuracoes" (
    "id" UUID NOT NULL,
    "cliente_id" UUID NOT NULL,
    "cnpj_base" VARCHAR(8) NOT NULL,
    "client_id_criptografado" TEXT NOT NULL,
    "client_secret_criptografado" TEXT NOT NULL,
    "ambiente" "ApuracaoCBSAmbiente" NOT NULL DEFAULT 'producao_restrita',
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "apuracao_cbs_configuracoes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "apuracao_cbs_lotes" (
    "id" UUID NOT NULL,
    "status" "ApuracaoCBSStatusLote" NOT NULL DEFAULT 'processando',
    "total_empresas" INTEGER NOT NULL,
    "usuario_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "apuracao_cbs_lotes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "apuracao_cbs_solicitacoes" (
    "id" UUID NOT NULL,
    "lote_id" UUID NOT NULL,
    "configuracao_id" UUID NOT NULL,
    "tipo" "ApuracaoCBSApiTipo" NOT NULL,
    "status" "ApuracaoCBSStatusSolicitacao" NOT NULL DEFAULT 'aguardando',
    "tiquete_solicitacao" VARCHAR(160),
    "tempo_estimado_segundos" INTEGER,
    "codigo_erro" VARCHAR(100),
    "mensagem_erro" TEXT,
    "arquivo_storage_key" TEXT,
    "resumo" JSONB,
    "solicitado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "enviado_em" TIMESTAMP(3),
    "proxima_consulta_em" TIMESTAMP(3),
    "ultima_consulta_em" TIMESTAMP(3),
    "concluido_em" TIMESTAMP(3),
    "tentativas_consulta" INTEGER NOT NULL DEFAULT 0,
    "lease_id" UUID,
    "lease_ate" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "apuracao_cbs_solicitacoes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "apuracao_cbs_cotas" (
    "id" UUID NOT NULL,
    "credential_fingerprint" VARCHAR(64) NOT NULL,
    "tipo" "ApuracaoCBSApiTipo" NOT NULL,
    "dia" VARCHAR(10) NOT NULL,
    "chamadas" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "apuracao_cbs_cotas_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "apuracao_cbs_configuracoes_cliente_id_key" ON "apuracao_cbs_configuracoes"("cliente_id");
CREATE INDEX "apuracao_cbs_lotes_created_at_idx" ON "apuracao_cbs_lotes"("created_at");
CREATE UNIQUE INDEX "apuracao_cbs_solicitacoes_lote_config_tipo_key" ON "apuracao_cbs_solicitacoes"("lote_id", "configuracao_id", "tipo");
CREATE INDEX "apuracao_cbs_solicitacoes_status_proxima_idx" ON "apuracao_cbs_solicitacoes"("status", "proxima_consulta_em");
CREATE INDEX "apuracao_cbs_solicitacoes_config_solicitado_idx" ON "apuracao_cbs_solicitacoes"("configuracao_id", "solicitado_em");
CREATE INDEX "apuracao_cbs_solicitacoes_tiquete_idx" ON "apuracao_cbs_solicitacoes"("tiquete_solicitacao");
CREATE UNIQUE INDEX "apuracao_cbs_cotas_credencial_tipo_dia_key" ON "apuracao_cbs_cotas"("credential_fingerprint", "tipo", "dia");

ALTER TABLE "apuracao_cbs_configuracoes" ADD CONSTRAINT "apuracao_cbs_configuracoes_cliente_id_fkey" FOREIGN KEY ("cliente_id") REFERENCES "clientes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "apuracao_cbs_lotes" ADD CONSTRAINT "apuracao_cbs_lotes_usuario_id_fkey" FOREIGN KEY ("usuario_id") REFERENCES "usuarios"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "apuracao_cbs_solicitacoes" ADD CONSTRAINT "apuracao_cbs_solicitacoes_lote_id_fkey" FOREIGN KEY ("lote_id") REFERENCES "apuracao_cbs_lotes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "apuracao_cbs_solicitacoes" ADD CONSTRAINT "apuracao_cbs_solicitacoes_configuracao_id_fkey" FOREIGN KEY ("configuracao_id") REFERENCES "apuracao_cbs_configuracoes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
