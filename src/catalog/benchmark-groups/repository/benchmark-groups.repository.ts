import { Injectable, Logger } from '@nestjs/common';
import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { Prisma } from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { CatalogRepository } from '../../repository/catalog.repository';
import {
  benchmarkTestFullInclude,
  BenchmarkTestWithRelations,
} from '../../types';
import { BenchmarkGroupsQueryDto } from '../dto/benchmarkGroupsQuery.dto';
import { benchmarkGroupSuiteInclude, BenchmarkGroupSuite } from '../types';
import {
  IBenchmarkGroupsRepository,
  RawBenchmarkGroupType,
} from './benchmark-groups.repository.interface';

@Injectable()
export class BenchmarkGroupsRepository implements IBenchmarkGroupsRepository {
  private readonly logger = new Logger(BenchmarkGroupsRepository.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogRepository: CatalogRepository
  ) {}

  async findGrouped(
    query: BenchmarkGroupsQueryDto
  ): Promise<InfiniteDataResponseType<RawBenchmarkGroupType>> {
    const testWhereWithSearch =
      this.catalogRepository.buildTestWhere(query);
    const testWhereNoSearch =
      this.catalogRepository.buildTestWhereWithoutSearch(query);

    const benchmarkWhere = this.buildBenchmarkWhere(query, testWhereWithSearch);

    const skip = (query.page - 1) * query.limit;

    const [suites, total] = await this.prisma.$transaction([
      this.prisma.benchmark.findMany({
        where: benchmarkWhere,
        include: benchmarkGroupSuiteInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: query.limit,
      }),
      this.prisma.benchmark.count({ where: benchmarkWhere }),
    ]);

    if (!suites.length) {
      return { data: [], total };
    }

    const suiteIds = suites.map((s) => s.id);

    const searchMatchedSuiteIds = await this.findSuitesMatchedBySearch(
      suiteIds,
      query.search
    );

    const [tests, matchedCounts] = await this.prisma.$transaction([
      this.prisma.benchmarkTest.findMany({
        where: this.buildTestsForGroupsWhere({
          suiteIds,
          searchMatchedSuiteIds,
          testWhereWithSearch,
          testWhereNoSearch,
          hasSearch: Boolean(query.search),
        }),
        include: benchmarkTestFullInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      }),
      this.prisma.benchmarkTest.groupBy({
        by: ['benchmarkId'],
        where: this.buildTestsForGroupsWhere({
          suiteIds,
          searchMatchedSuiteIds,
          testWhereWithSearch,
          testWhereNoSearch,
          hasSearch: Boolean(query.search),
        }),
        _count: { _all: true },
        orderBy: { benchmarkId: 'asc' },
      }),
    ]);

    const data = this.assembleGroups(suites, tests, matchedCounts);

    return { data, total };
  }

  private buildBenchmarkWhere(
    query: BenchmarkGroupsQueryDto,
    testWhere: Prisma.BenchmarkTestWhereInput
  ): Prisma.BenchmarkWhereInput {
    const where: Prisma.BenchmarkWhereInput = {
      deletedAt: null,
    };

    if (query.suiteIds?.length) {
      where.id = { in: query.suiteIds };
    }

    where.tests = { some: testWhere };

    return where;
  }

  private async findSuitesMatchedBySearch(
    suiteIds: string[],
    search?: string
  ): Promise<Set<string>> {
    if (!search) return new Set();

    const rows = await this.prisma.benchmark.findMany({
      where: {
        id: { in: suiteIds },
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { nameEn: { contains: search, mode: 'insensitive' } },
        ],
      },
      select: { id: true },
    });

    return new Set(rows.map((r) => r.id));
  }

  private buildTestsForGroupsWhere(params: {
    suiteIds: string[];
    searchMatchedSuiteIds: Set<string>;
    testWhereWithSearch: Prisma.BenchmarkTestWhereInput;
    testWhereNoSearch: Prisma.BenchmarkTestWhereInput;
    hasSearch: boolean;
  }): Prisma.BenchmarkTestWhereInput {
    const {
      suiteIds,
      searchMatchedSuiteIds,
      testWhereWithSearch,
      testWhereNoSearch,
      hasSearch,
    } = params;

    if (!hasSearch || 0 === searchMatchedSuiteIds.size) {
      return {
        ...testWhereWithSearch,
        benchmarkId: { in: suiteIds },
      };
    }

    const matchedIds = [...searchMatchedSuiteIds];
    const unmatchedIds = suiteIds.filter((id) => !searchMatchedSuiteIds.has(id));

    if (0 === unmatchedIds.length) {
      return {
        ...testWhereNoSearch,
        benchmarkId: { in: matchedIds },
      };
    }

    return {
      OR: [
        {
          ...testWhereNoSearch,
          benchmarkId: { in: matchedIds },
        },
        {
          ...testWhereWithSearch,
          benchmarkId: { in: unmatchedIds },
        },
      ],
    };
  }

  private assembleGroups(
    suites: BenchmarkGroupSuite[],
    tests: BenchmarkTestWithRelations[],
    matchedCounts: Array<{
      benchmarkId: string;
      _count?: unknown;
    }>
  ): RawBenchmarkGroupType[] {
    const testsByBenchmarkId = new Map<string, BenchmarkTestWithRelations[]>();
    for (const test of tests) {
      const bucket = testsByBenchmarkId.get(test.benchmarkId) ?? [];
      bucket.push(test);
      testsByBenchmarkId.set(test.benchmarkId, bucket);
    }

    const matchedCountByBenchmarkId = new Map<string, number>(
      matchedCounts.map((row) => {
        const count = (row._count as { _all?: number } | undefined)?._all ?? 0;
        return [row.benchmarkId, count];
      })
    );

    return suites.map((suite) => ({
      suite,
      matchedTestsCount: matchedCountByBenchmarkId.get(suite.id) ?? 0,
      tests: testsByBenchmarkId.get(suite.id) ?? [],
    }));
  }
}
