import {
  Conversation,
  ConversationIntent,
  ConversationStatus,
  MessageKind,
  MessageRole,
} from '@/generated/prisma/client';
import { HypothesesService } from '@/hypotheses/hypotheses.service';
import { RecommendationRequestsService } from '@/recommendations/recommendation-requests.service';
import { ConversationsService } from '../conversations.service';
import { IConversationsRepository } from '../repository/conversations.repository.interface';

describe('ConversationsService recommendation/interviewer boundary', () => {
  const repository = {
    createConversation: jest.fn(),
    findById: jest.fn(),
    findByIdWithMessages: jest.fn(),
    updateIntent: jest.fn(),
    updateStatus: jest.fn(),
    createMessage: jest.fn(),
  };
  const agent = {
    connect: jest.fn(),
    onMessage: jest.fn(),
    send: jest.fn(),
    close: jest.fn(),
  };
  const recommendationRequests = {} as RecommendationRequestsService;
  const hypotheses = {} as HypothesesService;
  let service: ConversationsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ConversationsService(
      repository as unknown as IConversationsRepository,
      agent,
      recommendationRequests,
      hypotheses
    );
  });

  afterEach(async () => {
    await service.onModuleDestroy();
  });

  it('does not connect Interviewer when a fresh search conversation starts', async () => {
    const conversation = conversationRecord();
    repository.createConversation.mockResolvedValue(conversation);

    await expect(service.startChat({
      userId: conversation.userId,
      onAgent: jest.fn(),
    })).resolves.toBe(conversation.id);

    expect(agent.connect).not.toHaveBeenCalled();
    expect(agent.send).not.toHaveBeenCalled();
  });

  it('starts Interviewer only after explicit transition to create_new', async () => {
    const conversation = conversationRecord({
      intent: ConversationIntent.find_existing,
      status: ConversationStatus.awaiting_choice,
    });
    repository.findById.mockResolvedValue(conversation);
    repository.findByIdWithMessages.mockResolvedValue({
      ...conversation,
      messages: [{
        id: 'message-id',
        conversationId: conversation.id,
        role: MessageRole.user,
        kind: MessageKind.recommendation_rejected,
        content: 'medical-test',
        optionId: null,
        options: null,
        createdAt: new Date('2026-08-25T12:01:00.000Z'),
      }],
      recommendations: [],
      recommendationRequests: [{
        id: 'request-id',
        conversationId: conversation.id,
        query: 'Нужен медицинский бенчмарк',
        topK: 1,
        status: 'completed',
        attemptCount: 1,
        maxAttempts: 1,
        nextRetryAt: null,
        retrievalVersion: 'test',
        rerankerVersion: 'test',
        retrievalDurationMs: 1,
        resultPayload: [],
        errorCode: null,
        errorMessage: null,
        retryable: null,
        completedAt: new Date('2026-08-25T12:00:30.000Z'),
        createdAt: new Date('2026-08-25T12:00:00.000Z'),
        updatedAt: new Date('2026-08-25T12:00:30.000Z'),
      }],
      hypothesisGenerations: [],
    });

    await service.startBenchmarkCreation({
      userId: conversation.userId,
      conversationId: conversation.id,
      rejectedBenchmarkId: 'medical-test',
      onAgent: jest.fn(),
    });

    expect(repository.updateIntent).toHaveBeenCalledWith(
      conversation.id,
      ConversationIntent.create_new
    );
    expect(repository.updateStatus).toHaveBeenCalledWith(
      conversation.id,
      ConversationStatus.active
    );
    expect(agent.connect).toHaveBeenCalledWith(conversation.id);
    expect(agent.send).toHaveBeenCalledWith(
      conversation.id,
      expect.objectContaining({
        type: 'init',
        intent: ConversationIntent.create_new,
        history: [
          expect.objectContaining({
            content: expect.objectContaining({
              label: 'Нужен медицинский бенчмарк',
            }),
          }),
          expect.objectContaining({
            content: expect.objectContaining({
              benchmarkId: 'medical-test',
            }),
          }),
        ],
      })
    );
  });

  it('does not reconnect Interviewer for a conversation owned by another user', async () => {
    const conversation = conversationRecord({
      intent: ConversationIntent.create_new,
    });
    repository.findById.mockResolvedValue(conversation);

    await expect(
      service.regenerateHypotheses({
        userId: 'another-user',
        conversationId: conversation.id,
        onAgent: jest.fn(),
      })
    ).rejects.toThrow(`Conversation "${conversation.id}" was not found`);

    expect(agent.connect).not.toHaveBeenCalled();
    expect(agent.send).not.toHaveBeenCalled();
  });

  it('restores init after an agent question and keeps a failed interview active', async () => {
    const conversation = conversationRecord({ intent: ConversationIntent.create_new });
    repository.findById.mockResolvedValue(conversation);
    repository.findByIdWithMessages.mockResolvedValue({
      ...conversation,
      messages: [{ id: 'question', role: MessageRole.agent, kind: MessageKind.question,
        content: 'Какая метрика?', options: null, createdAt: new Date() }],
      recommendationRequests: [],
    });
    const onAgent = jest.fn();
    await service.startChat({ userId: conversation.userId, conversationId: conversation.id, onAgent });
    expect(agent.send).toHaveBeenCalledWith(conversation.id, expect.objectContaining({
      type: 'init', history: [expect.objectContaining({ role: 'agent' })],
    }));
    const callback = agent.onMessage.mock.calls[0]?.[1];
    const error = { type: 'error', isFinal: true, content: { message: 'Try again' } };
    callback(error);
    await Promise.resolve();
    expect(onAgent).toHaveBeenCalledWith(error);
    expect(repository.updateStatus).not.toHaveBeenCalled();
    expect(agent.close).not.toHaveBeenCalled();
  });
});

function conversationRecord(
  overrides: Partial<Conversation> = {}
): Conversation {
  const now = new Date('2026-08-25T12:00:00.000Z');
  return {
    id: 'ddce101a-f9c6-44a7-8e4b-f0e7c91616c1',
    userId: 'user-id',
    status: ConversationStatus.active,
    intent: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}
