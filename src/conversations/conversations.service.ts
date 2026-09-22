import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { PaginationDto } from '@/common/dtos/paginationDto.dto';
import { AgentMessageType } from '@/common/enums/agentMessageType.enum';
import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import {
  Conversation,
  ConversationIntent,
  ConversationStatus,
  Message,
  MessageKind,
  MessageRole,
  RecommendationRequest,
} from '@/generated/prisma/client';
import { HypothesesService } from '@/hypotheses/hypotheses.service';
import { RecommendationRequestsService } from '@/recommendations/recommendation-requests.service';
import { IAgentService } from './agent/agent.service.interface';
import { IConversationsRepository } from './repository/conversations.repository.interface';
import {
  AgentInitPayload,
  AgentMessageHandler,
  AgentMessageOption,
  AgentMessagePayload,
  AgentQuestionContent,
  AgentResultContent,
  ConversationWithMessages,
  HistoryEntry,
  HypothesesGeneratedHandler,
  RequestRecommendationsParams,
  SendUserMessageParams,
  StartBenchmarkCreationParams,
  StartChatParams,
  UserMessageContent,
} from './types';

export type { AgentMessageHandler } from './types';

/**
 * Бизнес логика чата.
 * - persist в БД
 * - управление сессиями к внешнему сервису (мок)
 * - построение init-payload по истории
 */
@Injectable()
export class ConversationsService implements OnModuleDestroy {
  private readonly logger = new Logger(ConversationsService.name);

  /** активные сессии агента: conversationId -> IAgentService */
  private readonly activeSessions = new Map<string, IAgentService>();

  constructor(
    @Inject(IConversationsRepository)
    private readonly repository: IConversationsRepository,
    @Inject(IAgentService)
    private readonly agent: IAgentService,
    private readonly recommendationRequestsService: RecommendationRequestsService,
    private readonly hypothesesService: HypothesesService
  ) {}

  async requestRecommendations(
    params: RequestRecommendationsParams
  ): Promise<RecommendationRequest> {
    const conversation = await this.repository.findById(params.conversationId);

    if (!conversation || conversation.userId !== params.userId) {
      throw new NotFoundException(
        `Conversation "${params.conversationId}" was not found`
      );
    }

    if (ConversationStatus.active !== conversation.status) {
      throw new BadRequestException(
        `Conversation "${params.conversationId}" ` +
        'cannot request recommendations in ' +
        `"${conversation.status}" status`
      );
    }

    if (ConversationIntent.create_new === conversation.intent) {
      throw new BadRequestException(
        `Conversation "${params.conversationId}" ` +
        'has already started benchmark creation'
      );
    }

    if (ConversationIntent.find_existing !== conversation.intent) {
      /**
       * Фиксируем назначение workflow.
       *
     * Если обращение к моделям затем завершится ошибкой,
       * пользователь сможет безопасно повторить поиск.
       */
      await this.repository.updateIntent(
        params.conversationId,
        ConversationIntent.find_existing
      );
    }

    /**
     * topK не принимаем от браузера.
     * RecommendationRequestsService применит серверный default = 3.
     *
     * Сначала фиксируем pending-запрос, затем gateway подтверждает его браузеру.
     */
    return this.recommendationRequestsService.createPending({
      conversationId: params.conversationId,
      query: params.query,
    });
  }

  executeRecommendationRequest(request: RecommendationRequest) {
    return this.recommendationRequestsService.execute(request);
  }

  async findAll(
    queryParams: PaginationDto
  ): Promise<InfiniteDataResponseType<Conversation>> {
    this.logger.debug('Fetching all conversations');

    return this.repository.findAll(queryParams);
  }

  async findByIdWithMessages(id: string): Promise<ConversationWithMessages> {
    const conversation = await this.repository.findByIdWithMessages(id);
    if (!conversation) {
      throw new NotFoundException(`Conversation "${id}" was not found`);
    }
    return conversation;
  }

  async findById(id: string): Promise<Conversation> {
    const conversation = await this.repository.findById(id);
    if (!conversation) {
      throw new NotFoundException(`Conversation "${id}" was not found`);
    }
    return conversation;
  }

