import { Prisma, Recommendation } from '@/generated/prisma/client';
import { RecommendationStatus } from '@/generated/prisma/enums';

export const recommendationFullInclude = {
  conversation: true,
} satisfies Prisma.RecommendationInclude;

export type RecommendationWithConversation =
  Prisma.RecommendationGetPayload<{
    include: typeof recommendationFullInclude;
  }>;

export type CreateRecommendationsParams = {
  conversationId: string;
  benchmarkIds: string[];
};

export type UpdateRecommendationStatusParams = {
  id: string;
  status:
    | typeof RecommendationStatus.selected
    | typeof RecommendationStatus.rejected;
};

export type CreateRecommendationRequestParams = {
  conversationId: string;
  query: string;
  topK?: number;
};

export type RecommendationCandidateSnapshot = Readonly<{
  benchmarkId: string;
  document: string;
  score: number;
  sourceUpdatedAt: string;
}>;

export type RecommendationResultItem = Readonly<{
  benchmarkId: string;
  rank: number;
  explanation?: string;
  score: number;
  sourceUpdatedAt: string;
}>;

export type RecommendationResultNotification =
  | Readonly<{
    status: 'completed';
    requestId: string;
    conversationId: string;
    retrievalVersion: string;
    recommendations: readonly Recommendation[];
    explanations?: readonly { benchmarkId: string; explanation?: string }[];
  }>
  | Readonly<{
    status: 'failed';
    requestId: string;
    conversationId: string;
    errorCode: string;
    message: string;
    retryable: boolean;
  }>;
