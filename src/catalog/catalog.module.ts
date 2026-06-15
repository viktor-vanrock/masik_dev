import { Module } from '@nestjs/common';
import { BenchmarkController } from './benchmark/benchmark.controller';
import { BenchmarkMapper } from './benchmark/benchmark.mapper';
import { BenchmarkService } from './benchmark/benchmark.service';
import { benchmarkRepositoryProvider } from './benchmark/repository/benchmark.repository.provider';
import { BenchmarkGroupsController } from './benchmark-groups/benchmark-groups.controller';
import { BenchmarkGroupsService } from './benchmark-groups/benchmark-groups.service';
import { benchmarkGroupsRepositoryProvider } from './benchmark-groups/repository/benchmark-groups.repository.provider';
import { CatalogController } from './catalog.controller';
import { CatalogMapper } from './catalog.mapper';
import { CatalogService } from './catalog.service';
import { CatalogRepository } from './repository/catalog.repository';
import { catalogRepositoryProvider } from './repository/catalog.repository.provider';


@Module({
  controllers: [BenchmarkController, BenchmarkGroupsController, CatalogController],
  providers: [
    CatalogService,
    CatalogMapper,
    CatalogRepository,
    catalogRepositoryProvider,
    BenchmarkService,
    BenchmarkMapper,
    benchmarkRepositoryProvider,
    BenchmarkGroupsService,
    benchmarkGroupsRepositoryProvider,
  ],
  exports: [CatalogService, BenchmarkService, BenchmarkGroupsService],
})
export class CatalogModule {}
