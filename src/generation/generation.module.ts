import { Module } from '@nestjs/common';
import { BenchmarkJobsController } from './benchmark-jobs.controller';
import { BenchmarkJobsService } from './benchmark-jobs.service';
import { GenerationController } from './generation.controller';
import { InterviewerServiceTokenGuard } from './interviewer-service-token.guard';

@Module({
  controllers: [BenchmarkJobsController, GenerationController],
  providers: [BenchmarkJobsService, InterviewerServiceTokenGuard],
  exports: [BenchmarkJobsService],
})
export class GenerationModule {}
