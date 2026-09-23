CREATE TABLE "catalog_seed_state" (
  "id" SMALLINT NOT NULL DEFAULT 1,
  "bundle_sha256" VARCHAR(64) NOT NULL,
  "source_sha256" VARCHAR(64) NOT NULL,
  "catalog_sha256" VARCHAR(64) NOT NULL,
  "manifest_sha256" VARCHAR(64) NOT NULL,
  "sheet" VARCHAR(255) NOT NULL,
  "applied_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "catalog_seed_state_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "catalog_seed_state_singleton_check" CHECK ("id" = 1)
);
