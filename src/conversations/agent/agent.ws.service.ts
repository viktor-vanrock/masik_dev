import { EventEmitter } from 'events';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import WebSocket, { type RawData } from 'ws';
import { AgentMessageType } from '@/common/enums/agentMessageType.enum';
import type {
  AgentInitPayload,
  AgentMessagePayload,
  AgentOutgoingPayload,
} from '../types';
import type {
  AgentMessageCallback,
  IAgentService,
} from './agent.service.interface';
import type { AgentEnvType } from '@/configs/types';

export type SessionState = {
  ws: Nullable<WebSocket>;
  emitter: EventEmitter;
  /** буфер сообщений, отправленных до открытия соединения */
  pending: AgentOutgoingPayload[];
  /** Последний init нужен для восстановления контекста на новом WS. */
  lastInit: AgentInitPayload | null;
  /** Отличает первое открытие сокета от сетевого reconnect. */
  openedOnce: boolean;
  /** счётчик неудачных попыток подключения */
  reconnectAttempt: number;
  /** таймер на следующую попытку reconnect */
  reconnectTimer: Nullable<NodeJS.Timeout>;
  /** интервал heartbeat ping */
  heartbeatInterval: Nullable<NodeJS.Timeout>;
  /** таймер ожидания pong */
  heartbeatTimeout: Nullable<NodeJS.Timeout>;
  /** флаг — пользователь сам закрыл сессию, reconnect не нужен */
  closedByUser: boolean;
};

