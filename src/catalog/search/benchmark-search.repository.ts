import { Injectable } from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import {
  benchmarkSearchSourceSelect,
  BenchmarkSearchSource,
  SearchDocumentRow,
  SearchDocumentUpsert,
} from './types';

@Injectable()
export class BenchmarkSearchRepository {
  constructor(private readonly prisma: PrismaService) {}

  findSource(id: string): Promise<BenchmarkSearchSource | null> {
    return this.prisma.benchmarkTest.findUnique({
      where: { id },
      select: benchmarkSearchSourceSelect,
    });
  }

  findSources(ids: readonly string[]): Promise<BenchmarkSearchSource[]> {
    return this.prisma.benchmarkTest.findMany({
      where: { id: { in: [...ids] } },
      select: benchmarkSearchSourceSelect,
      orderBy: { id: 'asc' },
    });
  }

  async findSearchableIds(): Promise<string[]> {
    const rows = await this.prisma.benchmarkTest.findMany({
      where: {
        deletedAt: null,
        validationStatus: { in: ['published', 'validation'] },
        benchmark: { deletedAt: null },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });

    return rows.map((row) => row.id);
  }

  async findSearchableIdsBySuite(benchmarkId: string): Promise<string[]> {
    const rows = await this.prisma.benchmarkTest.findMany({
      where: {
        benchmarkId,
        deletedAt: null,
        validationStatus: { in: ['published', 'validation'] },
        benchmark: { deletedAt: null },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });

    return rows.map((row) => row.id);
  }

  async findOutOfSyncIds(embeddingSpecId: string, dimensions: number): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT tests."id" FROM "benchmark_tests" AS tests
      INNER JOIN "benchmarks" AS suites ON suites."id" = tests."benchmark_id"
      LEFT JOIN "benchmark_search_documents" AS documents ON documents."benchmark_test_id" = tests."id"
      WHERE tests."validation_status" IN ('published', 'validation')
        AND tests."deleted_at" IS NULL AND suites."deleted_at" IS NULL
        AND (documents."benchmark_test_id" IS NULL
          OR documents."source_updated_at" <> tests."updated_at"
          OR documents."embedding_spec_id" <> ${embeddingSpecId}
          OR documents."embedding_dimensions" <> ${dimensions})
      ORDER BY tests."id"
    `;
    return rows.map((row) => row.id);
  }

  async upsertDocument(data: SearchDocumentUpsert): Promise<void> {
    const vector = this.vectorLiteral(data.embedding);

    await this.prisma.$executeRaw`
      INSERT INTO "benchmark_search_documents" (
        "benchmark_test_id",
        "document_text",
        "content_hash",
        "embedding",
        "embedding_spec_id",
        "embedding_dimensions",
        "source_updated_at",
        "embedded_at",
        "created_at",
        "updated_at"
      ) VALUES (
        ${data.benchmarkTestId},
        ${data.documentText},
        ${data.contentHash},
        ${vector}::vector,
        ${data.embeddingSpecId},
        ${data.embedding.length},
        ${data.sourceUpdatedAt},
        NOW(),
        NOW(),
        NOW()
      )
      ON CONFLICT ("benchmark_test_id") DO UPDATE SET
        "document_text" = EXCLUDED."document_text",
        "content_hash" = EXCLUDED."content_hash",
        "embedding" = EXCLUDED."embedding",
        "embedding_spec_id" = EXCLUDED."embedding_spec_id",
        "embedding_dimensions" = EXCLUDED."embedding_dimensions",
        "source_updated_at" = EXCLUDED."source_updated_at",
        "embedded_at" = NOW(),
        "updated_at" = NOW()
    `;
  }

  async deleteDocument(benchmarkTestId: string): Promise<void> {
    await this.prisma.$executeRaw`
      DELETE FROM "benchmark_search_documents"
      WHERE "benchmark_test_id" = ${benchmarkTestId}
    `;
  }

  async deleteDocumentsOutsideSpec(embeddingSpecId: string): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM "benchmark_search_documents"
      WHERE "embedding_spec_id" <> ${embeddingSpecId}
    `;
  }

  async invalidateAllDocuments(): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE "benchmark_search_documents"
      SET "source_updated_at" = TO_TIMESTAMP(0),
          "updated_at" = NOW()
    `;
  }

  async deleteDocumentsBySuite(benchmarkId: string): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM "benchmark_search_documents" AS documents
      USING "benchmark_tests" AS tests
      WHERE documents."benchmark_test_id" = tests."id"
        AND tests."benchmark_id" = ${benchmarkId}
    `;
  }

