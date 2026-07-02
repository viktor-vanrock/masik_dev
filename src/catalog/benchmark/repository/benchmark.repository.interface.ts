import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { Benchmark } from '@/generated/prisma/client';
import { BenchmarkQueryDto } from '../dto/benchmarkQuery.dto';
import { CreateBenchmarkDto } from '../dto/createBenchmark.dto';
import { UpdateBenchmarkDto } from '../dto/updateBenchmark.dto';
import { BenchmarkOptionType, BenchmarkWithCount } from '../types';

export abstract class IBenchmarkRepository {
  abstract findAll(
    query: BenchmarkQueryDto,
  ): Promise<InfiniteDataResponseType<BenchmarkWithCount>>;

  abstract findOptions(): Promise<BenchmarkOptionType[]>;

  abstract findById(id: string): Promise<Nullable<BenchmarkWithCount>>;

  abstract create(data: CreateBenchmarkDto): Promise<BenchmarkWithCount>;

  abstract updateById(
    id: string,
    data: UpdateBenchmarkDto,
  ): Promise<BenchmarkWithCount>;

  abstract softDeleteById(id: string): Promise<void>;

  abstract countActiveTests(id: string): Promise<number>;

  abstract findRawById(id: string): Promise<Nullable<Benchmark>>;

  abstract findDeletedByIdentity(
    name: string,
    nameEn: string,
  ): Promise<Nullable<{ id: string; name: string; nameEn: string }>>;

  abstract findByIdIncludingDeleted(id: string): Promise<Nullable<BenchmarkWithCount>>;

  abstract restoreById(id: string): Promise<BenchmarkWithCount>;
}
