import { BadRequestException, Logger } from '@nestjs/common';
import { BenchmarkSearchService } from '@/catalog/search/benchmark-search.service';
import {
  RecommendationRequest,
  RecommendationRequestStatus,
} from '@/generated/prisma/client';
import { FactorySelectionService } from '../factory-selection.service';
import { RecommendationRequestsService } from '../recommendation-requests.service';
import { IRecommendationRequestsRepository } from '../repository/recommendation-requests.repository.interface';

describe('RecommendationRequestsService', () => {
  const createPending = jest.fn();
  const complete = jest.fn();
  const fail = jest.fn();
  const retrieve = jest.fn();
  const retrieveNaive = jest.fn();
  const select = jest.fn();
  const repository = {
    createPending,
    complete,
    fail,
  } as unknown as IRecommendationRequestsRepository;
  const search = { retrieve, retrieveNaive } as unknown as BenchmarkSearchService;
  const service = new RecommendationRequestsService(repository, search, { select } as unknown as FactorySelectionService);
  const request = recommendationRequest();
  let warn: jest.SpyInstance;
  const candidates = [
    {
      benchmarkId: 'vector-first',
      document: 'Benchmark: code generation',
      score: 0.93,
      sourceUpdatedAt: '2026-08-25T12:00:00.000Z',
    },
    {
      benchmarkId: 'hybrid-second',
      document: 'Benchmark: medical questions',
      score: 0.72,
      sourceUpdatedAt: '2026-08-25T12:00:00.000Z',
    },
  ] as const;

  beforeEach(() => {
    jest.clearAllMocks();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    createPending.mockResolvedValue(request);
    retrieveNaive.mockResolvedValue({ candidates, retrievalVersion: 'postgres-substring-v1', durationMs: 1 });
    select.mockResolvedValue([{ benchmarkId: 'hybrid-second', explanation: 'Подходит для медицинских вопросов.' }]);
    retrieve.mockResolvedValue({
      candidates,
      retrievalVersion: 'gigachat:dim-1024:pgvector-fts-ru-en-rrf60-v1',
      durationMs: 12,
    });
    complete.mockResolvedValue({
      request: { ...request, status: RecommendationRequestStatus.completed },
      recommendations: [
        {
          id: 'recommendation-id',
          conversationId: request.conversationId,
          benchmarkId: 'hybrid-second',
          status: 'pending',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
  });

  afterEach(() => jest.restoreAllMocks());

  it('persists a normalized pending request before model calls', async () => {
    await service.createPending({
      conversationId: 'conversation-id',
      query: '  Нужен медицинский бенчмарк  ',
    });

    expect(createPending).toHaveBeenCalledWith({
      id: expect.any(String),
      conversationId: 'conversation-id',
      query: 'Нужен медицинский бенчмарк',
      topK: 3,
    });
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('uses Factory selection instead of the first search hit and persists the explanation', async () => {
    const notification = await service.execute(request);

    expect(retrieve).toHaveBeenCalledWith(request.query, request.id);
    expect(select).toHaveBeenCalledWith(request.id, request.query, candidates, request.topK);
    expect(complete).toHaveBeenCalledWith({
      id: request.id,
      retrievalVersion: 'gigachat:dim-1024:pgvector-fts-ru-en-rrf60-v1',
      retrievalDurationMs: 12,
      candidatePayload: candidates,
      resultPayload: [{
        benchmarkId: 'hybrid-second',
        rank: 1,
        score: 0.72,
        explanation: 'Подходит для медицинских вопросов.',
        sourceUpdatedAt: '2026-08-25T12:00:00.000Z',
      }],
    });
    expect(notification).toEqual(expect.objectContaining({
      status: 'completed',
      requestId: request.id,
    }));
  });

  it('completes an empty search without inventing recommendations', async () => {
    select.mockResolvedValue([]);
    complete.mockResolvedValue({ request, recommendations: [] });
    retrieve.mockResolvedValue({ candidates: [], retrievalVersion: 'hybrid-v1', durationMs: 1 });
    expect(await service.execute(request)).toEqual(expect.objectContaining({ recommendations: [] }));
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ resultPayload: [] }));
  });

  it('persists a failed request if retrieval/embedder fails', async () => {
    retrieve.mockRejectedValue(new Error('embedding timeout'));
    fail.mockResolvedValue({
      ...request,
      status: RecommendationRequestStatus.failed,
      errorCode: 'RECOMMENDATION_SEARCH_FAILED',
      errorMessage: 'embedding timeout',
      retryable: true,
    });

    const notification = await service.execute(request);

    expect(fail).toHaveBeenCalledWith({
      id: request.id,
      errorCode: 'RECOMMENDATION_SEARCH_FAILED',
      errorMessage: 'embedding timeout',
      retryable: true,
    });
    expect(notification).toEqual(expect.objectContaining({ status: 'failed' }));
  });

  it('uses naive search if Factory is unavailable', async () => {
    select.mockRejectedValue(new Error('Factory selection failed'));
    expect(await service.execute(request)).toEqual(expect.objectContaining({ status: 'completed' }));
    expect(retrieveNaive).toHaveBeenCalledWith(request.query);
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({
      retrievalVersion: 'postgres-substring-v1',
      resultPayload: [expect.objectContaining({ benchmarkId: 'vector-first', rank: 1 })],
    }));
    expect(fail).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(
      `requestId="${request.id}", mode="text_search", reason="factory_selection_failed", error="Factory selection failed"`
    ));
  });

  it('does not call Factory when retrieval already used naive search', async () => {
    retrieve.mockResolvedValue({ ...await retrieveNaive(), fallbackReason: 'hybrid_search_empty' });
    await service.execute(request);
    expect(select).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(
      `requestId="${request.id}", mode="text_search", reason="hybrid_search_empty"`
    ));
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({
      retrievalVersion: 'postgres-substring-v1',
    }));
  });

  it('returns several text-search matches when they are available', async () => {
    const multiRequest = { ...request, topK: 3 };
    retrieve.mockResolvedValue({ ...await retrieveNaive(), fallbackReason: 'hybrid_search_empty' });

    await service.execute(multiRequest);

    expect(complete).toHaveBeenCalledWith(expect.objectContaining({
      resultPayload: [
        expect.objectContaining({ benchmarkId: 'vector-first', rank: 1 }),
        expect.objectContaining({ benchmarkId: 'hybrid-second', rank: 2 }),
      ],
    }));
  });

  it('supplements a single model choice with other ranked search matches', async () => {
    const multiRequest = { ...request, topK: 3 };

    await service.execute(multiRequest);

    expect(select).toHaveBeenCalledWith(request.id, request.query, candidates, 3);
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({
      resultPayload: [
        expect.objectContaining({ benchmarkId: 'hybrid-second', rank: 1 }),
        expect.objectContaining({ benchmarkId: 'vector-first', rank: 2 }),
      ],
    }));
  });

  it('rejects invalid query and topK before persistence', async () => {
    await expect(service.createPending({
      conversationId: 'conversation-id',
      query: '   ',
    })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.createPending({
      conversationId: 'conversation-id',
      query: 'query',
      topK: 101,
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(createPending).not.toHaveBeenCalled();
  });
});

function recommendationRequest(): RecommendationRequest {
  const now = new Date('2026-08-25T12:00:00.000Z');
  return {
    id: 'f2cc095f-c816-4581-9661-fc470bd25b3d',
    conversationId: 'e01df09d-9e98-4386-9c8e-8d3bab29de60',
    query: 'Нужен медицинский бенчмарк',
    topK: 1,
    status: RecommendationRequestStatus.pending,
    attemptCount: 1,
    maxAttempts: 1,
    nextRetryAt: null,
    retrievalVersion: null,
    candidatePayload: null,
    rerankerVersion: null,
    retrievalDurationMs: null,
    resultPayload: null,
    errorCode: null,
    errorMessage: null,
    retryable: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}
