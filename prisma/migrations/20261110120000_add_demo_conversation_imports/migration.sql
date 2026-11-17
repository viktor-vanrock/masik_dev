CREATE TABLE "demo_conversation_imports" (
    "actor_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "idempotency_key" UUID NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "conversation_id" UUID NOT NULL REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "inventor_job_id" UUID NOT NULL,
    "producer_job_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "demo_conversation_imports_pkey" PRIMARY KEY ("actor_id", "idempotency_key")
);
CREATE UNIQUE INDEX "demo_conversation_imports_conversation_id_key" ON "demo_conversation_imports"("conversation_id");
