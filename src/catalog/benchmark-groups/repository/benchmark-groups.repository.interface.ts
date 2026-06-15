import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { BenchmarkTestWithRelations } from '../../types';
import { BenchmarkGroupsQueryDto } from '../dto/benchmarkGroupsQuery.dto';
import { BenchmarkGroupSuite } from '../types';

export type RawBenchmarkGroupType = {
  suite: BenchmarkGroupSuite;
  matchedTestsCount: number;
  tests: BenchmarkTestWithRelations[];
};

export abstract class IBenchmarkGroupsRepository {
  abstract findGrouped(
    query: BenchmarkGroupsQueryDto,
  ): Promise<InfiniteDataResponseType<RawBenchmarkGroupType>>;
}
