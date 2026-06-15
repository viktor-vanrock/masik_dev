import { Injectable } from '@nestjs/common';
import { BenchmarkResponseType, BenchmarkWithCount } from './types';

@Injectable()
export class BenchmarkMapper {
  toDto(benchmark: BenchmarkWithCount): BenchmarkResponseType {
    return {
      id: benchmark.id,
      name: benchmark.name,
      nameEn: benchmark.nameEn,
      description: benchmark.description,
      descriptionEn: benchmark.descriptionEn,
      benchmarkTestsCount: benchmark._count.tests,
      createdAt: benchmark.createdAt.toISOString(),
      updatedAt: benchmark.updatedAt.toISOString(),
    };
  }

  toDtoList(benchmarks: BenchmarkWithCount[]): BenchmarkResponseType[] {
    return benchmarks.map((benchmark) => this.toDto(benchmark));
  }
}
