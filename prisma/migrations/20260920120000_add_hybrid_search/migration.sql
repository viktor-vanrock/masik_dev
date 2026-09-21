-- Keep the existing vector space until a successful GigaChat reindex replaces it.
-- Explicit configurations make generated expressions immutable and deterministic.
ALTER TABLE "benchmark_search_documents"
  ADD COLUMN "search_ru" tsvector GENERATED ALWAYS AS
    (to_tsvector('russian'::regconfig, "document_text")) STORED,
  ADD COLUMN "search_en" tsvector GENERATED ALWAYS AS
    (to_tsvector('english'::regconfig, "document_text")) STORED;

CREATE INDEX "benchmark_search_documents_search_ru_idx"
  ON "benchmark_search_documents" USING GIN ("search_ru");
CREATE INDEX "benchmark_search_documents_search_en_idx"
  ON "benchmark_search_documents" USING GIN ("search_en");
