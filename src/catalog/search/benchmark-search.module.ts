import { Module } from '@nestjs/common';
import { BenchmarkSearchDocumentBuilder } from './benchmark-search-document.builder';
import { BenchmarkSearchRepository } from './benchmark-search.repository';
import { BenchmarkSearchService } from './benchmark-search.service';
import { EmbeddingService } from './embedding.service';

@Module({
  providers: [
    BenchmarkSearchDocumentBuilder,
    BenchmarkSearchRepository,
    BenchmarkSearchService,
    EmbeddingService,
  ],
  exports: [BenchmarkSearchService],
})
export class BenchmarkSearchModule {}