  /**
   * Создаёт/восстанавливает контейнер workflow. Interviewer подключается
   * только если conversation уже находится в режиме create_new.
   */
  async startChat(params: StartChatParams): Promise<string> {
    let conversation: Conversation | null = null;

    if (params.conversationId) {
      conversation = await this.repository.findById(params.conversationId);
      if (!conversation) {
        throw new NotFoundException(
          `Conversation "${params.conversationId}" was not found`
        );
      }
      if (conversation.userId !== params.userId) {
        throw new NotFoundException(
          `Conversation "${params.conversationId}" was not found`
        );
      }
    } else {
      conversation = await this.repository.createConversation(params.userId);
    }

    const conversationId = conversation.id;

    if (
      conversation.status === ConversationStatus.awaiting_choice ||
      conversation.status === ConversationStatus.generating ||
      conversation.status === ConversationStatus.completed ||
      ConversationIntent.create_new !== conversation.intent
    ) {
      return conversationId;
    }

    const wasActive = this.activeSessions.has(conversationId);
    this.openSession(conversationId, params.onAgent, params.onHypotheses);
    if (wasActive) return conversationId;

    const history = await this.buildHistory(conversationId);
    const initPayload: AgentInitPayload = {
      type: 'init',
      conversationId,
      intent: conversation.intent,
      history,
    };

    this.agent.send(conversationId, initPayload);

    return conversationId;
  }

  /**
   * Обрабатывает входящее сообщение юзера.
   * - валидирует существование чата и активной сессии
   * - сохраняет сообщение в БД
   */
  async sendUserMessage(params: SendUserMessageParams): Promise<void> {
    const conversation = await this.repository.findById(params.conversationId);
    if (!conversation || conversation.userId !== params.userId) {
      throw new NotFoundException(
        `Conversation "${params.conversationId}" was not found`
      );
    }

    if (
      conversation.status !== ConversationStatus.active
    ) {
      throw new BadRequestException(
        `Conversation "${params.conversationId}" cannot accept messages in "${conversation.status}" status`
      );
    }

    if (ConversationIntent.create_new !== conversation.intent) {
      throw new BadRequestException(
        `Conversation "${params.conversationId}" has not started benchmark creation`
      );
    }

    if (!this.activeSessions.has(params.conversationId)) {
      this.openSession(params.conversationId, params.onAgent, params.onHypotheses);

      const history = await this.buildHistory(params.conversationId);
      this.agent.send(params.conversationId, {
        type: 'init',
        conversationId: params.conversationId,
        intent: conversation.intent,
        history,
      });
    }

    let content: UserMessageContent;
    let persistedKind: MessageKind;
    let persistedContent: string;
    let persistedOptionId: string | null = null;

    switch (params.kind) {
      case MessageKind.option: {
        content = {
          kind: MessageKind.option,
          id: params.value,
          label: params.label ?? params.value,
        };
        persistedKind = MessageKind.option;
        persistedContent = content.label;
        persistedOptionId = params.value;
        break;
      }
      case MessageKind.recommendation_selected: {
        content = {
          kind: MessageKind.recommendation_selected,
          benchmarkId: params.value,
        };
        persistedKind = MessageKind.recommendation_selected;
        persistedContent = params.value;
        break;
      }
      case MessageKind.recommendation_rejected: {
        content = {
          kind: MessageKind.recommendation_rejected,
          benchmarkId: params.value,
        };
        persistedKind = MessageKind.recommendation_rejected;
        persistedContent = params.value;
        break;
      }
      case MessageKind.text:
      default: {
        content = { kind: MessageKind.text, label: params.value };
        persistedKind = MessageKind.text;
        persistedContent = params.value;
        break;
      }
    }

    await this.repository.createMessage({
      conversationId: params.conversationId,
      role: MessageRole.user,
      kind: persistedKind,
      content: persistedContent,
      optionId: persistedOptionId,
      options: null,
    });

    this.agent.send(params.conversationId, {
      type: 'message',
      content,
    });
  }

  /**
   * Перегенерация гипотез по существующему чату.
   * Шлём агенту всю историю как init — он ответит payload'ом с type: 'hypotheses',
   * handleAgentMessage сам сохранит новую попытку (attemptNumber инкрементируется).
   */
  async regenerateHypotheses(
    params: Pick<
      SendUserMessageParams,
      'userId' | 'conversationId' | 'onAgent' | 'onHypotheses'
    >
  ): Promise<void> {
    const conversation = await this.repository.findById(params.conversationId);
    if (!conversation || conversation.userId !== params.userId) {
      throw new NotFoundException(
        `Conversation "${params.conversationId}" was not found`
      );
    }

    // если сессии нет (рестарт сервера / новый сокет) — поднимаем её
    if (!this.activeSessions.has(params.conversationId)) {
      this.openSession(params.conversationId, params.onAgent, params.onHypotheses);
    } else {
      // пере-подписываем актуальный сокет на ту же сессию
      this.openSession(params.conversationId, params.onAgent, params.onHypotheses);
    }

    const history = await this.buildHistory(params.conversationId);

    const initPayload: AgentInitPayload = {
      type: 'init',
      conversationId: params.conversationId,
      intent: conversation.intent,
      history,
    };

    this.logger.log(
      `Regenerating hypotheses: conversationId="${params.conversationId}", historySize=${history.length}`
    );

    this.agent.send(params.conversationId, initPayload);
  }

