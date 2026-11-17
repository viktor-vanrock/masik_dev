import { ConflictException, NotFoundException } from '@nestjs/common';
import { SortDirection } from '@/common/enums/sortDirection.enum';
import { PrismaService } from '@/prisma/prisma.service';
import { MetricsTestReferenceService } from './metrics-test-reference.service';
import { MetricsRepository } from './metrics.repository';

describe('MetricsRepository', () => {
  const findMany = jest.fn();
  const count = jest.fn();
  const findTest = jest.fn();
  const findSuite = jest.fn();
  const createResult = jest.fn();
  const findResult = jest.fn();
  const deleteResults = jest.fn();
  const countResultsInTx = jest.fn();
  const advisoryLock = jest.fn();
  const transaction = jest.fn();
  const upsertModel = jest.fn();

  const tx = {
    catalogTestProjection: { findFirst: findTest },
    catalogBenchmarkProjection: { findFirst: findSuite },
    metricResult: {
      create: createResult,
      deleteMany: deleteResults,
      count: countResultsInTx,
    },
    $queryRaw: advisoryLock,
  };

  const prisma = {
    model: { upsert: upsertModel },
    catalogTestProjection: { findFirst: findTest },
    catalogBenchmarkProjection: { findFirst: findSuite },
    metricResult: {
      findUnique: findResult,
      findMany,
      count,
    },
    $transaction: transaction,
  } as unknown as PrismaService;

  const benchmarkCommands = {
    lockTestWrites: jest.fn(),
    assertNoPendingTestMutation: jest.fn(),
    testSpecificationLocked: jest.fn(),
    testSpecificationUnlocked: jest.fn(),
  };
  const testReferences = new MetricsTestReferenceService(prisma);
  const repository = new MetricsRepository(
    prisma,
    benchmarkCommands as any,
    testReferences
  );

  beforeEach(() => {
    jest.clearAllMocks();
    advisoryLock.mockResolvedValue([{ pg_advisory_xact_lock: null }]);
    countResultsInTx.mockResolvedValue(0);
    findSuite.mockResolvedValue({ benchmarkId: 'benchmark-suite' });
    benchmarkCommands.assertNoPendingTestMutation.mockReset().mockResolvedValue(undefined);

    transaction.mockImplementation(
      async (
        work:
          | Promise<unknown>[]
          | ((transactionClient: typeof tx) => Promise<unknown>)
      ) =>
        'function' === typeof work ? work(tx) : Promise.all(work)
    );
  });

  it('persists architecture and preserves it when an update omits architecture', async () => {
    let stored: Record<string, unknown> | undefined;
    upsertModel.mockImplementation(({ create, update }) => {
      const defined = Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined));
      stored = stored ? { ...stored, ...defined } : create;
      return stored;
    });
    await expect(repository.createModel({ id: 'diffusion', name: 'Diffusion', architecture: 'text-diffusion' }))
      .resolves.toMatchObject({ architecture: 'text-diffusion' });
    await expect(repository.createModel({ id: 'diffusion', name: 'Renamed' }))
      .resolves.toMatchObject({ name: 'Renamed', architecture: 'text-diffusion' });
    await expect(repository.createModel({ id: 'diffusion', name: 'Updated', architecture: 'omnimodal' }))
      .resolves.toMatchObject({ architecture: 'omnimodal' });
  });

  it('returns a paginated metric result response', async () => {
    const rows = [
      {
        id: 'result-id',
        testId: 'benchmark-test',
      },
    ];

    findMany.mockResolvedValue(rows);
    count.mockResolvedValue(11);

    await expect(
      repository.findMetricResultsByTestId('benchmark-test', {
        page: 2,
        limit: 10,
        sortColumn: 'value',
        sortDirection: SortDirection.Asc,
      })
    ).resolves.toEqual({
      data: rows,
      total: 11,
    });

    expect(findMany).toHaveBeenCalledWith({
      where: { testId: 'benchmark-test' },
      orderBy: {
        value: 'asc',
      },
      skip: 10,
      take: 10,
      include: {
        metric: {
          include: {
            priority: true,
            direction: true,
          },
        },
        model: true,
      },
    });

    expect(count).toHaveBeenCalledWith({
      where: { testId: 'benchmark-test' },
    });
  });

  it('applies search and falls back to obtainedAt descending', async () => {
    findMany.mockResolvedValue([]);
    count.mockResolvedValue(0);

    await repository.findMetricResultsByTestId('benchmark-test', {
      page: 1,
      limit: 20,
      search: 'accuracy',
      sortColumn: 'not-allowed',
      sortDirection: SortDirection.Desc,
    });

    const findManyCall = findMany.mock.calls[0][0];

    expect(findManyCall.skip).toBe(0);
    expect(findManyCall.take).toBe(20);
    expect(findManyCall.orderBy).toEqual({
      obtainedAt: 'desc',
    });
    expect(findManyCall.where.testId).toBe('benchmark-test');
    expect(findManyCall.where).not.toHaveProperty('subsetId');
    expect(findManyCall.where.OR).toEqual(
      expect.arrayContaining([
        {
          modelId: {
            contains: 'accuracy',
            mode: 'insensitive',
          },
        },
        {
          metric: {
            name: {
              contains: 'accuracy',
              mode: 'insensitive',
            },
          },
        },
      ])
    );
  });

  it('creates the first MetricResult and its Test lock command in one transaction', async () => {
    const test = {
      testId: 'benchmark-test',
      benchmarkId: 'benchmark-suite',
      aggregateVersion: 5,
      metricIds: ['33333333-3333-4333-8333-333333333333'],
    };
    const created = { id: '44444444-4444-4444-8444-444444444444' };
    findTest.mockResolvedValue(test);
    createResult.mockResolvedValue(created);

    await expect(
      repository.createMetricResult({
        testId: test.testId,
        metricId: test.metricIds[0],
        modelId: 'model-id',
        value: 0.91,
      })
    ).resolves.toBe(created);

    expect(transaction).toHaveBeenCalledWith(expect.any(Function));
    expect(benchmarkCommands.lockTestWrites).toHaveBeenCalledWith(tx, test.testId);
    expect(benchmarkCommands.assertNoPendingTestMutation).toHaveBeenCalledWith(tx, test.testId);
    expect(createResult).toHaveBeenCalledTimes(1);
    expect(benchmarkCommands.testSpecificationLocked).toHaveBeenCalledWith(
      tx,
      {
        id: test.testId,
        benchmarkId: test.benchmarkId,
        aggregateVersion: test.aggregateVersion,
        metricIds: test.metricIds,
      },
      created.id
    );
  });

  it('does not enqueue another Test lock after the first MetricResult', async () => {
    const test = {
      testId: 'benchmark-test',
      benchmarkId: 'benchmark-suite',
      aggregateVersion: 6,
      metricIds: ['33333333-3333-4333-8333-333333333333'],
    };
    findTest.mockResolvedValue(test);
    countResultsInTx.mockResolvedValue(1);
    createResult.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
    });

    await repository.createMetricResult({
      testId: test.testId,
      metricId: test.metricIds[0],
      modelId: 'model-id',
      value: 0.92,
    });

    expect(benchmarkCommands.testSpecificationLocked).not.toHaveBeenCalled();
  });

  it('fails the MetricResult transaction when the lock command cannot be persisted', async () => {
    const test = {
      testId: 'benchmark-test',
      benchmarkId: 'benchmark-suite',
      aggregateVersion: 5,
      metricIds: ['33333333-3333-4333-8333-333333333333'],
    };
    findTest.mockResolvedValue(test);
    createResult.mockResolvedValue({
      id: '66666666-6666-4666-8666-666666666666',
    });
    benchmarkCommands.testSpecificationLocked.mockRejectedValueOnce(
      new Error('outbox unavailable')
    );

    await expect(
      repository.createMetricResult({
        testId: test.testId,
        metricId: test.metricIds[0],
        modelId: 'model-id',
        value: 0.93,
      })
    ).rejects.toThrow('outbox unavailable');
  });

  describe('admin result cleanup', () => {
    const testId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const resultId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const operationId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const target = {
      testId, benchmarkId: 'benchmark-suite', aggregateVersion: 7, metricIds: [],
    };

    beforeEach(() => {
      findResult.mockReset().mockResolvedValue({ testId });
      deleteResults.mockReset().mockResolvedValue({ count: 1 });
      findTest.mockResolvedValue(target);
      benchmarkCommands.testSpecificationUnlocked.mockReset().mockResolvedValue(operationId);
    });

    it('deletes only the requested result and keeps the lock while any result remains', async () => {
      countResultsInTx.mockResolvedValue(2);

      await expect(repository.deleteMetricResult(resultId.toUpperCase())).resolves.toEqual({
        deletedCount: 1, remainingResults: 2, unlockOperation: null,
      });

      expect(findResult).toHaveBeenCalledWith({ where: { id: resultId }, select: { testId: true } });
      expect(benchmarkCommands.lockTestWrites).toHaveBeenCalledWith(tx, testId);
      expect(deleteResults).toHaveBeenCalledWith({ where: { testId, id: resultId } });
      // No public leaderboard filter: hidden and historical rows must protect the Test too.
      expect(countResultsInTx).toHaveBeenCalledWith({ where: { testId } });
      expect(benchmarkCommands.testSpecificationUnlocked).not.toHaveBeenCalled();
    });

    it('queues an owner unlock in the same transaction when the last result is deleted', async () => {
      await expect(repository.deleteMetricResult(resultId)).resolves.toEqual({
        deletedCount: 1,
        remainingResults: 0,
        unlockOperation: {
          operationId, aggregateId: testId, aggregateType: 'test', status: 'queued',
          statusUrl: `/api/benchmark-operations/${operationId}`,
        },
      });

      expect(transaction).toHaveBeenCalledTimes(1);
      expect(benchmarkCommands.testSpecificationUnlocked).toHaveBeenCalledWith(
        tx, { id: testId, benchmarkId: target.benchmarkId, aggregateVersion: 7, metricIds: [] },
        expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
      );
      expect(countResultsInTx.mock.invocationCallOrder[0]).toBeGreaterThan(deleteResults.mock.invocationCallOrder[0]);
      expect(benchmarkCommands.testSpecificationUnlocked.mock.invocationCallOrder[0])
        .toBeGreaterThan(countResultsInTx.mock.invocationCallOrder[0]);
    });

    it('rejects the cleanup transaction if its unlock cannot be persisted', async () => {
      benchmarkCommands.testSpecificationUnlocked.mockRejectedValueOnce(new Error('outbox unavailable'));

      await expect(repository.deleteMetricResult(resultId)).rejects.toThrow('outbox unavailable');

      expect(transaction).toHaveBeenCalledTimes(1);
      expect(deleteResults).toHaveBeenCalledWith({ where: { testId, id: resultId } });
      expect(benchmarkCommands.testSpecificationUnlocked.mock.calls[0][0]).toBe(tx);
    });

    it('rejects an unknown result without starting a cleanup transaction', async () => {
      findResult.mockResolvedValueOnce(null);

      await expect(repository.deleteMetricResult(resultId)).rejects.toBeInstanceOf(NotFoundException);

      expect(transaction).not.toHaveBeenCalled();
      expect(deleteResults).not.toHaveBeenCalled();
      expect(benchmarkCommands.testSpecificationUnlocked).not.toHaveBeenCalled();
    });

    it('handles a result removed while waiting for its Test lock without queuing another unlock', async () => {
      deleteResults.mockResolvedValueOnce({ count: 0 });

      await expect(repository.deleteMetricResult(resultId)).rejects.toBeInstanceOf(NotFoundException);

      expect(benchmarkCommands.lockTestWrites).toHaveBeenCalledWith(tx, testId);
      expect(countResultsInTx).not.toHaveBeenCalled();
      expect(benchmarkCommands.testSpecificationUnlocked).not.toHaveBeenCalled();
    });

    it.each(['single', 'bulk'] as const)('does not delete through %s cleanup before a pending Test operation completes', async kind => {
      benchmarkCommands.assertNoPendingTestMutation.mockRejectedValueOnce(new ConflictException('pending lock'));

      const cleanup = 'single' === kind
        ? repository.deleteMetricResult(resultId)
        : repository.deleteMetricResultsByTestId(testId);
      await expect(cleanup).rejects.toBeInstanceOf(ConflictException);

      expect(benchmarkCommands.assertNoPendingTestMutation).toHaveBeenCalledWith(tx, testId, { includePendingLock: true });
      expect(benchmarkCommands.assertNoPendingTestMutation.mock.invocationCallOrder[0])
        .toBeGreaterThan(benchmarkCommands.lockTestWrites.mock.invocationCallOrder[0]);
      expect(findTest).not.toHaveBeenCalled();
      expect(deleteResults).not.toHaveBeenCalled();
      expect(countResultsInTx).not.toHaveBeenCalled();
      expect(benchmarkCommands.testSpecificationUnlocked).not.toHaveBeenCalled();
    });

    it('checks the active Test before deleting any of its result history', async () => {
      findTest.mockResolvedValueOnce(null);

      await expect(repository.deleteMetricResultsByTestId(testId)).rejects.toBeInstanceOf(NotFoundException);

      expect(deleteResults).not.toHaveBeenCalled();
      expect(benchmarkCommands.testSpecificationUnlocked).not.toHaveBeenCalled();
    });

    it('repairs an empty Test lock on bulk cleanup and uses a fresh cleanup event on a retry', async () => {
      deleteResults.mockResolvedValue({ count: 0 });

      const first = await repository.deleteMetricResultsByTestId(testId.toUpperCase());
      const second = await repository.deleteMetricResultsByTestId(testId);

      expect(first).toMatchObject({ deletedCount: 0, remainingResults: 0, unlockOperation: { operationId } });
      expect(second).toMatchObject({ deletedCount: 0, remainingResults: 0, unlockOperation: { operationId } });
      expect(findResult).not.toHaveBeenCalled();
      expect(deleteResults).toHaveBeenNthCalledWith(1, { where: { testId } });
      expect(deleteResults).toHaveBeenNthCalledWith(2, { where: { testId } });
      const events = benchmarkCommands.testSpecificationUnlocked.mock.calls.map(call => call[2]);
      expect(events[0]).toMatch(/^[\da-f-]{36}$/);
      expect(events[1]).not.toBe(events[0]);
    });

    it('clears all results of only the specified Test before requesting its unlock', async () => {
      deleteResults.mockResolvedValueOnce({ count: 4 });

      await expect(repository.deleteMetricResultsByTestId(testId)).resolves.toMatchObject({
        deletedCount: 4, remainingResults: 0, unlockOperation: { operationId },
      });

      expect(deleteResults).toHaveBeenCalledWith({ where: { testId } });
      expect(countResultsInTx).toHaveBeenCalledWith({ where: { testId } });
      expect(benchmarkCommands.assertNoPendingTestMutation.mock.invocationCallOrder[0])
        .toBeLessThan(deleteResults.mock.invocationCallOrder[0]);
    });
  });

  it('counts Metric usage from projections', async () => {
    const findMetric = jest.fn().mockResolvedValue({ id: 'metric-id' });
    const countAssignments = jest.fn().mockResolvedValue([{ count: 3 }]);
    const countMetricResults = jest.fn().mockResolvedValue(4);
    const projectionPrisma = {
      metricDefinition: { findUnique: findMetric },
      $queryRaw: countAssignments,
      metricResult: { count: countMetricResults },
      $transaction: jest
        .fn()
        .mockImplementation((queries: Promise<unknown>[]) =>
          Promise.all(queries)
        ),
    } as unknown as PrismaService;
    const projectionRepository = new MetricsRepository(
      projectionPrisma,
      benchmarkCommands as any,
      new MetricsTestReferenceService(projectionPrisma)
    );

    await expect(
      projectionRepository.findMetricUsageById('metric-id')
    ).resolves.toEqual({ testAssignments: 3, results: 4 });
    expect(findMetric).toHaveBeenCalledWith({
      where: { id: 'metric-id' },
      select: { id: true },
    });
    expect(countAssignments).toHaveBeenCalledTimes(1);
    expect(countMetricResults).toHaveBeenCalledWith({
      where: { metricId: 'metric-id' },
    });
  });
});
