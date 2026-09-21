import { Module } from '@nestjs/common';
import { BenchmarkController } from './benchmark/benchmark.controller';
import { BenchmarkMapper } from './benchmark/benchmark.mapper';
import { BenchmarkService } from './benchmark/benchmark.service';
import { benchmarkRepositoryProvider } from './benchmark/repository/benchmark.repository.provider';
import { BenchmarkTestController } from './benchmark-test/benchmark-test.controller';
import { BenchmarkTestMapper } from './benchmark-test/benchmark-test.mapper';
import { BenchmarkTestService } from './benchmark-test/benchmark-test.service';
import { DictionaryValidator } from './benchmark-test/dictionary-validator';
import { BenchmarkTestRepository } from './benchmark-test/repository/benchmark-test.repository';
import { benchmarkTestRepositoryProvider } from './benchmark-test/repository/benchmark-test.repository.provider';
import { CatalogController } from './catalog-view/catalog.controller';
import { CatalogService } from './catalog-view/catalog.service';
import { catalogRepositoryProvider } from './catalog-view/repository/catalog.repository.provider';
import { BenchmarkSearchModule } from './search/benchmark-search.module';
import { SettingsModule } from './settings/settings.module';


@Module({
  imports: [SettingsModule, BenchmarkSearchModule],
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
    DictionaryValidator,
    BenchmarkService,
    BenchmarkMapper,
    benchmarkRepositoryProvider,
    CatalogService,
    catalogRepositoryProvider,
  ],
  exports: [
    BenchmarkTestService,
    BenchmarkService,
    CatalogService,
    SettingsModule,
    BenchmarkSearchModule,
  ],
})
export class CatalogModule {}
