import { ConflictException } from '@nestjs/common';
import {
  BENCHMARK_MESSAGE_TYPES,
  parseBenchmarkIntegrationMessageV1,
} from '@/benchmark-service/contracts/benchmark-integration.v1';
import { Prisma } from '@/generated/prisma/client';
import { KAFKA_TOPICS } from '@/kafka/kafka.constants';
import { BenchmarkCommandOutboxService } from './benchmark-command-outbox.service';

const IDS = {
  suite: '11111111-1111-4111-8111-111111111111',
  test: '22222222-2222-4222-8222-222222222222',
  result: '44444444-4444-4444-8444-444444444444',
};

describe('BenchmarkCommandOutboxService', () => {
  const upsert = jest.fn(async (args: {
    create: { id: string; payload: unknown };
  }) => ({ id: args.create.id, payload: args.create.payload }));
  const update = jest.fn();
  const findOutcome = jest.fn();
  const queryRaw = jest.fn();
  const tx = {
    outboxMessage: { upsert, update },
    benchmarkCommandOutcome: { findUnique: findOutcome },
    $queryRaw: queryRaw,
  } as unknown as Prisma.TransactionClient;
  const service = new BenchmarkCommandOutboxService();

  beforeEach(() => {
    jest.clearAllMocks();
    findOutcome.mockResolvedValue(null);
    queryRaw.mockReset().mockResolvedValue([]);
  });

  it('atomically queues a versioned command for the Benchmark service', async () => {
    await expect(
      service.requestSuiteUpdate(tx, IDS.suite, 4, {
        name: 'Группа',
        nameEn: 'Suite',
        description: null,
        descriptionEn: null,
      })
    ).resolves.toEqual(expect.any(String));

    const call = upsert.mock.calls[0][0];
    expect(call.create).toMatchObject({
      topic: KAFKA_TOPICS.benchmarkCommands,
      messageKey: IDS.suite,
      eventType: BENCHMARK_MESSAGE_TYPES.suiteUpdateRequested,
      aggregateType: 'benchmark',
      aggregateId: IDS.suite,
    });
    expect(parseBenchmarkIntegrationMessageV1(call.create.payload)).toMatchObject({
      aggregateVersion: 4,
      data: { benchmarkId: IDS.suite, expectedAggregateVersion: 4 },
    });
  });

  it('returns the existing operation for an identical deduplicated command', async () => {
    upsert.mockImplementationOnce(async (args) => ({
      id: 'existing-operation',
      payload: args.create.payload,
    }));

    await expect(
      service.requestSuiteCreate(tx, IDS.suite, {
        name: 'Группа',
        nameEn: 'Suite',
        description: null,
        descriptionEn: null,
      })
    ).resolves.toBe('existing-operation');
  });

  it('rejects a different operation occupying the same aggregate version', async () => {
    upsert.mockImplementationOnce(async (args) => ({
      id: 'existing-operation',
      payload: {
        ...(args.create.payload as object),
        data: {
          benchmarkId: IDS.suite,
          expectedAggregateVersion: 4,
          specification: {
            name: 'Different',
            nameEn: 'Different',
            description: null,
            descriptionEn: null,
          },
        },
      },
    }));

    await expect(
      service.requestSuiteUpdate(tx, IDS.suite, 4, {
        name: 'Группа',
        nameEn: 'Suite',
        description: null,
        descriptionEn: null,
      })
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('deduplicates a specification lock by its MetricResult source event', async () => {
    await service.testSpecificationLocked(
      tx,
      { id: IDS.test, aggregateVersion: 7 },
      IDS.result
    );

    expect(upsert.mock.calls[0][0]).toMatchObject({
      where: {
        deduplicationKey:
          `command:${BENCHMARK_MESSAGE_TYPES.testSpecificationLockRequested}:` +
          `${IDS.test}:${IDS.result}`,
      },
      create: {
        topic: KAFKA_TOPICS.benchmarkCommands,
        messageKey: IDS.test,
      },
    });
  });

  it('queues a strict owner unlock contract and deduplicates its cleanup event', async () => {
    const operationId = await service.testSpecificationUnlocked(
      tx, { id: IDS.test, aggregateVersion: 8 }, IDS.result
    );

    const call = upsert.mock.calls[0][0];
    expect(call).toMatchObject({
      where: {
        deduplicationKey: `command:${BENCHMARK_MESSAGE_TYPES.testSpecificationUnlockRequested}:${IDS.test}:${IDS.result}`,
      },
      create: {
        id: operationId, topic: KAFKA_TOPICS.benchmarkCommands, messageKey: IDS.test,
        eventType: BENCHMARK_MESSAGE_TYPES.testSpecificationUnlockRequested,
      },
    });
    const command = parseBenchmarkIntegrationMessageV1(call.create.payload);
    expect(command).toMatchObject({
      eventId: operationId, producer: 'benchmark-catalog', aggregateType: 'test',
      aggregateId: IDS.test, aggregateVersion: 8,
      data: { testId: IDS.test, sourceEventId: IDS.result, reason: 'metric_results_deleted' },
    });
    expect(() => parseBenchmarkIntegrationMessageV1({
      ...command, data: { ...command.data, expectedAggregateVersion: 8 },
    })).toThrow();
    expect(() => parseBenchmarkIntegrationMessageV1({
      ...command, data: { ...command.data, reason: 'metric_result_created' },
    })).toThrow();

    upsert.mockImplementationOnce(async () => ({ id: operationId, payload: command }));
    await expect(service.testSpecificationUnlocked(
      tx, { id: IDS.test, aggregateVersion: 8 }, IDS.result
    )).resolves.toBe(operationId);
    expect(upsert.mock.calls[1][0]).toMatchObject({
      where: {
        deduplicationKey: `command:${BENCHMARK_MESSAGE_TYPES.testSpecificationUnlockRequested}:${IDS.test}:${IDS.result}`,
      },
    });
  });

  it.each([
    undefined,
    { lockChangesOnly: true, includePendingLock: false },
    { lockChangesOnly: false, includePendingLock: true },
  ])('checks the required pending outcomes for %j', async options => {
    await expect(service.assertNoPendingTestMutation(tx, IDS.test.toUpperCase(), options))
      .resolves.toBeUndefined();

    const [strings, ...values] = queryRaw.mock.calls[0];
    const sql = (strings as TemplateStringsArray).join(' ');
    expect(values).toEqual(expect.arrayContaining([
      KAFKA_TOPICS.benchmarkCommands, IDS.test,
      BENCHMARK_MESSAGE_TYPES.testSpecificationUnlockRequested,
    ]));
    if (options?.includePendingLock) expect(values).toContain(BENCHMARK_MESSAGE_TYPES.testSpecificationLockRequested);
    else expect(values).not.toContain(BENCHMARK_MESSAGE_TYPES.testSpecificationLockRequested);
    expect(sql).toContain('NOT EXISTS');
    expect(sql).toContain('outcome.command_event_id = command.id');
    for (const mutation of [
      BENCHMARK_MESSAGE_TYPES.testUpdateRequested,
      BENCHMARK_MESSAGE_TYPES.testDeleteRequested,
      BENCHMARK_MESSAGE_TYPES.testRestoreRequested,
    ]) {
      if (options?.lockChangesOnly) expect(values).not.toContain(mutation);
      else expect(values).toContain(mutation);
    }
  });

  it('returns a conflict while a matching command has no durable outcome', async () => {
    queryRaw.mockResolvedValueOnce([{ id: 'pending-unlock' }]);

    await expect(service.assertNoPendingTestMutation(tx, IDS.test))
      .rejects.toBeInstanceOf(ConflictException);

    expect(upsert).not.toHaveBeenCalled();
  });

  it('keeps rejected command history and queues a new attempt at the same version', async () => {
    upsert.mockImplementationOnce(async (args) => ({
      id: 'rejected-operation',
      payload: args.create.payload,
    }));
    findOutcome.mockResolvedValueOnce({ status: 'rejected' });

    const operationId = await service.requestSuiteDelete(tx, IDS.suite, 4);

    expect(operationId).not.toBe('rejected-operation');
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledWith({
      where: { id: 'rejected-operation' },
      data: {
        deduplicationKey:
          `command:${BENCHMARK_MESSAGE_TYPES.suiteDeleteRequested}:` +
          `${IDS.suite}:4:rejected:rejected-operation`,
      },
    });
  });
});
