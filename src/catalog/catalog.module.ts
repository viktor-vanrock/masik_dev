import { Module } from '@nestjs/common';
import { BenchmarkController } from './benchmark/benchmark.controller';
import { BenchmarkMapper } from './benchmark/benchmark.mapper';
import { BenchmarkService } from './benchmark/benchmark.service';
import { benchmarkRepositoryProvider } from './benchmark/repository/benchmark.repository.provider';
import { BenchmarkTestController } from './benchmark-test/benchmark-test.controller';
import { BenchmarkTestMapper } from './benchmark-test/benchmark-test.mapper';
import { BenchmarkTestService } from './benchmark-test/benchmark-test.service';
import { BenchmarkTestRepository } from './benchmark-test/repository/benchmark-test.repository';
import { benchmarkTestRepositoryProvider } from './benchmark-test/repository/benchmark-test.repository.provider';
import { CatalogController } from './catalog-view/catalog.controller';
import { CatalogService } from './catalog-view/catalog.service';
import { catalogRepositoryProvider } from './catalog-view/repository/catalog.repository.provider';


@Module({
  controllers: [
    BenchmarkController,
    CatalogController,
    BenchmarkTestController,
  ],
  providers: [
    BenchmarkTestService,
    BenchmarkTestMapper,
    BenchmarkTestRepository,
    benchmarkTestRepositoryProvider,
    BenchmarkService,
    BenchmarkMapper,
    benchmarkRepositoryProvider,
    CatalogService,
    catalogRepositoryProvider,
  ],
  exports: [BenchmarkTestService, BenchmarkService, CatalogService],
})
export class CatalogModule {}
