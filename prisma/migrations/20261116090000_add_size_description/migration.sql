ALTER TABLE "catalog_test_projections"
ADD COLUMN "size_description" TEXT;

UPDATE "catalog_test_projections"
SET "size_description" = snapshot #>> '{specification,sizeDescription}'
WHERE jsonb_typeof(snapshot #> '{specification,sizeDescription}') = 'string';
