import { Logger } from '@nestjs/common';
import { BenchmarkSearchService } from '../benchmark-search.service';
import { SearchIndexSyncService } from '../search-index-sync.service';

describe('SearchIndexSyncService', () => {
  const syncIndex = jest.fn();
  let service: SearchIndexSyncService;
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetAllMocks();
    service = new SearchIndexSyncService({ syncIndex } as unknown as BenchmarkSearchService);
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    await service.beforeApplicationShutdown();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('syncs at startup and checks for missing documents again later', async () => {
    syncIndex.mockResolvedValue({ indexed: 40, failed: 0 });

    service.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    expect(syncIndex).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      'Benchmark search index sync completed: indexed=40, failed=0'
    );

    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(syncIndex).toHaveBeenCalledTimes(2);
  });

  it('retries incomplete indexing without stopping the application', async () => {
    syncIndex.mockResolvedValueOnce({ indexed: 0, failed: 40 })
      .mockResolvedValue({ indexed: 40, failed: 0 });

    service.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(60_000);

    expect(syncIndex).toHaveBeenCalledTimes(2);
  });

  it('retries after a database error', async () => {
    syncIndex.mockRejectedValueOnce(new Error('database unavailable'))
      .mockResolvedValue({ indexed: 40, failed: 0 });

    service.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('database unavailable')
    );
    await jest.advanceTimersByTimeAsync(60_000);

    expect(syncIndex).toHaveBeenCalledTimes(2);
  });
});
