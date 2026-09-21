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
  const row = {
    benchmarkId: 'ru', document: 'Русский язык', score: 1, vectorScore: 0,
    sourceUpdatedAt: new Date('2026-09-21T00:00:00Z'),
  };
  const service = new BenchmarkSearchService(
    { search, searchNaive } as unknown as BenchmarkSearchRepository,
    {} as BenchmarkSearchDocumentBuilder,
    { embedQuery, specId: 'test' } as unknown as EmbeddingService,
    { getOrThrow: () => ({ retrievalCandidateLimit: 20 }) } as unknown as ConfigService
  );

  beforeEach(() => {
    jest.resetAllMocks();
    embedQuery.mockResolvedValue({ values: [1, 0], dimensions: 2 });
    search.mockResolvedValue([row]);
    searchNaive.mockResolvedValue([row]);
  });

  it.each([
    ['embedding', 'embedding_failed', 'unavailable'],
    ['vector', 'hybrid_search_failed', 'vector unavailable'],
    ['empty-index', 'hybrid_search_empty', null],
  ])('falls back on %s', async (failure, reason, errorMessage) => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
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
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`error="${errorMessage}"`));
    }
    warn.mockRestore();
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