  async acceptRecommendation(
    conversationId: string,
    benchmarkId: string
  ): Promise<void> {
    await this.repository.createMessage({
      conversationId,
      role: MessageRole.user,
      kind: MessageKind.recommendation_selected,
      content: benchmarkId,
      options: null,
    });
    await this.repository.updateStatus(conversationId, ConversationStatus.completed);
    this.closeSession(conversationId);
  }

  async startBenchmarkCreation(
    params: StartBenchmarkCreationParams
  ): Promise<void> {
    const conversation = await this.repository.findById(params.conversationId);
    if (!conversation || conversation.userId !== params.userId) {
      throw new NotFoundException(
        `Conversation "${params.conversationId}" was not found`
      );
    }
    if (ConversationStatus.completed === conversation.status) {
      throw new BadRequestException(
        `Conversation "${params.conversationId}" is already completed`
      );
    }
    if (ConversationStatus.generating === conversation.status) {
      return;
    }

    if (params.rejectedBenchmarkId) {
      await this.repository.createMessage({
        conversationId: params.conversationId,
        role: MessageRole.user,
        kind: MessageKind.recommendation_rejected,
        content: params.rejectedBenchmarkId,
        options: null,
      });
    }

    await this.repository.updateIntent(
      params.conversationId,
      ConversationIntent.create_new
    );
    await this.repository.updateStatus(
      params.conversationId,
      ConversationStatus.active
    );

    const wasActive = this.activeSessions.has(params.conversationId);
    this.openSession(
      params.conversationId,
      params.onAgent,
      params.onHypotheses
    );
    if (wasActive && ConversationIntent.create_new === conversation.intent) {
      return;
    }

    const history = await this.buildHistory(params.conversationId);
    this.agent.send(params.conversationId, {
      type: 'init',
      conversationId: params.conversationId,
      intent: ConversationIntent.create_new,
      history,
    });
  }

  /** Корректно закрыть сессию (по disconnect или isFinal). */
  closeSession(conversationId: string): void {
    if (!this.activeSessions.has(conversationId)) return;
    this.agent.close(conversationId);
    this.activeSessions.delete(conversationId);
    this.logger.log(`Session closed: conversationId="${conversationId}"`);
  }

  async onModuleDestroy(): Promise<void> {
    for (const conversationId of Array.from(this.activeSessions.keys())) {
      this.closeSession(conversationId);
    }
  }

  // ----------------------------------------------------------------------
  //  internals
  // ----------------------------------------------------------------------

  private openSession(
    conversationId: string,
    onAgent: AgentMessageHandler,
    onHypotheses?: HypothesesGeneratedHandler
  ): void {
    const subscribe = (payload: AgentMessagePayload): void => {
      void this.handleAgentMessage(conversationId, payload, onAgent, onHypotheses);
    };

    if (this.activeSessions.has(conversationId)) {
      // переподписка нового сокета на ту же сессию
      this.agent.onMessage(conversationId, subscribe);
      return;
    }

    this.agent.connect(conversationId);
    this.agent.onMessage(conversationId, subscribe);
    this.activeSessions.set(conversationId, this.agent);
  }

  private async handleAgentMessage(
    conversationId: string,
    payload: AgentMessagePayload,
    onAgent: AgentMessageHandler,
    onHypotheses?: HypothesesGeneratedHandler
  ): Promise<void> {
    try {
      if (payload.type === AgentMessageType.Error) {
        onAgent(payload);
        return;
      }
      this.assertAgentPayload(payload);

      if (AgentMessageType.Question === payload.type) {
        const saved = await this.repository.createMessage({
          conversationId,
          role: MessageRole.agent,
          kind: MessageKind.question,
          content: payload.content.label,
          optionId: payload.content.questionKey ?? null,
          options: payload.content.options ?? null,
          interviewState: payload.content.interviewState ?? null,
        });

        onAgent({ ...payload, id: saved.id });

        if (payload.isFinal) {
          await this.repository.updateStatus(conversationId, ConversationStatus.completed);
          this.closeSession(conversationId);
        }
      } else if (AgentMessageType.Result === payload.type) {
        const saved = await this.repository.createMessage({
          conversationId,
          role: MessageRole.agent,
          kind: MessageKind.result,
          content: payload.content.label,
          optionId: null,
          options: {
            ...(payload.content.benchmarkId
              ? { benchmarkId: payload.content.benchmarkId }
              : {}),
            status: payload.content.status,
            ...(payload.content.generationJobId
              ? { generationJobId: payload.content.generationJobId }
              : {}),
          },
        });

        const generating = 'generating' === payload.content.status;
        if (!generating) {
          await this.repository.updateStatus(conversationId, ConversationStatus.completed);
        }
        onAgent({ ...payload, id: saved.id });
        if (!generating) this.closeSession(conversationId);
      } else if (AgentMessageType.Hypotheses === payload.type) {
        const saved = await this.repository.createMessage({
          conversationId,
          role: MessageRole.agent,
          kind: MessageKind.text,
          content: `hypotheses:${payload.content.hypotheses.length}`,
          optionId: null,
          options: { benchmarkId: payload.content.benchmarkId },
        });

        const generation = await this.hypothesesService.createGeneration({
          conversationId,
          benchmarkId: payload.content.benchmarkId,
          hypotheses: payload.content.hypotheses,
        });

        onHypotheses?.(generation);
        onAgent({ ...payload, id: saved.id });
      }
    } catch (error) {
      const message = (error as Error).message ?? 'Internal error';
      this.logger.error(
        `Failed to process agent message for conversationId="${conversationId}": ${message}`
      );
      // даём фронту знать про ошибку
      onAgent({
        type: AgentMessageType.Error,
        isFinal: true,
        content: { message },
      });
    }
  }

