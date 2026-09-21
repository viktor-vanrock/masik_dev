CREATE EXTENSION IF NOT EXISTS vector;

CREATE SEQUENCE benchmark_search_projection_revision_seq START WITH 1;

CREATE TABLE benchmark_embedding_specification (
  embedding_spec_id VARCHAR(160) PRIMARY KEY,
  embedding_model VARCHAR(255) NOT NULL,
  embedding_dimension INTEGER NOT NULL CHECK (embedding_dimension > 0),
  text_template_version VARCHAR(160) NOT NULL,
  normalization VARCHAR(32) NOT NULL CHECK (normalization = 'l2'),
  active BOOLEAN NOT NULL DEFAULT FALSE,
  vector_store_revision BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX benchmark_embedding_specification_active_idx
ON benchmark_embedding_specification (embedding_spec_id)
WHERE active = TRUE;

INSERT INTO benchmark_embedding_specification (
  embedding_spec_id,
  embedding_model,
  embedding_dimension,
  text_template_version,
  normalization,
  active
) VALUES
  (
    'benchmark-retrieval-gigachat-v1',
    'Embeddings-2',
    1024,
    'benchmark-dataset:v1',
    'l2',
    TRUE
  ),
  (
    'benchmark-retrieval-mock-v1',
    'deterministic-hash-embedding-v1',
    1024,
    'benchmark-dataset:v1',
    'l2',
    TRUE
  );

CREATE TABLE benchmark_search_projections (
  benchmark_id VARCHAR(160) NOT NULL,
  dataset_id VARCHAR(160) NOT NULL,
  source_revision BIGINT NOT NULL CHECK (source_revision > 0),
  state VARCHAR(16) NOT NULL CHECK (state IN ('active', 'deleted')),
  benchmark_description TEXT NOT NULL,
  dataset_description TEXT NOT NULL,
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (benchmark_id, dataset_id)
);

CREATE INDEX benchmark_search_projections_active_idx
ON benchmark_search_projections (benchmark_id, dataset_id)
WHERE state = 'active';

CREATE TABLE benchmark_embeddings (
  embedding_spec_id VARCHAR(160) NOT NULL,
  benchmark_id VARCHAR(160) NOT NULL,
  dataset_id VARCHAR(160) NOT NULL,
  source_revision BIGINT NOT NULL CHECK (source_revision > 0),
  state VARCHAR(16) NOT NULL CHECK (state IN ('active', 'deleted')),
  content_hash CHAR(64),
  embedding vector(1024),
  mutation_id TEXT NOT NULL,
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (embedding_spec_id, benchmark_id, dataset_id),
  CONSTRAINT benchmark_embeddings_specification_fkey
    FOREIGN KEY (embedding_spec_id)
    REFERENCES benchmark_embedding_specification (embedding_spec_id)
    ON DELETE RESTRICT,
  CONSTRAINT benchmark_embeddings_payload_state_check CHECK (
    (
      state = 'active'
      AND content_hash ~ '^[0-9a-f]{64}$'
      AND embedding IS NOT NULL
    )
    OR (
      state = 'deleted'
      AND content_hash IS NULL
      AND embedding IS NULL
    )
  )
);

CREATE INDEX benchmark_embeddings_cosine_hnsw_idx
ON benchmark_embeddings
USING hnsw (embedding vector_cosine_ops)
WHERE state = 'active';

CREATE TABLE benchmark_embedding_mutations (
  mutation_id TEXT PRIMARY KEY,
  operation VARCHAR(16) NOT NULL CHECK (operation IN ('upsert', 'delete')),
  payload_hash CHAR(64) NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  response_json JSONB NOT NULL,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE benchmark_creator_jobs (
  id UUID PRIMARY KEY,
  interview_session_id TEXT NOT NULL UNIQUE,
  schema_version VARCHAR(160) NOT NULL,
  brief JSONB NOT NULL,
  request_hash CHAR(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  status VARCHAR(32) NOT NULL CHECK (status IN ('accepted')),
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Transactional outbox: projection triggers enqueue inside the same catalogue
-- transaction. A Nest worker delivers rows after commit and retries them with
-- a lease, so a process crash cannot silently lose a vector update.
CREATE TABLE benchmark_vector_outbox (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  operation VARCHAR(16) NOT NULL CHECK (operation IN ('upsert', 'delete')),
  benchmark_id VARCHAR(160) NOT NULL,
  dataset_id VARCHAR(160) NOT NULL,
  source_revision BIGINT NOT NULL CHECK (source_revision > 0),
  benchmark_description TEXT,
  dataset_description TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lease_token TEXT,
  lease_until TIMESTAMPTZ(6),
  processed_at TIMESTAMPTZ(6),
  last_error TEXT,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT benchmark_vector_outbox_document_check CHECK (
    (
      operation = 'upsert'
      AND benchmark_description IS NOT NULL
      AND dataset_description IS NOT NULL
    )
    OR operation = 'delete'
  )
);

CREATE INDEX benchmark_vector_outbox_pending_idx
ON benchmark_vector_outbox (available_at, id)
WHERE processed_at IS NULL;

CREATE OR REPLACE FUNCTION enqueue_benchmark_vector_event()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.source_revision = OLD.source_revision THEN
    RETURN NEW;
  END IF;
  INSERT INTO benchmark_vector_outbox (
    event_id,
    operation,
    benchmark_id,
    dataset_id,
    source_revision,
    benchmark_description,
    dataset_description
  ) VALUES (
    'catalogue-vector-' || NEW.source_revision::text,
    CASE WHEN NEW.state = 'active' THEN 'upsert' ELSE 'delete' END,
    NEW.benchmark_id,
    NEW.dataset_id,
    NEW.source_revision,
    CASE WHEN NEW.state = 'active' THEN NEW.benchmark_description ELSE NULL END,
    CASE WHEN NEW.state = 'active' THEN NEW.dataset_description ELSE NULL END
  )
  ON CONFLICT (event_id) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER benchmark_search_projection_outbox_trigger
AFTER INSERT OR UPDATE ON benchmark_search_projections
FOR EACH ROW EXECUTE FUNCTION enqueue_benchmark_vector_event();

-- Refresh all searchable dataset rows for one BenchmarkTest. A test with
-- DatasetSubset rows creates one projection per subset; a test without them
-- uses its own id as the single dataset id. BenchmarkTest is the public
-- catalogue card and therefore supplies benchmark_id.
CREATE OR REPLACE FUNCTION refresh_benchmark_search_projections(p_test_id VARCHAR)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  WITH desired AS (
    SELECT
      test.id AS benchmark_id,
      COALESCE(subset.id, test.id) AS dataset_id
    FROM benchmark_tests AS test
    JOIN benchmarks AS suite ON suite.id = test.benchmark_id
    LEFT JOIN dataset_subsets AS subset ON subset.test_id = test.id
    WHERE test.id = p_test_id
      AND test.deleted_at IS NULL
      AND suite.deleted_at IS NULL
  )
  UPDATE benchmark_search_projections AS projection
  SET
    source_revision = nextval('benchmark_search_projection_revision_seq'),
    state = 'deleted',
    updated_at = CURRENT_TIMESTAMP
  WHERE projection.benchmark_id = p_test_id
    AND projection.state <> 'deleted'
    AND NOT EXISTS (
      SELECT 1
      FROM desired
      WHERE desired.benchmark_id = projection.benchmark_id
        AND desired.dataset_id = projection.dataset_id
    );

  WITH desired AS (
    SELECT
      test.id AS benchmark_id,
      COALESCE(subset.id, test.id) AS dataset_id,
      COALESCE(
        NULLIF(BTRIM(test.description), ''),
        NULLIF(BTRIM(suite.description), ''),
        NULLIF(BTRIM(test.short_description), ''),
        NULLIF(BTRIM(test.task_description), ''),
        NULLIF(BTRIM(test.name), ''),
        NULLIF(BTRIM(suite.name), ''),
        test.id
      ) AS benchmark_description,
      CASE
        WHEN subset.id IS NOT NULL THEN COALESCE(
          NULLIF(BTRIM(subset.description), ''),
          NULLIF(BTRIM(subset.name), ''),
          subset.id
        )
        ELSE COALESCE(
          NULLIF(BTRIM(test.task_description), ''),
          NULLIF(BTRIM(test.short_description), ''),
          NULLIF(BTRIM(test.description), ''),
          NULLIF(BTRIM(test.name), ''),
          test.id
        )
      END AS dataset_description,
      nextval('benchmark_search_projection_revision_seq') AS source_revision
    FROM benchmark_tests AS test
    JOIN benchmarks AS suite ON suite.id = test.benchmark_id
    LEFT JOIN dataset_subsets AS subset ON subset.test_id = test.id
    WHERE test.id = p_test_id
      AND test.deleted_at IS NULL
      AND suite.deleted_at IS NULL
  )
  INSERT INTO benchmark_search_projections (
    benchmark_id,
    dataset_id,
    source_revision,
    state,
    benchmark_description,
    dataset_description,
    updated_at
  )
  SELECT
    desired.benchmark_id,
    desired.dataset_id,
    desired.source_revision,
    'active',
    desired.benchmark_description,
    desired.dataset_description,
    CURRENT_TIMESTAMP
  FROM desired
  ON CONFLICT (benchmark_id, dataset_id)
  DO UPDATE SET
    source_revision = EXCLUDED.source_revision,
    state = 'active',
    benchmark_description = EXCLUDED.benchmark_description,
    dataset_description = EXCLUDED.dataset_description,
    updated_at = CURRENT_TIMESTAMP
  WHERE (
    benchmark_search_projections.state,
    benchmark_search_projections.benchmark_description,
    benchmark_search_projections.dataset_description
  ) IS DISTINCT FROM (
    EXCLUDED.state,
    EXCLUDED.benchmark_description,
    EXCLUDED.dataset_description
  );
END;
$$;

CREATE OR REPLACE FUNCTION benchmark_test_search_projection_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM refresh_benchmark_search_projections(OLD.id);
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.id IS DISTINCT FROM NEW.id THEN
    PERFORM refresh_benchmark_search_projections(OLD.id);
  END IF;
  PERFORM refresh_benchmark_search_projections(NEW.id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER benchmark_tests_search_projection_trigger
AFTER INSERT OR UPDATE OR DELETE ON benchmark_tests
FOR EACH ROW EXECUTE FUNCTION benchmark_test_search_projection_trigger();

CREATE OR REPLACE FUNCTION dataset_subset_search_projection_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM refresh_benchmark_search_projections(OLD.test_id);
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.test_id IS DISTINCT FROM NEW.test_id THEN
    PERFORM refresh_benchmark_search_projections(OLD.test_id);
  END IF;
  PERFORM refresh_benchmark_search_projections(NEW.test_id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER dataset_subsets_search_projection_trigger
AFTER INSERT OR UPDATE OR DELETE ON dataset_subsets
FOR EACH ROW EXECUTE FUNCTION dataset_subset_search_projection_trigger();

CREATE OR REPLACE FUNCTION benchmark_suite_search_projection_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  test_row RECORD;
BEGIN
  FOR test_row IN
    SELECT id
    FROM benchmark_tests
    WHERE benchmark_id = NEW.id
  LOOP
    PERFORM refresh_benchmark_search_projections(test_row.id);
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE TRIGGER benchmarks_search_projection_trigger
AFTER UPDATE OF name, description, deleted_at ON benchmarks
FOR EACH ROW EXECUTE FUNCTION benchmark_suite_search_projection_trigger();

-- Seed a stable, revisioned feed for the catalogue that already exists when
-- this migration is deployed.
SELECT refresh_benchmark_search_projections(id)
FROM benchmark_tests;
