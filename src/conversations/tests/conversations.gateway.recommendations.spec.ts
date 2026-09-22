import { Socket } from 'socket.io';
import { WsEvent } from '@/common/enums/wsEvents.enum';
import { RecommendationStatus } from '@/generated/prisma/enums';
import { RecommendationsService } from '@/recommendations/recommendations.service';
import { ConversationsGateway } from '../conversations.gateway';
import { ConversationsService } from '../conversations.service';

describe('Recommendation choices', () => {
  const startBenchmarkCreation = jest.fn();
  const findByIdForUser = jest.fn();
  const updateStatus = jest.fn();
  const findByConversationId = jest.fn();
  const emit = jest.fn();
  const recommendation = {
    id: 'recommendation-1', conversationId: 'conversation-1', benchmarkId: 'benchmark-1',
  };
  const gateway = new ConversationsGateway(
    { startBenchmarkCreation } as unknown as ConversationsService,
    { findByIdForUser, updateStatus, findByConversationId } as unknown as RecommendationsService,
    {} as never
  );
  const client = { id: 'client-1', emit } as unknown as Socket;

  beforeEach(() => {
    jest.resetAllMocks();
    findByIdForUser.mockResolvedValue(recommendation);
    updateStatus.mockResolvedValue({ ...recommendation, status: RecommendationStatus.rejected });
  });

  it('keeps the other matches available after rejecting one', async () => {
    findByConversationId.mockResolvedValue([
      { ...recommendation, status: RecommendationStatus.rejected },
      { id: 'recommendation-2', status: RecommendationStatus.pending },
    ]);

    await gateway.onRejectRecommendation(client, { id: 'user-1' } as never,
      { recommendationId: recommendation.id });

    expect(emit).toHaveBeenCalledWith(WsEvent.RecommendationUpdated,
      expect.objectContaining({ status: RecommendationStatus.rejected }));
    expect(startBenchmarkCreation).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalledWith(WsEvent.BenchmarkCreationStarted, expect.anything());
  });

  it('starts creation only after the last match is rejected', async () => {
    findByConversationId.mockResolvedValue([
      { ...recommendation, status: RecommendationStatus.rejected },
    ]);
    startBenchmarkCreation.mockResolvedValue(undefined);

    await gateway.onRejectRecommendation(client, { id: 'user-1' } as never,
      { recommendationId: recommendation.id });

    expect(startBenchmarkCreation).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: recommendation.conversationId,
      rejectedBenchmarkId: recommendation.benchmarkId,
    }));
    expect(emit).toHaveBeenCalledWith(WsEvent.BenchmarkCreationStarted,
      { conversationId: recommendation.conversationId });
  });
});