  async search(params: {
    query: string;
    embedding: readonly number[];
    embeddingSpecId: string;
    limit: number;
  }): Promise<SearchDocumentRow[]> {
    const vector = this.vectorLiteral(params.embedding);

    return this.prisma.$queryRaw<SearchDocumentRow[]>(Prisma.sql`
      WITH eligible AS NOT MATERIALIZED (
        SELECT
          documents."benchmark_test_id",
          documents."document_text",
          documents."embedding",
          documents."search_ru",
          documents."search_en",
          documents."source_updated_at"
        FROM "benchmark_search_documents" AS documents
        INNER JOIN "benchmark_tests" AS tests
          ON tests."id" = documents."benchmark_test_id"
        INNER JOIN "benchmarks" AS suites
          ON suites."id" = tests."benchmark_id"
        WHERE documents."embedding_spec_id" = ${params.embeddingSpecId}
          AND documents."embedding_dimensions" = ${params.embedding.length}
          AND documents."source_updated_at" = tests."updated_at"
          AND tests."validation_status" IN ('published', 'validation')
          AND tests."deleted_at" IS NULL
          AND suites."deleted_at" IS NULL
      ), query AS (
        SELECT websearch_to_tsquery('russian', ${params.query}) AS ru,
               websearch_to_tsquery('english', ${params.query}) AS en
      ), vector_candidates AS (
        SELECT "benchmark_test_id", "embedding" <=> ${vector}::vector AS distance
        FROM eligible
        WHERE ("embedding" <=> ${vector}::vector) IS NOT NULL
        ORDER BY distance, "benchmark_test_id"
        LIMIT ${params.limit}
      ), vector_ranked AS (
        SELECT *, ROW_NUMBER() OVER (ORDER BY distance, "benchmark_test_id") AS rank
        FROM vector_candidates
      ), text_candidates AS (
        SELECT "benchmark_test_id",
          GREATEST(ts_rank_cd("search_ru", query.ru, 32),
                   ts_rank_cd("search_en", query.en, 32)) AS relevance
        FROM eligible CROSS JOIN query
        WHERE "search_ru" @@ query.ru OR "search_en" @@ query.en
        ORDER BY relevance DESC, "benchmark_test_id"
        LIMIT ${params.limit}
      ), text_ranked AS (
        SELECT *, ROW_NUMBER() OVER (ORDER BY relevance DESC, "benchmark_test_id") AS rank
        FROM text_candidates
      ), fused AS (
        SELECT COALESCE(v."benchmark_test_id", t."benchmark_test_id") AS id,
          -- Normalized reciprocal rank fusion: no external reranking model.
          (COALESCE(1.0 / (60 + v.rank), 0) +
           COALESCE(1.0 / (60 + t.rank), 0)) * 30.5 AS score
        FROM vector_ranked v FULL OUTER JOIN text_ranked t
          ON v."benchmark_test_id" = t."benchmark_test_id"
      )
      SELECT
        eligible."benchmark_test_id" AS "benchmarkId",
        eligible."document_text" AS "document",
        1 - (eligible."embedding" <=> ${vector}::vector) AS "vectorScore",
        fused.score::double precision AS "score",
        eligible."source_updated_at" AS "sourceUpdatedAt"
      FROM fused INNER JOIN eligible ON eligible."benchmark_test_id" = fused.id
      ORDER BY fused.score DESC, "benchmarkId"
      LIMIT ${params.limit}
    `);
  }

