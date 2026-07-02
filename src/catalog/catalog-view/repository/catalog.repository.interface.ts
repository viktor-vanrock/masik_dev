import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { BenchmarkTestWithRelations } from '../../benchmark-test/types';
import { CatalogQueryDto } from '../dto/catalogQuery.dto';
import { BenchmarkGroupSuite } from '../types';

export type RawBenchmarkGroupType = {
  suite: BenchmarkGroupSuite;
  matchedTestsCount: number;
  tests: BenchmarkTestWithRelations[];
};

export abstract class ICatalogRepository {
  abstract findGrouped(
    query: CatalogQueryDto,
  ): Promise<InfiniteDataResponseType<RawBenchmarkGroupType>>;
}
