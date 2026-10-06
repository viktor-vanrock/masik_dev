import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmbeddingEnvType } from '@/configs/types';
import { BenchmarkValidationStatus } from '@/generated/prisma/enums';
import { BenchmarkSearchDocumentBuilder } from './benchmark-search-document.builder';
import { BenchmarkSearchRepository } from './benchmark-search.repository';
import { EmbeddingService } from './embedding.service';
import {
  BenchmarkRetrievalResult,
  BenchmarkSearchSource,
  SearchDocumentRow,
} from './types';

@Injectable()
export class BenchmarkSearchService {
  private readonly logger = new Logger(BenchmarkSearchService.name);
  private readonly config: EmbeddingEnvType;
  private syncRun: Promise<{ indexed: number; failed: number }> | undefined;
  private syncRequested = false;

  constructor(
    private readonly repository: BenchmarkSearchRepository,
    private readonly documentBuilder: BenchmarkSearchDocumentBuilder,
    private readonly embeddings: EmbeddingService,
    configService: ConfigService
  ) {
    this.config = configService.getOrThrow<EmbeddingEnvType>('embedding');
  }

  async retrieve(query: string, requestId?: string): Promise<BenchmarkRetrievalResult> {
    const normalizedQuery = query.trim();
    if (!normalizedQuery) throw new Error('Retrieval query must not be empty');

    const startedAt = Date.now();
    let fallbackReason: BenchmarkRetrievalResult['fallbackReason'] = 'embedding_failed';
    try {
      const embedding = await this.embeddings.embedQuery(normalizedQuery);
      fallbackReason = 'hybrid_search_failed';
      const rows = await this.repository.search({
        query: normalizedQuery, embedding: embedding.values,
        embeddingSpecId: this.embeddings.specId,
        limit: this.config.retrievalCandidateLimit,
      });
      if (rows.length) {
        return this.result(rows,
          `${this.embeddings.specId}:dim-${embedding.dimensions}:pgvector-fts-ru-en-rrf60-v1`, startedAt);
      }
      fallbackReason = 'hybrid_search_empty';
      try {
        const counts = await this.repository.indexDiagnostics(this.embeddings.specId, embedding.dimensions);
        this.logger.warn(
          `Hybrid retrieval returned no candidates: requestId=${JSON.stringify(requestId ?? null)}, ` +
          `embeddingProvider="${this.config.provider}", embeddingModel=${JSON.stringify(embedding.model)}, ` +
          `embeddingSucceeded=true, searchable=${counts.searchable}, indexed=${counts.indexed}, ` +
          `matchingSpec=${counts.matchingSpec}, matchingDimensions=${counts.matchingDimensions}, ` +
          `current=${counts.current}, eligible=${counts.eligible}`
        );
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Hybrid index diagnostics failed: requestId=${JSON.stringify(requestId ?? null)}, ` +
          `error=${JSON.stringify(message)}`
        );
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Hybrid retrieval failed: requestId=${JSON.stringify(requestId ?? null)}, ` +
        `reason="${fallbackReason}", error=${JSON.stringify(message)}`,
        inspect(error, { depth: null, maxArrayLength: null, maxStringLength: null, colors: false })
      );
    }
    this.logger.warn(
      `Using source-table text search: requestId=${JSON.stringify(requestId ?? null)}, reason="${fallbackReason}"`
    );
    return { ...await this.retrieveNaive(normalizedQuery, startedAt), fallbackReason };
  }

  async retrieveNaive(query: string, startedAt = Date.now()): Promise<BenchmarkRetrievalResult> {
    const rows = await this.repository.searchNaive(query, this.config.retrievalCandidateLimit);
    return this.result(rows, 'postgres-substring-v1', startedAt);
  }

  async searchForLegacyInterviewer(query: string, topK: number) {
    const rows = await this.repository.searchNaive(query, topK);
    const subsets = await this.repository.findRepresentativeSubsets(rows.map((row) => row.benchmarkId));
    const subsetByTest = new Map(subsets.map((subset) => [subset.testId, subset]));
    return {
      retrieval_version: 'postgres-substring-v1',
      candidates: rows.map((row) => {
        const subset = subsetByTest.get(row.benchmarkId);
        return {
          benchmark_id: row.benchmarkId,
          // A prefixed fallback clearly marks tests with no dataset subset.
          dataset_id: subset?.id ?? `benchmark-test:${row.benchmarkId}`,
          score: Number(row.score),
          benchmark_description: row.document.trim().slice(0, 4000) || row.benchmarkId,
          dataset_description: subset?.description.trim().slice(0, 2000) ?? '',
        };
      }),
    };
  }

  private result(rows: SearchDocumentRow[], retrievalVersion: string, startedAt: number): BenchmarkRetrievalResult {
    return {
      candidates: rows.map((row) => ({
        benchmarkId: row.benchmarkId, document: row.document, score: Number(row.score),
        sourceUpdatedAt: row.sourceUpdatedAt.toISOString(),
      })),
      retrievalVersion, durationMs: Date.now() - startedAt,
    };
  }