  private assertAgentPayload(
    payload: AgentMessagePayload
  ): asserts payload is Extract<
    AgentMessagePayload,
    { type: AgentMessageType.Question | AgentMessageType.Result | AgentMessageType.Hypotheses }
  > {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Invalid agent payload: not an object');
    }
    if (
      payload.type !== AgentMessageType.Question &&
      payload.type !== AgentMessageType.Result &&
      payload.type !== AgentMessageType.Hypotheses
    ) {
      throw new Error(`Invalid agent payload: unknown type "${String((payload as { type?: unknown }).type)}"`);
    }
    if (!payload.content || typeof payload.content !== 'object') {
      throw new Error('Invalid agent payload: missing content');
    }
  }

  /** Сборка истории Interviewer: сообщения плюс исходные поисковые запросы. */
  private async buildHistory(conversationId: string): Promise<HistoryEntry[]> {
    const conversation = await this.repository.findByIdWithMessages(conversationId);
    if (!conversation) return [];

    return [
      ...conversation.messages.map((message: Message) => ({
        createdAt: message.createdAt,
        stableId: message.id,
        entry: this.toHistoryEntry(message),
      })),
      ...conversation.recommendationRequests.map((request) => ({
        createdAt: request.createdAt,
        stableId: request.id,
        entry: {
          role: MessageRole.user,
          content: {
            kind: MessageKind.text,
            label: request.query,
          },
        } satisfies HistoryEntry,
      })),
    ]
      .sort(
        (left, right) =>
          left.createdAt.getTime() - right.createdAt.getTime() ||
          left.stableId.localeCompare(right.stableId)
      )
      .map(({ entry }) => entry);
  }

  private toHistoryEntry(m: Message): HistoryEntry {
    if (m.role === MessageRole.agent && m.kind === MessageKind.result) {
      const opts = (m.options ?? {}) as {
        benchmarkId?: string;
        status?: AgentResultContent['status'];
        generationJobId?: string;
      };

      if (!opts.status) {
        this.logger.warn(
          `Corrupted result message options: messageId="${m.id}" conversationId="${m.conversationId}" options=${JSON.stringify(m.options)}`
        );
      }

      return {
        role: MessageRole.agent,
        content: {
          kind: MessageKind.result,
          label: m.content,
          ...(opts.benchmarkId ? { benchmarkId: opts.benchmarkId } : {}),
          ...(opts.generationJobId ? { generationJobId: opts.generationJobId } : {}),
          status: opts.status ?? 'done',
        },
      };
    }

    if (m.role === MessageRole.agent) {
      const options =
        Array.isArray(m.options) && m.options.length > 0
          ? (m.options as unknown as AgentMessageOption[])
          : null;

      const content: AgentQuestionContent = {
        kind: MessageKind.question,
        label: m.content,
        ...(m.optionId ? { questionKey: m.optionId } : {}),
        ...(m.interviewState && 'object' === typeof m.interviewState && !Array.isArray(m.interviewState)
          ? { interviewState: m.interviewState as Record<string, string> } : {}),
        ...(options ? { options } : {}),
      };

      return { role: MessageRole.agent, content };
    }

    if (m.kind === MessageKind.option && m.optionId) {
      return {
        role: MessageRole.user,
        content: { kind: MessageKind.option, id: m.optionId, label: m.content },
      };
    }

    if (m.kind === MessageKind.recommendation_selected) {
      return {
        role: MessageRole.user,
        content: {
          kind: MessageKind.recommendation_selected,
          benchmarkId: m.content,
        },
      };
    }

    if (m.kind === MessageKind.recommendation_rejected) {
      return {
        role: MessageRole.user,
        content: {
          kind: MessageKind.recommendation_rejected,
          benchmarkId: m.content,
        },
      };
    }

    return {
      role: MessageRole.user,
      content: { kind: MessageKind.text, label: m.content },
    };
  }
}
