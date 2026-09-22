import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BenchmarkSearchDocumentBuilder } from '../benchmark-search-document.builder';
import { BenchmarkSearchRepository } from '../benchmark-search.repository';
import { BenchmarkSearchService } from '../benchmark-search.service';
import { EmbeddingService } from '../embedding.service';
import { BenchmarkSearchSource, EmbeddingVector, SearchDocumentUpsert } from '../types';

const vector = (): EmbeddingVector => ({ values: [1, 0], dimensions: 2, model: 'test' });

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('BenchmarkSearchService incremental sync', () => {
  const pending = new Set<string>();
  const saved = new Map<string, SearchDocumentUpsert>();
  const findOutOfSyncIds = jest.fn();
  const findSources = jest.fn();
  const embedDocuments = jest.fn();
  const upsertDocument = jest.fn();
  const invalidateAllDocuments = jest.fn();
  const deleteDocumentsOutsideSpec = jest.fn();
  let service: BenchmarkSearchService;

  const save = async (document: SearchDocumentUpsert) => {
    saved.set(document.benchmarkTestId, document);
    pending.delete(document.benchmarkTestId);
  };

  beforeEach(() => {
    jest.resetAllMocks();
    pending.clear();
    saved.clear();
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    // The repository owns the missing/stale decision. A successful write removes
    // a candidate; failed writes remain candidates for the next sync request.
    findOutOfSyncIds.mockImplementation(async () => [...pending]);
    findSources.mockImplementation(async (ids: string[]) => ids.map((id) => ({
      id, name: id, validationStatus: 'validation', deletedAt: null,
      benchmark: { deletedAt: null }, updatedAt: new Date('2026-09-22T00:00:00Z'),
    } as BenchmarkSearchSource)));
    embedDocuments.mockImplementation(async (documents: string[]) => documents.map(vector));
    upsertDocument.mockImplementation(save);
    service = new BenchmarkSearchService(
      { findOutOfSyncIds, findSources, upsertDocument, invalidateAllDocuments,
        deleteDocumentsOutsideSpec } as unknown as BenchmarkSearchRepository,
      { build: (source: BenchmarkSearchSource) => source.name } as BenchmarkSearchDocumentBuilder,
      { embedDocuments, batchSize: 2, specId: 'test:dim-2' } as unknown as EmbeddingService,
      { getOrThrow: () => ({ dimensions: 2 }) } as unknown as ConfigService
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('indexes only selected missing/stale documents and does no embedding work on a repeat', async () => {
    const current: SearchDocumentUpsert = {
      benchmarkTestId: 'current', documentText: 'already current', contentHash: 'unchanged',
      embedding: [0, 1], embeddingSpecId: 'test:dim-2',
      sourceUpdatedAt: new Date('2026-09-21T00:00:00Z'),
    };
    saved.set('current', current);
    pending.add('missing');
    pending.add('stale');

    await expect(service.syncIndex()).resolves.toEqual({ indexed: 2, failed: 0 });
    await expect(service.syncIndex()).resolves.toEqual({ indexed: 0, failed: 0 });

    expect(findOutOfSyncIds).toHaveBeenCalledTimes(2);
    expect(findOutOfSyncIds).toHaveBeenCalledWith('test:dim-2', 2);
    expect(embedDocuments).toHaveBeenCalledTimes(1);
    expect(embedDocuments).toHaveBeenCalledWith(['missing', 'stale']);
    expect(upsertDocument).toHaveBeenCalledTimes(2);
    expect(saved.get('current')).toBe(current);
    expect(invalidateAllDocuments).not.toHaveBeenCalled();
    expect(deleteDocumentsOutsideSpec).not.toHaveBeenCalled();
  });

  it('shares simultaneous requests without parallel provider work', async () => {
    pending.add('new');
    const first = service.syncIndex();
    const second = service.syncIndex();

    expect(first).toBe(second);
    await expect(first).resolves.toEqual({ indexed: 1, failed: 0 });
    expect(findOutOfSyncIds).toHaveBeenCalledTimes(1);
    expect(embedDocuments).toHaveBeenCalledTimes(1);
    expect(upsertDocument).toHaveBeenCalledTimes(1);
  });

  it('checks again when an import requests sync during an active embedding batch', async () => {
    pending.add('before-import');
    const started = deferred();
    const release = deferred();
    embedDocuments.mockImplementationOnce(async (documents: string[]) => {
      started.resolve();
      await release.promise;
      return documents.map(vector);
    });
    const first = service.syncIndex();
    await started.promise;

    pending.add('imported-later');
    const afterImport = service.syncIndex();
    expect(afterImport).toBe(first);
    expect(embedDocuments).toHaveBeenCalledTimes(1);
    release.resolve();

    await expect(afterImport).resolves.toEqual({ indexed: 2, failed: 0 });
    expect(findOutOfSyncIds).toHaveBeenCalledTimes(2);
    expect(embedDocuments.mock.calls).toEqual([[['before-import']], [['imported-later']]]);
    expect([...saved.keys()]).toEqual(['before-import', 'imported-later']);
  });

  it('ends a failed shared run and retries missing documents only on the next request', async () => {
    pending.add('new');
    const started = deferred();
    const release = deferred();
    embedDocuments.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      throw new Error('provider unavailable');
    });
    const first = service.syncIndex();
    await started.promise;
    const concurrent = service.syncIndex();
    release.resolve();

    await expect(first).resolves.toEqual({ indexed: 0, failed: 1 });
    expect(concurrent).toBe(first);
    expect(findOutOfSyncIds).toHaveBeenCalledTimes(1);
    expect(embedDocuments).toHaveBeenCalledTimes(1);
    expect(upsertDocument).not.toHaveBeenCalled();

    await expect(service.syncIndex()).resolves.toEqual({ indexed: 1, failed: 0 });
    expect(findOutOfSyncIds).toHaveBeenCalledTimes(2);
    expect(embedDocuments).toHaveBeenCalledTimes(2);
    expect(saved.has('new')).toBe(true);
  });

  it('clears the shared run after a repository error so the next sync can recover', async () => {
    pending.add('new');
    findOutOfSyncIds.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(service.syncIndex()).rejects.toThrow('database unavailable');
    await expect(service.syncIndex()).resolves.toEqual({ indexed: 1, failed: 0 });

    expect(findOutOfSyncIds).toHaveBeenCalledTimes(2);
    expect(embedDocuments).toHaveBeenCalledTimes(1);
  });

  it('preserves completed writes when a batch fails and skips them on retry', async () => {
    pending.add('first');
    pending.add('failed');
    pending.add('later');
    upsertDocument.mockImplementationOnce(save)
      .mockRejectedValueOnce(new Error('write unavailable'));

    const initial = await service.syncIndex();
    expect(initial.failed).toBeGreaterThan(0);
    expect([...saved.keys()]).toEqual(['first']);
    const completed = saved.get('first');

    await expect(service.syncIndex()).resolves.toEqual({ indexed: 2, failed: 0 });
    expect(embedDocuments.mock.calls).toEqual([[['first', 'failed']], [['failed', 'later']]]);
    expect(upsertDocument.mock.calls.map(([document]: [SearchDocumentUpsert]) => document.benchmarkTestId))
      .toEqual(['first', 'failed', 'failed', 'later']);
    expect(saved.get('first')).toBe(completed);
    expect(pending.size).toBe(0);
  });
});