  async indexBenchmark(benchmarkTestId: string): Promise<'indexed' | 'removed'> {
    const source = await this.repository.findSource(benchmarkTestId);

    if (!this.isSearchable(source)) {
      await this.repository.deleteDocument(benchmarkTestId);
      return 'removed';
    }

    const document = this.buildDocument(source);
    const embedding = await this.embeddings.embedDocument(document);

    await this.repository.upsertDocument({
      benchmarkTestId: source.id,
      documentText: document,
      contentHash: this.hash(document),
      embedding: embedding.values,
      embeddingSpecId: this.embeddings.specId,
      sourceUpdatedAt: source.updatedAt,
    });

    this.logger.log(`Benchmark search document indexed: id="${source.id}"`);
    return 'indexed';
  }

  async reindexSuite(benchmarkId: string): Promise<number> {
    const ids = await this.repository.findSearchableIdsBySuite(benchmarkId);
    await this.repository.deleteDocumentsBySuite(benchmarkId);
    await this.indexIds(ids);
    return ids.length;
  }

  async reindexAll(): Promise<{ indexed: number; failed: number }> {
    const ids = await this.repository.findSearchableIds();
    await this.repository.invalidateAllDocuments();
    await this.repository.deleteDocumentsOutsideSpec(this.embeddings.specId);

    return this.reindexIds(ids);
  }

  syncIndex(): Promise<{ indexed: number; failed: number }> {
    this.syncRequested = true;
    if (!this.syncRun) {
      // A deployment import and the background worker can request catch-up
      // together. Share one run, then check again if new work arrived during it.
      this.syncRun = Promise.resolve().then(() => this.syncRequestedPasses());
    }
    return this.syncRun;
  }

  private async syncRequestedPasses(): Promise<{ indexed: number; failed: number }> {
    let indexed = 0;
    let failed = 0;
    try {
      do {
        this.syncRequested = false;
        const ids = await this.repository.findOutOfSyncIds(this.embeddings.specId, this.config.dimensions);
        const result = await this.reindexIds(ids, true);
        indexed += result.indexed;
        failed += result.failed;
        // On failure leave remaining documents stale for the worker's retry;
        // concurrent requests must not turn an outage into an immediate retry loop.
      } while (this.syncRequested && 0 === failed);
      return { indexed, failed };
    } finally {
      this.syncRun = undefined;
    }
  }

  private async reindexIds(ids: readonly string[], stopOnFailure = false): Promise<{ indexed: number; failed: number }> {

    let indexed = 0;
    let failed = 0;

    for (let offset = 0; offset < ids.length; offset += this.embeddings.batchSize) {
      const batch = ids.slice(offset, offset + this.embeddings.batchSize);
      try {
        await this.indexIds(batch);
        indexed += batch.length;
      } catch (error: unknown) {
        failed += batch.length;
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `Benchmark search reindex batch failed: offset=${offset}, ` +
          `count=${batch.length}, error="${message}"`,
          inspect(error, { depth: null, maxArrayLength: null, maxStringLength: null, colors: false })
        );
        if (stopOnFailure) {
          failed += ids.length - offset - batch.length;
          break;
        }
      }
    }

    return { indexed, failed };
  }

  async removeBenchmark(benchmarkTestId: string): Promise<void> {
    await this.repository.deleteDocument(benchmarkTestId);
  }

  private async indexIds(ids: readonly string[]): Promise<void> {
    if (0 === ids.length) return;

    const sources = (await this.repository.findSources(ids))
      .filter((source): source is BenchmarkSearchSource => this.isSearchable(source));
    const documents = sources.map((source) => this.buildDocument(source));
    const embeddings = await this.embeddings.embedDocuments(documents);

    if (embeddings.length !== sources.length) {
      throw new Error('Embedding batch result length does not match source length');
    }

    for (const [index, source] of sources.entries()) {
      const embedding = embeddings[index];
      const document = documents[index];
      if (!embedding || !document) throw new Error('Embedding batch is incomplete');

      await this.repository.upsertDocument({
        benchmarkTestId: source.id,
        documentText: document,
        contentHash: this.hash(document),
        embedding: embedding.values,
        embeddingSpecId: this.embeddings.specId,
        sourceUpdatedAt: source.updatedAt,
      });
    }
  }

  private isSearchable(
    source: BenchmarkSearchSource | null
  ): source is BenchmarkSearchSource {
    return Boolean(
      source &&
      !source.deletedAt &&
      !source.benchmark.deletedAt &&
      (BenchmarkValidationStatus.published === source.validationStatus ||
        BenchmarkValidationStatus.validation === source.validationStatus)
    );
  }

  private buildDocument(source: BenchmarkSearchSource): string {
    return this.documentBuilder.build(source).trim();
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }
}
