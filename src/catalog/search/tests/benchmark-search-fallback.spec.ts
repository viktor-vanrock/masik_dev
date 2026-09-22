import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BenchmarkSearchDocumentBuilder } from '../benchmark-search-document.builder';
import { BenchmarkSearchRepository } from '../benchmark-search.repository';
import { BenchmarkSearchService } from '../benchmark-search.service';
import { EmbeddingService } from '../embedding.service';

describe('Search without model dependencies', () => {
  const embedQuery = jest.fn();
  const search = jest.fn();
  const searchNaive = jest.fn();
  const indexDiagnostics = jest.fn();
  const row = {
    benchmarkId: 'ru', document: 'Русский язык', score: 1, vectorScore: 0,
    sourceUpdatedAt: new Date('2026-09-21T00:00:00Z'),
  };
  const service = new BenchmarkSearchService(
    { search, searchNaive, indexDiagnostics } as unknown as BenchmarkSearchRepository,
    {} as BenchmarkSearchDocumentBuilder,
    { embedQuery, specId: 'test' } as unknown as EmbeddingService,
    { getOrThrow: () => ({ provider: 'gigachat', retrievalCandidateLimit: 20 }) } as unknown as ConfigService
  );

  beforeEach(() => {
    jest.resetAllMocks();
    embedQuery.mockResolvedValue({ values: [1, 0], dimensions: 2, model: 'Embeddings-GigaR' });
    search.mockResolvedValue([row]);
    searchNaive.mockResolvedValue([row]);
    indexDiagnostics.mockResolvedValue({
      searchable: 1, indexed: 0, matchingSpec: 0,
      matchingDimensions: 0, current: 0, eligible: 0,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ['embedding', 'embedding_failed', 'unavailable'],
    ['vector', 'hybrid_search_failed', 'vector unavailable'],
    ['empty-index', 'hybrid_search_empty', null],
  ])('falls back on %s', async (failure, reason, errorMessage) => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    if ('embedding' === failure) embedQuery.mockRejectedValue(new Error('unavailable'));
    if ('vector' === failure) search.mockRejectedValue(new Error('vector unavailable'));
    if ('empty-index' === failure) search.mockResolvedValue([]);
    const result = await service.retrieve(' русский язык ', 'request-id');
    expect(searchNaive).toHaveBeenCalledWith('русский язык', 20);
    expect(result.retrievalVersion).toBe('postgres-substring-v1');
    expect(result.candidates[0].benchmarkId).toBe('ru');
    expect(result.fallbackReason).toBe(reason);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`requestId="request-id", reason="${reason}"`));
    if (errorMessage) {
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(`requestId="request-id", reason="${reason}", error="${errorMessage}"`),
        expect.stringContaining(`Error: ${errorMessage}\n    at `)
      );
    } else {
      expect(error).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(
        'embeddingProvider="gigachat", embeddingModel="Embeddings-GigaR", ' +
        'embeddingSucceeded=true, searchable=1, indexed=0, matchingSpec=0, ' +
        'matchingDimensions=0, current=0, eligible=0'
      ));
    }
  });

  it('keeps text search available if index diagnostics fail', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    search.mockResolvedValue([]);
    indexDiagnostics.mockRejectedValue(new Error('statistics unavailable'));

    const result = await service.retrieve('русский', 'request-id');

    expect(result.fallbackReason).toBe('hybrid_search_empty');
    expect(result.candidates[0].benchmarkId).toBe('ru');
  });

  it('logs the original network error and its stack through the embedding wrapper', async () => {
    const cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const networkError = new TypeError('fetch failed', { cause });
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(networkError);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const embeddings = new EmbeddingService({
      getOrThrow: () => ({
        provider: 'gigachat', url: 'https://example.test/embeddings',
        authUrl: 'https://example.test/token', credentials: 'test', scope: 'test',
        maxRetries: 0, timeoutMs: 1_000,
      }),
    } as unknown as ConfigService);
    const retrieval = new BenchmarkSearchService(
      { search, searchNaive } as unknown as BenchmarkSearchRepository,
      {} as BenchmarkSearchDocumentBuilder,
      embeddings,
      { getOrThrow: () => ({ retrievalCandidateLimit: 20 }) } as unknown as ConfigService
    );

    const result = await retrieval.retrieve('русский', 'network-request');

    expect(result.fallbackReason).toBe('embedding_failed');
    expect(result.candidates[0].benchmarkId).toBe('ru');
    const details = error.mock.calls[0][1] as string;
    expect(details).toContain('ServiceUnavailableException: Embedding provider is unavailable: fetch failed');
    expect(details).toContain('TypeError: fetch failed');
    expect(details).toContain('Error: connect ECONNREFUSED');
    expect(details).toContain('code: \'ECONNREFUSED\'');
    expect(details).toContain(cause.stack!.split('\n')[1]);
  });

  it('uses hybrid results when available', async () => {
    expect((await service.retrieve('русский')).retrievalVersion).toContain('pgvector-fts');
    expect(searchNaive).not.toHaveBeenCalled();
  });

  it('does not hide database failure behind an empty result', async () => {
    embedQuery.mockRejectedValue(new Error('unavailable'));
    searchNaive.mockRejectedValue(new Error('database down'));
    await expect(service.retrieve('русский')).rejects.toThrow('database down');
  });

  it('stops startup sync after the first unavailable embedding batch', async () => {
    const source = { id: 'a', validationStatus: 'published', benchmark: {} };
    const findSources = jest.fn().mockResolvedValue([source]);
    const embedDocuments = jest.fn().mockRejectedValue(new Error('embedding offline'));
    const sync = new BenchmarkSearchService(
      { findOutOfSyncIds: jest.fn().mockResolvedValue(['a', 'b', 'c']), findSources } as unknown as BenchmarkSearchRepository,
      { build: () => 'Русский язык' } as unknown as BenchmarkSearchDocumentBuilder,
      { embedDocuments, batchSize: 1, specId: 'test' } as unknown as EmbeddingService,
      { getOrThrow: () => ({ dimensions: 2 }) } as unknown as ConfigService
    );
    await expect(sync.syncIndex()).resolves.toEqual({ indexed: 0, failed: 3 });
    expect(embedDocuments).toHaveBeenCalledTimes(1);
    expect(findSources).toHaveBeenCalledTimes(1);
  });
});
