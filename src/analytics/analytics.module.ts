import { Module } from '@nestjs/common';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { analyticsRepositoryProvider } from './repository/analytics.repository.provider';

@Module({
  controllers: [AnalyticsController],
  providers: [AnalyticsService, analyticsRepositoryProvider],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}
