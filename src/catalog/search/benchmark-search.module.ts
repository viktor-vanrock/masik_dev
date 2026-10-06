import { Module } from '@nestjs/common';
import { InterviewerServiceTokenGuard } from '@/generation/interviewer-service-token.guard';
import { BenchmarkSearchDocumentBuilder } from './benchmark-search-document.builder';
import { BenchmarkSearchRepository } from './benchmark-search.repository';
import { BenchmarkSearchService } from './benchmark-search.service';
import { EmbeddingService } from './embedding.service';
import { InterviewerBenchmarkSearchController } from './interviewer-benchmark-search.controller';

@Module({
  controllers: [InterviewerBenchmarkSearchController],
  providers: [
    BenchmarkSearchDocumentBuilder,
    BenchmarkSearchRepository,
    BenchmarkSearchService,
    EmbeddingService,
    InterviewerServiceTokenGuard,
  ],
  exports: [BenchmarkSearchService],
})
export class BenchmarkSearchModule {}
