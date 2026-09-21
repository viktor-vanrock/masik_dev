import { SortDirection } from '@/common/enums/sortDirection.enum';
import { PrismaService } from '@/prisma/prisma.service';
import { MetricsRepository } from './metrics.repository';

describe('MetricsRepository', () => {
  const findMany = jest.fn();
  const count = jest.fn();
  const transaction = jest.fn();

  const prisma = {
    metricResult: {
      findMany,
      count,
    },
    $transaction: transaction,
  } as unknown as PrismaService;

  const repository = new MetricsRepository(prisma);

  beforeEach(() => {
    jest.clearAllMocks();

    transaction.mockImplementation(async (operations: Promise<unknown>[]) =>
      Promise.all(operations)
    );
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
      where: {
        testId: 'benchmark-test',
      },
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
      where: {
        testId: 'benchmark-test',
      },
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
});