@Injectable()
export class AgentWsService
implements IAgentService, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AgentWsService.name);
  private readonly sessions = new Map<string, SessionState>();
  private agentConfig!: AgentEnvType;

  constructor(private readonly configService: ConfigService) {}

  onModuleInit(): void {
    this.agentConfig = this.configService.getOrThrow<AgentEnvType>('agent');

    if ('ws' === this.agentConfig.mode && !this.agentConfig.wsUrl) {
      this.logger.warn(
        'THIRD_PARTY_WS_URL is not set — AgentWsService will fail on connect()'
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    for (const conversationId of Array.from(this.sessions.keys())) {
      this.close(conversationId);
    }
    // даём ws чуть-чуть времени корректно закрыться
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  // ----------------------------------------------------------------------
  //  IAgentService
  // ----------------------------------------------------------------------

  connect(conversationId: string): void {
    if (this.sessions.has(conversationId)) {
      this.logger.warn(
        `WS session already exists for conversationId="${conversationId}"`
      );
      return;
    }

    const session: SessionState = {
      ws: null,
      emitter: new EventEmitter(),
      pending: [],
      lastInit: null,
      openedOnce: false,
      reconnectAttempt: 0,
      reconnectTimer: null,
      heartbeatInterval: null,
      heartbeatTimeout: null,
      closedByUser: false,
    };

    this.sessions.set(conversationId, session);
    this.openSocket(conversationId);
  }

  onMessage(
    conversationId: string,
    callback: AgentMessageCallback
  ): void {
    const session = this.sessions.get(conversationId);
    if (!session) {
      this.logger.warn(
        `Cannot subscribe — no WS session for conversationId="${conversationId}"`
      );
      return;
    }
    // One consumer persists each response. Reconnecting the browser replaces
    // its callback instead of persisting the same response multiple times.
    session.emitter.removeAllListeners('message');
    session.emitter.on('message', callback);
  }

  send(conversationId: string, data: AgentOutgoingPayload): void {
    const session = this.sessions.get(conversationId);
    if (!session || session.closedByUser) {
      this.logger.warn(
        `Cannot send — no active WS session for conversationId="${conversationId}"`
      );
      return;
    }

    if ('init' === data.type) {
      session.lastInit = { ...data, history: [...data.history] };
    }

    if (session.ws && session.ws.readyState === WebSocket.OPEN) {
      this.rememberUserMessage(session, data);
      this.rawSend(session.ws, data, conversationId);
      return;
    }

    // CONNECTING / CLOSING / null — кладём в буфер, отправим на 'open'
    session.pending.push(data);
  }

  close(conversationId: string): void {
    const session = this.sessions.get(conversationId);
    if (!session) {
      this.logger.debug(
        `close() called for unknown or already closed session: conversationId="${conversationId}"`
      );
      return;
    }

    session.closedByUser = true;
    this.clearTimers(session);
    session.emitter.removeAllListeners();

    if (session.ws) {
      try {
        session.ws.removeAllListeners();
        if (
          session.ws.readyState === WebSocket.OPEN
          || session.ws.readyState === WebSocket.CONNECTING
        ) {
          session.ws.close(1000, 'client_closed');
        }
      } catch (error) {
        this.logger.warn(
          `Error while closing WS for conversationId="${conversationId}": ${this.errorMessage(error)}`
        );
      }
    }

    this.sessions.delete(conversationId);
    this.logger.log(`WS session closed: conversationId="${conversationId}"`);
  }

  // ----------------------------------------------------------------------
  //  internals
  // ----------------------------------------------------------------------

  private openSocket(conversationId: string): void {
    const session = this.sessions.get(conversationId);
    if (!session || session.closedByUser) return;

    const url = this.agentConfig.wsUrl;
    if (!url) {
      this.logger.error(
        `Cannot open WS for conversationId="${conversationId}" — THIRD_PARTY_WS_URL is empty`
      );
      return;
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(url, {
        headers: this.agentConfig.apiKey
          ? { Authorization: `Bearer ${this.agentConfig.apiKey}` }
          : undefined,
        handshakeTimeout: 10_000,
      });
    } catch (error) {
      this.logger.error(
        `WS constructor failed for conversationId="${conversationId}": ${this.errorMessage(error)}`
      );
      this.scheduleReconnect(conversationId);
      return;
    }

    session.ws = ws;

    ws.on('open', () => this.onSocketOpen(conversationId));
    ws.on('message', (raw) => this.onSocketMessage(conversationId, raw));
    ws.on('pong', () => this.onPong(conversationId));
    ws.on('error', (err) => {
      this.logger.warn(
        `WS error for conversationId="${conversationId}": ${this.errorMessage(err)}`
      );
    });
    ws.on('close', (code, reason) =>
      this.onSocketClose(conversationId, code, reason?.toString() ?? '')
    );
  }

  private onSocketOpen(conversationId: string): void {
    const session = this.sessions.get(conversationId);
    if (!session || !session.ws) return;

    this.logger.log(`WS open: conversationId="${conversationId}"`);
    session.reconnectAttempt = 0;

    const isReconnect = session.openedOnce;
    session.openedOnce = true;

    // Новое физическое соединение не знает состояния старого. Сначала
    // восстанавливаем init/history, затем отправляем накопленные user messages.
    const hasPendingInit = session.pending.some(
      (payload) => 'init' === payload.type
    );
    if (isReconnect && session.lastInit && !hasPendingInit) {
      this.rawSend(session.ws, session.lastInit, conversationId);
    }

    // flush буфер
    const drained = session.pending.splice(0, session.pending.length);
    for (const payload of drained) {
      this.rememberUserMessage(session, payload);
      this.rawSend(session.ws, payload, conversationId);
    }

    this.startHeartbeat(conversationId);
  }

  private onSocketMessage(conversationId: string, raw: RawData): void {
    const session = this.sessions.get(conversationId);
    if (!session) return;

    let parsed: unknown;
    try {
      const buffer = Array.isArray(raw)
        ? Buffer.concat(raw)
        : raw instanceof ArrayBuffer
          ? Buffer.from(raw)
          : raw;
      const text = buffer.toString('utf-8');
      parsed = JSON.parse(text);
    } catch (error) {
      this.logger.warn(
        `WS payload parse failed for conversationId="${conversationId}": ${this.errorMessage(error)}`
      );
      return;
    }

    if (!this.isAgentMessagePayload(parsed)) {
      this.logger.warn(
        `WS payload invalid shape for conversationId="${conversationId}"`
      );
      return;
    }

    if (session.lastInit && (parsed.type === AgentMessageType.Question || parsed.type === AgentMessageType.Result)) {
      session.lastInit = { ...session.lastInit,
        history: [...session.lastInit.history, { role: 'agent', content: parsed.content }] };
    }
    session.emitter.emit('message', parsed);
  }

  private onSocketClose(
    conversationId: string,
    code: number,
    reason: string
  ): void {
    const session = this.sessions.get(conversationId);
    if (!session) return;

    this.logger.log(
      `WS closed: conversationId="${conversationId}", code=${code}, reason="${reason}"`
    );

    this.clearTimers(session);
    session.ws = null;

    if (session.closedByUser) return;

    this.scheduleReconnect(conversationId);
  }

  private scheduleReconnect(conversationId: string): void {
    const session = this.sessions.get(conversationId);
    if (!session || session.closedByUser) return;

    if (session.reconnectAttempt >= this.agentConfig.reconnectMaxAttempts) {
      this.logger.error(
        `WS reconnect attempts exhausted for conversationId="${conversationId}"`
      );
      this.close(conversationId);
      return;
    }

    const attempt = session.reconnectAttempt + 1;
    session.reconnectAttempt = attempt;

    const delay = Math.min(
      this.agentConfig.reconnectInitialDelayMs * 2 ** (attempt - 1),
      this.agentConfig.reconnectMaxDelayMs
    );

    this.logger.log(
      `WS reconnect scheduled for conversationId="${conversationId}": attempt=${attempt}, delay=${delay}ms`
    );

    session.reconnectTimer = setTimeout(() => {
      session.reconnectTimer = null;
      this.openSocket(conversationId);
    }, delay);
  }

  private startHeartbeat(conversationId: string): void {
    const session = this.sessions.get(conversationId);
    if (!session || !session.ws) return;

    this.clearHeartbeat(session);

    session.heartbeatInterval = setInterval(() => {
      const s = this.sessions.get(conversationId);
      if (!s || !s.ws || s.ws.readyState !== WebSocket.OPEN) return;

      try {
        s.ws.ping();
      } catch (error) {
        this.logger.warn(
          `WS ping failed for conversationId="${conversationId}": ${this.errorMessage(error)}`
        );
        return;
      }

      s.heartbeatTimeout = setTimeout(() => {
        const s2 = this.sessions.get(conversationId);
        if (!s2 || !s2.ws) return;
        this.logger.warn(
          `WS heartbeat timeout for conversationId="${conversationId}", terminating`
        );
        try {
          s2.ws.terminate();
        } catch (error) {
          this.logger.warn(
            `WS terminate failed for conversationId="${conversationId}": ${this.errorMessage(error)}`
          );
        }
      }, this.agentConfig.heartbeatTimeoutMs);
    }, this.agentConfig.heartbeatIntervalMs);
  }

  private onPong(conversationId: string): void {
    const session = this.sessions.get(conversationId);
    if (!session) return;
    if (session.heartbeatTimeout) {
      clearTimeout(session.heartbeatTimeout);
      session.heartbeatTimeout = null;
    }
  }

  private clearHeartbeat(session: SessionState): void {
    if (session.heartbeatInterval) {
      clearInterval(session.heartbeatInterval);
      session.heartbeatInterval = null;
    }
    if (session.heartbeatTimeout) {
      clearTimeout(session.heartbeatTimeout);
      session.heartbeatTimeout = null;
    }
  }

  private clearTimers(session: SessionState): void {
    this.clearHeartbeat(session);
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
  }

  private rawSend(
    ws: WebSocket,
    payload: AgentOutgoingPayload,
    conversationId: string
  ): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch (error) {
      this.logger.warn(
        `WS send failed for conversationId="${conversationId}": ${this.errorMessage(error)}`
      );
    }
  }

  private isAgentMessagePayload(value: unknown): value is AgentMessagePayload {
    if (!value || typeof value !== 'object') return false;
    const obj = value as { type?: unknown; content?: unknown; isFinal?: unknown };
    if (typeof obj.isFinal !== 'boolean') return false;
    if (!obj.content || typeof obj.content !== 'object') return false;
    const content = obj.content as {
      kind?: unknown; label?: unknown; message?: unknown; status?: unknown;
      generationJobId?: unknown; questionKey?: unknown;
      interviewState?: unknown;
    };
    if (obj.type === AgentMessageType.Error) {
      return obj.isFinal && 'string' === typeof content.message;
    }
    if (typeof content.label !== 'string' || !content.label.trim()) return false;
    if (content.questionKey !== undefined && (typeof content.questionKey !== 'string' ||
        !content.questionKey.trim() || content.questionKey.length > 255)) return false;
    if (content.interviewState !== undefined && (
      !content.interviewState || typeof content.interviewState !== 'object' || Array.isArray(content.interviewState) ||
      Object.values(content.interviewState).some((value) => typeof value !== 'string')
    )) return false;
    return (obj.type === AgentMessageType.Question && 'question' === content.kind) ||
      (obj.type === AgentMessageType.Result && 'result' === content.kind &&
       ('done' === content.status || 'finished' === content.status ||
        ('generating' === content.status && !obj.isFinal &&
         'string' === typeof content.generationJobId &&
         /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(content.generationJobId))));
  }

  private rememberUserMessage(session: SessionState, payload: AgentOutgoingPayload): void {
    if ('message' === payload.type && session.lastInit) {
      session.lastInit = { ...session.lastInit,
        history: [...session.lastInit.history, { role: 'user', content: payload.content }] };
    }
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
