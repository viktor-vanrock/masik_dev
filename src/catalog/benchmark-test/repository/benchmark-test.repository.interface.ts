import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { BenchmarkTestQueryDto } from '../dto/benchmarkTestQuery.dto';
import { CreateBenchmarkTestDto } from '../dto/createBenchmarkTest.dto';
import { UpdateBenchmarkTestDto } from '../dto/updateBenchmarkTest.dto';
import {
  BenchmarkTestWithRelations,
  BenchmarkTestFilterOptionsType,
} from '../types';

export abstract class IBenchmarkTestRepository {
  abstract findAllBenchmark(
    query: BenchmarkTestQueryDto,
  ): Promise<InfiniteDataResponseType<BenchmarkTestWithRelations>>;

  abstract findBenchmarkById(
    id: string,
  ): Promise<Nullable<BenchmarkTestWithRelations>>;

  abstract createBenchmark(
    data: CreateBenchmarkTestDto,
  ): Promise<BenchmarkTestWithRelations>;

  abstract updateBenchmarkById(
    id: string,
    data: UpdateBenchmarkTestDto,
  ): Promise<BenchmarkTestWithRelations>;

  abstract softDeleteBenchmarkById(id: string): Promise<void>;

  abstract getFilterOptions(): Promise<BenchmarkTestFilterOptionsType>;
}