  async indexDiagnostics(embeddingSpecId: string, dimensions: number): Promise<{
    searchable: number;
    indexed: number;
    matchingSpec: number;
    matchingDimensions: number;
    current: number;
    eligible: number;
  }> {
    const [counts] = await this.prisma.$queryRaw<Array<{
      searchable: number;
      indexed: number;
      matchingSpec: number;
      matchingDimensions: number;
      current: number;
      eligible: number;
    }>>`
      SELECT COUNT(*)::int AS searchable,
        COUNT(documents."benchmark_test_id")::int AS indexed,
        COUNT(*) FILTER (WHERE documents."embedding_spec_id" = ${embeddingSpecId})::int AS "matchingSpec",
        COUNT(*) FILTER (WHERE documents."embedding_dimensions" = ${dimensions})::int AS "matchingDimensions",
        COUNT(*) FILTER (WHERE documents."source_updated_at" = tests."updated_at")::int AS "current",
        COUNT(*) FILTER (WHERE documents."embedding_spec_id" = ${embeddingSpecId}
          AND documents."embedding_dimensions" = ${dimensions}
          AND documents."source_updated_at" = tests."updated_at")::int AS eligible
      FROM "benchmark_tests" AS tests
      INNER JOIN "benchmarks" AS suites ON suites."id" = tests."benchmark_id"
      LEFT JOIN "benchmark_search_documents" AS documents
        ON documents."benchmark_test_id" = tests."id"
      WHERE tests."validation_status" IN ('published', 'validation')
        AND tests."deleted_at" IS NULL AND suites."deleted_at" IS NULL
    `;
    if (!counts) throw new Error('Index diagnostics returned no rows');
    return counts;
  }

  async searchNaive(query: string, limit: number): Promise<SearchDocumentRow[]> {
    const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
      .filter((term) => term.length >= 2).slice(0, 32);
    if (!terms.length) return [];
    const words = Prisma.join(terms.map((term) => Prisma.sql`(${term}::text)`));
    return this.prisma.$queryRaw<SearchDocumentRow[]>(Prisma.sql`
      WITH words(term) AS (VALUES ${words}), eligible AS (
        SELECT tests."id", tests."updated_at",
          concat_ws(' ', tests."name", tests."name_en", tests."description",
            tests."description_en", suites."name", suites."name_en",
            suites."description", suites."description_en") AS document
        FROM "benchmark_tests" tests
        INNER JOIN "benchmarks" suites ON suites."id" = tests."benchmark_id"
        WHERE tests."deleted_at" IS NULL AND suites."deleted_at" IS NULL
          AND tests."validation_status" IN ('published', 'validation')
      )
      SELECT eligible."id" AS "benchmarkId", eligible.document,
        0::double precision AS "vectorScore",
        COUNT(*)::double precision / ${terms.length} AS score,
        eligible."updated_at" AS "sourceUpdatedAt"
      FROM eligible INNER JOIN words ON strpos(lower(eligible.document), words.term) > 0
      GROUP BY eligible."id", eligible.document, eligible."updated_at"
      ORDER BY score DESC, eligible."id"
      LIMIT ${limit}
    `);
  }

  async findRepresentativeSubsets(testIds: readonly string[]): Promise<Array<{
    testId: string;
    id: string;
    description: string;
  }>> {
    if (!testIds.length) return [];
    return this.prisma.$queryRaw<Array<{ testId: string; id: string; description: string }>>(Prisma.sql`
      SELECT DISTINCT ON (subsets."test_id")
        subsets."test_id" AS "testId",
        subsets."id",
        concat_ws(' ', subsets."name", subsets."description") AS "description"
      FROM "dataset_subsets" AS subsets
      WHERE subsets."test_id" IN (${Prisma.join(testIds)})
      ORDER BY subsets."test_id", subsets."sort_order", subsets."id"
    `);
  }

  private vectorLiteral(values: readonly number[]): string {
    if (
      0 === values.length ||
      values.some((value) => !Number.isFinite(value))
    ) {
      throw new Error('Cannot serialize an empty or invalid embedding');
    }

    return `[${values.join(',')}]`;
  }
}
