import { Module } from '@nestjs/common';
import { CatalogModule } from '@/catalog/catalog.module';
import { FactorySelectionService } from './factory-selection.service';


import { RecommendationRequestsService } from './recommendation-requests.service';
import { RecommendationsService } from './recommendations.service';
import { recommendationRequestsRepositoryProvider } from './repository/recommendation-requests.repository.provider';
import { recommendationsRepositoryProvider } from './repository/recommendations.repository.provider';

@Module({
  imports: [CatalogModule],
  providers: [
    FactorySelectionService,
    RecommendationsService,
    RecommendationRequestsService,
    recommendationsRepositoryProvider,
    recommendationRequestsRepositoryProvider,
  ],
  exports: [
    RecommendationsService,
    RecommendationRequestsService,
  ],
})
export class RecommendationsModule {}
