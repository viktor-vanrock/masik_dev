import { Injectable } from '@nestjs/common';
import {
  ConversationStatus,
  RecommendationRequest,
  RecommendationRequestStatus,
  RecommendationStatus,
} from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import {
  CompleteRecommendationRequestInput,
  CompletedRecommendationRequest,
  CreatePendingRecommendationRequestInput,
  FailRecommendationRequestInput,
  IRecommendationRequestsRepository,
} from './recommendation-requests.repository.interface';

@Injectable()
export class RecommendationRequestsRepository
implements IRecommendationRequestsRepository
{
  constructor(private readonly prisma: PrismaService) {}

  createPending(
    data: CreatePendingRecommendationRequestInput
  ): Promise<RecommendationRequest> {
    return this.prisma.recommendationRequest.create({
      data: {
        ...data,
        attemptCount: 1,
        maxAttempts: 1,
      },
    });
  }

  complete(
    data: CompleteRecommendationRequestInput
  ): Promise<CompletedRecommendationRequest> {
    return this.prisma.$transaction(async (transaction) => {
      const pending = await transaction.recommendationRequest.findUnique({
        where: { id: data.id },
      });

      if (!pending) {
        throw new Error(`Recommendation request not found: "${data.id}"`);
      }
      if (RecommendationRequestStatus.pending !== pending.status) {
        throw new Error(
          `Recommendation request "${data.id}" is already ${pending.status}`
        );
      }

      const candidatesById = new Map(
        data.candidatePayload.map((candidate) => [
          candidate.benchmarkId,
          candidate,
        ])
      );
      const requestedIds = data.resultPayload.map(
        (item) => item.benchmarkId
      );
      const activeRows = 0 === requestedIds.length
        ? []
        : await transaction.benchmarkTest.findMany({
          where: {
            id: { in: requestedIds },
            deletedAt: null,
            validationStatus: { in: ['published', 'validation'] },
            benchmark: { deletedAt: null },
          },
          select: { id: true, updatedAt: true },
        });
      const activeIds = new Set(
        activeRows
          .filter(
            (row) =>
              row.updatedAt.toISOString() ===
              candidatesById.get(row.id)?.sourceUpdatedAt
          )
          .map((row) => row.id)
      );
      const activeResults = data.resultPayload.filter((item) =>
        activeIds.has(item.benchmarkId)
      );
      const completedAt = new Date();

      const request = await transaction.recommendationRequest.update({
        where: { id: data.id },
        data: {
          status: RecommendationRequestStatus.completed,
          retrievalVersion: data.retrievalVersion,
          retrievalDurationMs: data.retrievalDurationMs,
          candidatePayload: data.candidatePayload,
          rerankerVersion: null, // Legacy column retained for historical requests.
          resultPayload: activeResults,
          errorCode: null,
          errorMessage: null,
          retryable: null,
          nextRetryAt: null,
          completedAt,
        },
      });

      for (const item of activeResults) {
        await transaction.recommendation.upsert({
          where: {
            conversationId_benchmarkId: {
              conversationId: pending.conversationId,
              benchmarkId: item.benchmarkId,
            },
          },
          create: {
            conversationId: pending.conversationId,
            benchmarkId: item.benchmarkId,
          },
          update: { status: RecommendationStatus.pending },
        });
      }

      await transaction.conversation.update({
        where: { id: pending.conversationId },
        data: {
          status: activeResults.length > 0
            ? ConversationStatus.awaiting_choice
            : ConversationStatus.active,
        },
      });

      const recommendations = 0 === activeResults.length
        ? []
        : await transaction.recommendation.findMany({
          where: {
            conversationId: pending.conversationId,
            benchmarkId: {
              in: activeResults.map((item) => item.benchmarkId),
            },
          },
        });

      const rankById = new Map(activeResults.map((item) => [item.benchmarkId, item.rank]));
      recommendations.sort((left, right) =>
        (rankById.get(left.benchmarkId) ?? 0) - (rankById.get(right.benchmarkId) ?? 0)
      );

      return { request, recommendations };
    });
  }

  fail(
    data: FailRecommendationRequestInput
  ): Promise<RecommendationRequest> {
    return this.prisma.recommendationRequest.update({
      where: { id: data.id },
      data: {
        status: RecommendationRequestStatus.failed,
        errorCode: data.errorCode,
        errorMessage: data.errorMessage,
        retryable: data.retryable,
        nextRetryAt: null,
        completedAt: new Date(),
      },
    });
  }
}
