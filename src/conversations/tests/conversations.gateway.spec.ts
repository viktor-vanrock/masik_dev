import { NotFoundException } from '@nestjs/common';
import { Role } from '@/common/enums/role.enum';
import { WsEvent } from '@/common/enums/wsEvents.enum';
import { ConversationsGateway } from '../conversations.gateway';
import type { ConversationsService } from '../conversations.service';
import type { WsJwtAuthGuard } from '@/auth/jwt/ws-jwt-auth.guard';
import type { RequestUser } from '@/common/types/request.type';
import type { Socket } from 'socket.io';

type TestableGateway = {
  bindSocket(client: Socket, conversationId: string): void;
  subscribers: Map<string, Map<string, Socket>>;
  pushAgentMessage(client: Socket, payload: unknown): void;
  emitToSubscribers(client: Socket, conversationId: string, event: WsEvent, payload: unknown): Promise<void>;
  deliveries: Map<string, Promise<void>>;
};

describe('ConversationsGateway socket ownership', () => {
  const closeSession = jest.fn();
  const currentOwnerId = jest.fn().mockResolvedValue('owner');
  const service = { closeSession, currentOwnerId } as unknown as ConversationsService;
  let gateway: ConversationsGateway;

  beforeEach(() => {
    jest.clearAllMocks();
    currentOwnerId.mockResolvedValue('owner');
    gateway = new ConversationsGateway(
      service,
      {} as WsJwtAuthGuard
    );
  });

  it('keeps Interviewer work alive when one socket switches chats or disconnects', () => {
    const client = socket('socket-1');
    const testable = gateway as unknown as TestableGateway;
    testable.bindSocket(client, 'conversation-1');

    testable.bindSocket(client, 'conversation-2');
    gateway.handleDisconnect(client);

    expect(closeSession).not.toHaveBeenCalled();
  });

  it('does not let a stale replaced socket close the current session', () => {
    const stale = socket('socket-1');
    const current = socket('socket-2');
    const testable = gateway as unknown as TestableGateway;
    testable.bindSocket(stale, 'conversation-1');
    testable.bindSocket(current, 'conversation-1');

    gateway.handleDisconnect(stale);
    expect(closeSession).not.toHaveBeenCalled();

    gateway.handleDisconnect(current);
    expect(closeSession).not.toHaveBeenCalled();
  });

  it('bounds subscriptions to the current chat and retains delivery to another active tab', async () => {
    const first = socket('first');
    const second = socket('second');
    const firstEmit = jest.fn();
    const secondEmit = jest.fn();
    Object.assign(first, { emit: firstEmit });
    Object.assign(second, { emit: secondEmit });
    const testable = gateway as unknown as TestableGateway;
    testable.bindSocket(first, 'chat-a');
    testable.bindSocket(second, 'chat-a');
    testable.bindSocket(first, 'chat-b');
    expect([...testable.subscribers.get('chat-a')!.keys()]).toEqual(['second']);
    gateway.handleDisconnect(first);
    Object.assign(first, { connected: false });
    expect(testable.subscribers.has('chat-b')).toBe(false);
    const payload = { type: 'message', conversationId: 'chat-a', content: { kind: 'text', label: 'Ответ' } };
    testable.pushAgentMessage(first, payload);
    await new Promise(setImmediate);
    expect(secondEmit).toHaveBeenCalledWith(WsEvent.AgentMessage, payload);
    expect(firstEmit).not.toHaveBeenCalled();
    gateway.handleDisconnect(second);
    expect(testable.subscribers.size).toBe(0);
    expect(closeSession).not.toHaveBeenCalled();
  });

  it('sends ephemeral progress on its dedicated event instead of creating a chat bubble', async () => {
    const emit = jest.fn();
    const client = Object.assign(socket('first'), { emit });
    const testable = gateway as unknown as TestableGateway;
    testable.bindSocket(client, 'chat-a');
    testable.pushAgentMessage(client, { type: 'progress', isFinal: false, conversationId: 'chat-a',
      requestId: 'request', attempt: 2, content: { message: 'Ищу подходящие тесты' } });
    await new Promise(setImmediate);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(WsEvent.AgentProgress, {
      conversationId: 'chat-a', requestId: 'request', attempt: 2, message: 'Ищу подходящие тесты',
    });
  });

  it('preserves the intermediate turn marker when mapping recommendation cards', async () => {
    const emit = jest.fn();
    const client = Object.assign(socket('first'), { emit });
    const testable = gateway as unknown as TestableGateway;
    testable.bindSocket(client, 'chat-a');
    testable.pushAgentMessage(client, { type: 'recommendations', isFinal: false, id: 'card', conversationId: 'chat-a',
      turnComplete: false, requestId: 'user-turn', attempt: 1,
      content: { kind: 'recommendations', label: 'Подходящие тесты', benchmarks: [] }, recommendations: [] });
    await new Promise(setImmediate);
    expect(emit).toHaveBeenCalledWith(WsEvent.RecommendationResult, expect.objectContaining({
      requestId: 'card', turnComplete: false, conversationId: 'chat-a',
    }));
  });

  it('preserves frame order during owner lookups and removes settled delivery queues', async () => {
    let release!: (value: string) => void;
    currentOwnerId.mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve; }));
    const emit = jest.fn();
    const client = Object.assign(socket('first'), { emit });
    const testable = gateway as unknown as TestableGateway;
    const first = testable.emitToSubscribers(client, 'chat-a', WsEvent.AgentMessage, { sequence: 1 });
    const second = testable.emitToSubscribers(client, 'chat-a', WsEvent.ResponseState, { sequence: 2 });
    await new Promise(setImmediate);
    expect(currentOwnerId).toHaveBeenCalledTimes(1);
    expect(emit).not.toHaveBeenCalled();
    release('owner');
    await Promise.all([first, second]);
    expect(emit.mock.calls.map(call => call[1])).toEqual([{ sequence: 1 }, { sequence: 2 }]);
    expect(testable.deliveries.size).toBe(0);
  });

  it('drops delivery when the owner lookup fails and permits the next frame', async () => {
    currentOwnerId.mockRejectedValueOnce(new Error('database unavailable'));
    const emit = jest.fn();
    const client = Object.assign(socket('first'), { emit });
    const testable = gateway as unknown as TestableGateway;
    await testable.emitToSubscribers(client, 'chat-a', WsEvent.AgentMessage, { sequence: 1 });
    await testable.emitToSubscribers(client, 'chat-a', WsEvent.AgentMessage, { sequence: 2 });
    expect(emit.mock.calls.map(call => call[1])).toEqual([{ sequence: 2 }]);
    expect(testable.deliveries.size).toBe(0);
  });
});

