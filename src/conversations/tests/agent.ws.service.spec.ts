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
