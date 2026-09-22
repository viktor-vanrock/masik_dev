import { randomUUID } from 'node:crypto';
import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { BenchmarkSearchService } from '@/catalog/search/benchmark-search.service';
import { RecommendationRequest } from '@/generated/prisma/client';
import { FactorySelectionService, SelectedRecommendation } from './factory-selection.service';
import { IRecommendationRequestsRepository } from './repository/recommendation-requests.repository.interface';
import {
  CreateRecommendationRequestParams,
  RecommendationResultItem,
  RecommendationResultNotification,
} from './types';


const MAX_TOP_K = 20;
const DEFAULT_TOP_K = 3;

@Injectable()
export class RecommendationRequestsService {
  private readonly logger = new Logger(RecommendationRequestsService.name);

  constructor(
    @Inject(IRecommendationRequestsRepository)
    private readonly repository: IRecommendationRequestsRepository,
    private readonly benchmarkSearchService: BenchmarkSearchService,
    private readonly selection: FactorySelectionService
  ) {}

  async createPending(
    params: CreateRecommendationRequestParams
  ): Promise<RecommendationRequest> {
    const query = params.query.trim();
    const topK = params.topK ?? DEFAULT_TOP_K;

    if (!query) {
      throw new BadRequestException(
        'Recommendation query must not be empty'
      );
    }

    if (!Number.isInteger(topK) || topK < 1 || topK > MAX_TOP_K) {
      throw new BadRequestException(
        `Recommendation topK must be between 1 and ${MAX_TOP_K}`
      );
    }

    return this.repository.createPending({
      id: randomUUID(),
      conversationId: params.conversationId,
      query,
      topK,
    });
  }

  async execute(
    request: RecommendationRequest
  ): Promise<RecommendationResultNotification> {
    try {
      let retrieval = await this.benchmarkSearchService.retrieve(
        request.query, request.id
      );
      let selected: SelectedRecommendation[];
      const localSelection = () => retrieval.candidates.slice(0, request.topK).map(
        ({ benchmarkId }) => ({ benchmarkId, explanation: 'Найдено по текстовому совпадению в каталоге.' })
      );
      if ('postgres-substring-v1' === retrieval.retrievalVersion) {
        this.logger.warn(
          `Recommendation selection without model: requestId="${request.id}", mode="text_search", ` +
          `reason="${retrieval.fallbackReason ?? 'text_search_retrieval'}", candidates=${retrieval.candidates.length}`
        );
        selected = localSelection();
      } else {
        try {
          selected = await this.selection.select(
            request.id, request.query, retrieval.candidates, request.topK
          );
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.warn(
            `Recommendation selection without model: requestId="${request.id}", mode="text_search", ` +
            `reason="factory_selection_failed", error=${JSON.stringify(message)}`
          );
          retrieval = await this.benchmarkSearchService.retrieveNaive(request.query);
          selected = localSelection();
        }
      }
      if (selected.length < request.topK) {
        const selectedIds = new Set(selected.map((item) => item.benchmarkId));
        selected = [
          ...selected,
          ...retrieval.candidates
            .filter((candidate) => !selectedIds.has(candidate.benchmarkId))
            .slice(0, request.topK - selected.length)
            .map(({ benchmarkId }) => ({
              benchmarkId,
              explanation: 'Найдено по поисковому совпадению в каталоге.',
            })),
        ];
      }
      const candidatesById = new Map(retrieval.candidates.map((item) => [item.benchmarkId, item]));
      const resultPayload: RecommendationResultItem[] = selected.map(
        (selection, index) => {
          const candidate = candidatesById.get(selection.benchmarkId);
          if (!candidate) throw new Error('Factory selected an unknown candidate');
          return ({
            benchmarkId: candidate.benchmarkId,
            rank: index + 1,
            score: candidate.score,
            sourceUpdatedAt: candidate.sourceUpdatedAt,
            explanation: selection.explanation,
          });
        }
      );

      const completed = await this.repository.complete({
        id: request.id,
        retrievalVersion: retrieval.retrievalVersion,
        retrievalDurationMs: retrieval.durationMs,
        candidatePayload: retrieval.candidates,
        resultPayload,
      });

      this.logger.log(
        'Recommendation request completed: ' +
        `requestId="${request.id}", candidates=${retrieval.candidates.length}, ` +
        `results=${completed.recommendations.length}`
      );

      return {
        status: 'completed',
        requestId: completed.request.id,
        conversationId: completed.request.conversationId,
        retrievalVersion: retrieval.retrievalVersion,
        recommendations: completed.recommendations,
        explanations: resultPayload.filter((item) => completed.recommendations.some(
          (recommendation) => recommendation.benchmarkId === item.benchmarkId
        )).map(({ benchmarkId, explanation }) => ({ benchmarkId, explanation })),
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Recommendation request failed: requestId="${request.id}", ` +
        `error="${message}"`
      );

      const failed = await this.repository.fail({
        id: request.id,
        errorCode: 'RECOMMENDATION_SEARCH_FAILED',
        errorMessage: message,
        retryable: true,
      });

      return {
        status: 'failed',
        requestId: failed.id,
        conversationId: failed.conversationId,
        errorCode: failed.errorCode ?? 'RECOMMENDATION_SEARCH_FAILED',
        message: failed.errorMessage ?? message,
        retryable: failed.retryable ?? true,
      };
    }
  }
}
