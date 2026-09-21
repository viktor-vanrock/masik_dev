import { EventEmitter } from 'events';
import {
  AgentWsService,
  type SessionState,
} from '../agent/agent.ws.service';
import type { ConfigService } from '@nestjs/config';
import type WebSocket from 'ws';

type TestableAgentWsService = {
  sessions: Map<string, SessionState>;
  onSocketOpen(conversationId: string): void;
  startHeartbeat(conversationId: string): void;
  onSocketMessage(conversationId: string, raw: Buffer): void;
};

describe('AgentWsService reconnect context', () => {
  const conversationId = '11111111-1111-4111-8111-111111111111';
  const init = {
    type: 'init' as const,
    intent: 'create_new' as const,
    history: [],
  };

  it('sends saved init before messages queued during reconnect', () => {
    const service = new AgentWsService({} as ConfigService);
    const testable = service as unknown as TestableAgentWsService;
    const socket = { send: jest.fn() };
    jest.spyOn(testable, 'startHeartbeat').mockImplementation(() => undefined);

    testable.sessions.set(
      conversationId,
      session(socket, {
        openedOnce: true,
        lastInit: init,
        pending: [
          {
            type: 'message',
            content: { kind: 'text', label: 'Продолжение интервью' },
          },
        ],
      })
    );

    testable.onSocketOpen(conversationId);

    expect(socket.send.mock.calls.map(([payload]) => JSON.parse(payload))).toEqual([
      init,
      {
        type: 'message',
        content: { kind: 'text', label: 'Продолжение интервью' },
      },
    ]);
  });

  it('does not duplicate init on the first socket opening', () => {
    const service = new AgentWsService({} as ConfigService);
    const testable = service as unknown as TestableAgentWsService;
    const socket = { send: jest.fn() };
    jest.spyOn(testable, 'startHeartbeat').mockImplementation(() => undefined);

    testable.sessions.set(
      conversationId,
      session(socket, {
        openedOnce: false,
        lastInit: init,
        pending: [init],
      })
    );

    testable.onSocketOpen(conversationId);

    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(socket.send.mock.calls[0]?.[0] as string)).toEqual(init);
  });

  it('reconnects with the messages sent and received since init', () => {
    const service = new AgentWsService({} as ConfigService);
    const testable = service as unknown as TestableAgentWsService;
    const socket = { send: jest.fn(), readyState: 1 };
    jest.spyOn(testable, 'startHeartbeat').mockImplementation(() => undefined);
    testable.sessions.set(conversationId, session(socket, { openedOnce: true }));
    service.send(conversationId, init);
    service.send(conversationId, { type: 'message', content: { kind: 'text', label: 'F1' } });
    testable.onSocketMessage(conversationId, Buffer.from(JSON.stringify({
      type: 'question', isFinal: false, content: { kind: 'question', label: 'Какой язык?' },
    })));
    socket.send.mockClear();
    testable.onSocketOpen(conversationId);
    expect(JSON.parse(socket.send.mock.calls[0]?.[0] as string).history).toEqual([
      { role: 'user', content: { kind: 'text', label: 'F1' } },
      { role: 'agent', content: { kind: 'question', label: 'Какой язык?' } },
    ]);
    expect(init.history).toEqual([]);
  });

  it('replaces the disconnected browser callback and retains generation handoff history', () => {
    const service = new AgentWsService({} as ConfigService);
    const testable = service as unknown as TestableAgentWsService;
    testable.sessions.set(conversationId, session({ send: jest.fn() }, { lastInit: init }));
    const previous = jest.fn();
    const current = jest.fn();
    service.onMessage(conversationId, previous);
    service.onMessage(conversationId, current);
    const payload = { type: 'result', isFinal: false, content: {
      kind: 'result', label: 'Бриф готов. Запускаю генерацию.', status: 'generating',
      generationJobId: 'a1111111-1111-4111-8111-111111111111',
    } };
    testable.onSocketMessage(conversationId, Buffer.from(JSON.stringify(payload)));
    expect(previous).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledTimes(1);
    expect(current).toHaveBeenCalledWith(payload);
    expect(testable.sessions.get(conversationId)?.lastInit?.history).toEqual([
      { role: 'agent', content: payload.content },
    ]);
  });

  it('replays collected requirements when the Factory websocket reconnects', () => {
    const service = new AgentWsService({} as ConfigService);
    const testable = service as unknown as TestableAgentWsService;
    const socket = { send: jest.fn() };
    jest.spyOn(testable, 'startHeartbeat').mockImplementation(() => undefined);
    testable.sessions.set(conversationId, session(socket, { openedOnce: true, lastInit: init }));
    const payload = { type: 'question', isFinal: false, content: {
      kind: 'question', label: 'Какой формат ответа?', questionKey: 'output_format',
      interviewState: { goal: 'Сравнить модели', domain: 'Математика', num_tasks: '2' },
    } };
    testable.onSocketMessage(conversationId, Buffer.from(JSON.stringify(payload)));
    testable.onSocketOpen(conversationId);
    expect(JSON.parse(socket.send.mock.calls[0][0]).history).toEqual([
      { role: 'agent', content: payload.content },
    ]);
  });

  it.each([[], 'state', { goal: null }, { num_tasks: 2 }])('rejects malformed interviewState %j', (interviewState) => {
    const service = new AgentWsService({} as ConfigService);
    const testable = service as unknown as TestableAgentWsService;
    testable.sessions.set(conversationId, session({ send: jest.fn() }, { lastInit: init }));
    const received = jest.fn();
    service.onMessage(conversationId, received);
    testable.onSocketMessage(conversationId, Buffer.from(JSON.stringify({ type: 'question', isFinal: false,
      content: { kind: 'question', label: 'Формат?', interviewState } })));
    expect(received).not.toHaveBeenCalled();
    expect(testable.sessions.get(conversationId)?.lastInit?.history).toEqual([]);
  });
});

function session(
  socket: { send: jest.Mock },
  overrides: Partial<SessionState>
): SessionState {
  return {
    ws: socket as unknown as WebSocket,
    emitter: new EventEmitter(),
    pending: [],
    lastInit: null,
    openedOnce: false,
    reconnectAttempt: 0,
    reconnectTimer: null,
    heartbeatInterval: null,
    heartbeatTimeout: null,
    closedByUser: false,
    ...overrides,
  };
}