describe('ConversationsGateway recommendation choices', () => {
  const chooseRecommendation = jest.fn();
  const sendUserMessage = jest.fn();
  const user = { id: 'staff-user-id', username: 'staff', role: Role.Admin } as RequestUser;
  const service = {
    chooseRecommendation, sendUserMessage, currentOwnerId: jest.fn().mockResolvedValue(user.id),
  } as unknown as ConversationsService;
  const gateway = new ConversationsGateway(service, {} as WsJwtAuthGuard);
  const emit = jest.fn();
  const client = { id: 'socket-1', emit, data: { user } } as unknown as Socket;

  beforeEach(() => {
    jest.clearAllMocks();
    (gateway as unknown as TestableGateway).subscribers.clear();
  });

  it.each(['onSelectRecommendation', 'onModifyRecommendation'] as const)(
    '%s returns an error acknowledgement without binding another user’s conversation',
    async (handler) => {
      chooseRecommendation.mockRejectedValueOnce(new NotFoundException('Recommendation was not found'));
      const result = await gateway[handler](client, user, { recommendationId: 'other-user-recommendation' });
      expect(result).toEqual({ ok: false, message: 'Recommendation was not found' });
      expect(emit).toHaveBeenCalledWith(WsEvent.Error, { message: 'Recommendation was not found' });
      expect((gateway as unknown as TestableGateway).subscribers.size).toBe(0);
    }
  );

  it.each([
    ['onSelectRecommendation', 'confirm', 'completed'],
    ['onModifyRecommendation', 'modify', 'active'],
    ['onRejectRecommendation', 'modify', 'active'],
  ] as const)('%s broadcasts the persisted choice and does not send a user message', async (handler, action, conversationStatus) => {
    const recommendation = { id: 'rec', recommendationId: 'rec', conversationId: 'chat', status: 'selected', conversationStatus };
    chooseRecommendation.mockResolvedValueOnce(recommendation);
    const result = await gateway[handler](client, user, { recommendationId: 'rec' });
    expect(chooseRecommendation).toHaveBeenCalledWith(expect.objectContaining({ recommendationId: 'rec', userId: user.id, action }));
    expect(emit).toHaveBeenCalledWith(WsEvent.RecommendationUpdated, recommendation);
    expect(result).toEqual({ ok: true, ...recommendation });
    expect(sendUserMessage).not.toHaveBeenCalled();
  });
});

it('delivers Factory explanations unchanged with canonical test IDs', async () => {
  const result = { status: 'completed', requestId: 'request-id', conversationId: 'conversation-id',
    recommendations: [{ id: 'recommendation-id', testId: 'test-id' }],
    explanations: [{ testId: 'test-id', explanation: 'Fits the request' }],
  };
  const service = {
    requestRecommendations: jest.fn().mockResolvedValue({ id: 'request-id', conversationId: 'conversation-id' }),
    executeRecommendationRequest: jest.fn().mockResolvedValue(result),
    currentOwnerId: jest.fn().mockResolvedValue('owner'),
  } as unknown as ConversationsService;
  const gateway = new ConversationsGateway(service, {} as WsJwtAuthGuard);
  const emit = jest.fn();
  const client = { id: 'socket-id', emit, data: { user: { id: 'owner' } } } as unknown as Socket;
  await gateway.onRequestRecommendations(client, { id: 'owner' } as RequestUser, {
    conversationId: 'conversation-id', query: 'Medical benchmark',
  });
  expect(emit).toHaveBeenCalledWith(WsEvent.RecommendationResult, result);
});

function socket(id: string): Socket {
  return { id, data: { user: { id: 'owner' } } } as Socket;
}
