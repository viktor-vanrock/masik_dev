import { Logger, UseGuards } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import { Socket } from 'socket.io';
import { WsJwtAuthGuard } from '@/auth/jwt/ws-jwt-auth.guard';
import { WsCurrentUser } from '@/common/decorators/wsCurrentUser.decorator';
import { AgentMessageType } from '@/common/enums/agentMessageType.enum';
import { WsEvent } from '@/common/enums/wsEvents.enum';
import { RecommendationStatus } from '@/generated/prisma/enums';
import { HypothesisGenerationWithHypotheses } from '@/hypotheses/types';
import { RecommendationActionDto } from '@/recommendations/dto/recommendationAction.dto';
import { RecommendationsService } from '@/recommendations/recommendations.service';
import { ConversationsService } from './conversations.service';
import { RegenerateHypothesesDto } from './dto/regenerateHypotheses.dto';
import { RequestRecommendationsDto } from './dto/requestRecommendations.dto';
import { RetryResponseDto } from './dto/retryResponse.dto';
import { SendMessageDto } from './dto/sendMessage.dto';
import { StartBenchmarkCreationDto } from './dto/startBenchmarkCreation.dto';
import { StartChatDto } from './dto/startChat.dto';
import { AgentMessageWithId, ResponseStateHandler } from './types';
import type { RequestUser } from '@/common/types/request.type';

@UseGuards(WsJwtAuthGuard)
@WebSocketGateway({
  path: '/api/socket.io',
})
export class ConversationsGateway implements
    OnGatewayConnection,
    OnGatewayDisconnect
{
  private readonly logger = new Logger(ConversationsGateway.name);

  private readonly subscribers = new Map<string, Map<string, Socket>>();
  private readonly deliveries = new Map<string, Promise<void>>();

  constructor(
    private readonly service: ConversationsService,
    private readonly recommendationsService: RecommendationsService,
    private readonly wsJwtAuthGuard: WsJwtAuthGuard
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    const user = await this.wsJwtAuthGuard.authenticate(client);
    if (!user) {
      client.disconnect(true);
      return;
    }

    client.data = { ...client.data, user };
    this.logger.log(`Client connected: ${client.id}`);
  }

  handleDisconnect(client: Socket): void {
    for (const [conversationId, clients] of this.subscribers) {
      clients.delete(client.id);
      if (!clients.size) this.subscribers.delete(conversationId);
    }
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  revokeConversationSubscribers(conversationId: string): void {
    this.subscribers.delete(conversationId);
  }

  @SubscribeMessage(WsEvent.StartChat)
  async onStartChat(
    @ConnectedSocket() client: Socket,
    @WsCurrentUser() user: RequestUser,
    @MessageBody() body: StartChatDto
  ): Promise<void> {
    try {
      const conversationId = await this.service.startChat({
        conversationId: body?.conversationId,
        sourceTestId: body?.sourceTestId,
        requestId: body?.requestId,
        userId: user.id,
        onAgent: (payload) => this.pushAgentMessage(client, payload),
        onHypotheses: (generation) =>
          this.pushHypothesesGenerated(client, generation),
        onResponseState: (payload) => this.pushResponseState(client, payload),
      });

      this.bindSocket(client, conversationId);

      await this.emitToSubscribers(client, conversationId, WsEvent.ChatStarted, { conversationId });
    } catch (error) {
      this.handleError(client, error, 'Failed to start chat');
    }
  }

  @SubscribeMessage(WsEvent.SendMessage)
  async onSendMessage(
    @ConnectedSocket() client: Socket,
    @WsCurrentUser() user: RequestUser,
    @MessageBody() body: SendMessageDto
  ): Promise<void> {
    try {
      await this.service.sendUserMessage({
        userId: user.id,
        conversationId: body.conversationId,
        kind: body.kind,
        value: body.value,
        label: body.label,
        requestId: body.requestId,
        onAgent: (payload) => this.pushAgentMessage(client, payload),
        onHypotheses: (generation) =>
          this.pushHypothesesGenerated(client, generation),
        onResponseState: (payload) => this.pushResponseState(client, payload),
      });
      this.bindSocket(client, body.conversationId);
    } catch (error) {
      this.handleError(client, error, 'Failed to send message');
    }
  }

  @SubscribeMessage(WsEvent.RetryResponse)
  async onRetryResponse(
    @ConnectedSocket() client: Socket,
    @WsCurrentUser() user: RequestUser,
    @MessageBody() body: RetryResponseDto
  ): Promise<void> {
    try {
      await this.service.retryResponse({
        ...body, userId: user.id,
        onAgent: (payload) => this.pushAgentMessage(client, payload),
        onHypotheses: (generation) => this.pushHypothesesGenerated(client, generation),
        onResponseState: (payload) => this.pushResponseState(client, payload),
      });
      this.bindSocket(client, body.conversationId);
    } catch (error) {
      this.handleError(client, error, 'Failed to retry response');
    }
  }

  @SubscribeMessage(WsEvent.RequestRecommendations)
  async onRequestRecommendations(
    @ConnectedSocket() client: Socket,
    @WsCurrentUser() user: RequestUser,
    @MessageBody() body: RequestRecommendationsDto
  ) {
    try {
      const request = await this.service.requestRecommendations({
        /**
         * user.id пришёл из проверенного JWT.
         * Никогда не доверяем userId из клиентского body.
         */
        userId: user.id,
        conversationId: body.conversationId,
        query: body.query,
      });

      /**
       * Привязываем socket только после проверки владельца conversation.
       * Иначе пользователь мог бы привязаться к чужому ID.
       */
      this.bindSocket(client, request.conversationId);

      // Pending request уже сохранён в PostgreSQL до обращения к моделям.
      await this.emitToSubscribers(client, request.conversationId, WsEvent.RecommendationRequestAccepted, {
        requestId: request.id,
        conversationId: request.conversationId,
        status: request.status,
        createdAt: request.createdAt,
      });

      const result = await this.service.executeRecommendationRequest(request);
      await this.emitToSubscribers(client, request.conversationId, WsEvent.RecommendationResult, result);
    } catch (error) {
      this.handleError(
        client,
        error,
        'Failed to request recommendations'
      );
    }
  }

  @SubscribeMessage(WsEvent.SelectRecommendation)
  async onSelectRecommendation(
    @ConnectedSocket() client: Socket,
    @WsCurrentUser() user: RequestUser,
    @MessageBody() body: RecommendationActionDto
  ): Promise<void> {
    try {
      this.logger.log(
        `Selecting recommendation: id="${body.recommendationId}" clientId="${client.id}"`
      );

      const recommendation = await this.recommendationsService.findByIdForUser(
        body.recommendationId,
        user.id
      );
      this.bindSocket(client, recommendation.conversationId);

      const update = await this.recommendationsService.updateStatus({
        id: body.recommendationId,
        userId: user.id,
        status: RecommendationStatus.selected,
      });

      await this.emitToSubscribers(client, update.recommendation.conversationId, WsEvent.RecommendationUpdated, update.recommendation);
      if (!update.transitioned) return;
      await this.service.sendUserMessage({
        userId: user.id, conversationId: recommendation.conversationId,
        kind: 'recommendation_selected', value: recommendation.testId,
        onAgent: (payload) => this.pushAgentMessage(client, payload),
        onHypotheses: (generation) => this.pushHypothesesGenerated(client, generation),
      });
    } catch (error) {
      this.handleError(client, error, 'Failed to select recommendation');
    }
  }

  @SubscribeMessage(WsEvent.RejectRecommendation)
  async onRejectRecommendation(
    @ConnectedSocket() client: Socket,
    @WsCurrentUser() user: RequestUser,
    @MessageBody() body: RecommendationActionDto
  ): Promise<void> {
    try {
      this.logger.log(
        `Rejecting recommendation: id="${body.recommendationId}" clientId="${client.id}"`
      );

      const recommendation = await this.recommendationsService.findByIdForUser(
        body.recommendationId,
        user.id
      );
      this.bindSocket(client, recommendation.conversationId);

      const update = await this.recommendationsService.updateStatus({
        id: body.recommendationId,
        userId: user.id,
        status: RecommendationStatus.rejected,
      });

      await this.emitToSubscribers(client, update.recommendation.conversationId, WsEvent.RecommendationUpdated, update.recommendation);

      if (!update.transitioned) return;
      await this.service.sendUserMessage({
        userId: user.id,
        conversationId: recommendation.conversationId,
        kind: 'recommendation_rejected', value: recommendation.testId,
        onAgent: (payload) => this.pushAgentMessage(client, payload),
        onHypotheses: (generation) =>
          this.pushHypothesesGenerated(client, generation),
      });

    } catch (error) {
      this.handleError(client, error, 'Failed to reject recommendation');
    }
  }

  @SubscribeMessage(WsEvent.StartBenchmarkCreation)
  async onStartBenchmarkCreation(
    @ConnectedSocket() client: Socket,
    @WsCurrentUser() user: RequestUser,
    @MessageBody() body: StartBenchmarkCreationDto
  ): Promise<void> {
    try {
      await this.service.startBenchmarkCreation({
        userId: user.id,
        conversationId: body.conversationId,
        initialMessage: body.initialMessage,
        onAgent: (payload) => this.pushAgentMessage(client, payload),
        onHypotheses: (generation) =>
          this.pushHypothesesGenerated(client, generation),
      });
      this.bindSocket(client, body.conversationId);
      await this.emitToSubscribers(client, body.conversationId, WsEvent.BenchmarkCreationStarted, {
        conversationId: body.conversationId,
      });
    } catch (error) {
      this.handleError(client, error, 'Failed to start benchmark creation');
    }
  }

  @SubscribeMessage(WsEvent.RegenerateHypotheses)
  async onRegenerateHypotheses(
    @ConnectedSocket() client: Socket,
    @WsCurrentUser() user: RequestUser,
    @MessageBody() body: RegenerateHypothesesDto
  ): Promise<void> {
    try {
      this.logger.log(
        `Regenerating hypotheses: conversationId="${body.conversationId}" clientId="${client.id}"`
      );
      await this.service.regenerateHypotheses({
        userId: user.id,
        conversationId: body.conversationId,
        onAgent: (payload) => this.pushAgentMessage(client, payload),
        onHypotheses: (generation) =>
          this.pushHypothesesGenerated(client, generation),
      });
      this.bindSocket(client, body.conversationId);
    } catch (error) {
      this.handleError(client, error, 'Failed to regenerate hypotheses');
    }
  }

  private bindSocket(client: Socket, conversationId: string): void {
    for (const [previousId, clients] of this.subscribers) {
      if (previousId === conversationId) continue;
      clients.delete(client.id);
      if (!clients.size) this.subscribers.delete(previousId);
    }
    const clients = this.subscribers.get(conversationId) ?? new Map<string, Socket>();
    clients.set(client.id, client);
    this.subscribers.set(conversationId, clients);
  }

  private async emitToSubscribers(client: Socket, conversationId: string | undefined, event: WsEvent, payload: unknown): Promise<void> {
    if (!conversationId) {
      if (client.connected !== false) client.emit(event, payload);
      return;
    }
    const previous = this.deliveries.get(conversationId) ?? Promise.resolve();
    const delivery = previous.catch(() => undefined).then(async () => {
      try {
        // A transfer can commit while an old startChat is still binding its socket.
        const ownerId = await this.service.currentOwnerId(conversationId);
        const subscribers = this.subscribers.get(conversationId);
        const recipients = new Map(subscribers);
        recipients.set(client.id, client);
        for (const subscriber of recipients.values()) {
          if (subscriber.data?.user?.id === ownerId && ownerId && subscriber.connected !== false) subscriber.emit(event, payload);
          else subscribers?.delete(subscriber.id);
        }
      } catch {
        this.logger.warn(`Conversation delivery skipped: conversationId="${conversationId}"`);
      }
    });
    this.deliveries.set(conversationId, delivery);
    void delivery.finally(() => {
      if (this.deliveries.get(conversationId) === delivery) this.deliveries.delete(conversationId);
    }).catch(() => undefined);
    return delivery;
  }

  private pushResponseState(client: Socket, payload: Parameters<ResponseStateHandler>[0]): void {
    void this.emitToSubscribers(client, payload.conversationId, WsEvent.ResponseState, payload);
  }

  private pushAgentMessage(
    client: Socket,
    payload: AgentMessageWithId
  ): void {
    if (AgentMessageType.Progress === payload.type) {
      void this.emitToSubscribers(client, payload.conversationId, WsEvent.AgentProgress, {
        conversationId: payload.conversationId, requestId: payload.requestId, attempt: payload.attempt, message: payload.content.message,
      });
      return;
    }
    if (payload.type === AgentMessageType.Recommendations) {
      void this.emitToSubscribers(client, payload.conversationId, WsEvent.RecommendationResult, {
        status: 'completed', requestId: payload.id, conversationId: payload.conversationId,
        retrievalVersion: 'interviewer-tool-v1', label: payload.content.label,
        recommendations: payload.recommendations, explanations: payload.content.benchmarks,
        ...(payload.turnComplete !== undefined ? { turnComplete: payload.turnComplete } : {}),
      });
      return;
    }
    void this.emitToSubscribers(client, payload.conversationId, WsEvent.AgentMessage, payload);
  }

  private pushHypothesesGenerated(
    client: Socket,
    generation: HypothesisGenerationWithHypotheses
  ): void {
    void this.emitToSubscribers(client, generation.conversationId, WsEvent.HypothesesGenerated, generation);
  }

  private handleError(client: Socket, error: unknown, fallback: string): void {
    const message =
      error instanceof Error && error.message ? error.message : fallback;
    this.logger.error(`${fallback}: ${message}`);
    client.emit(WsEvent.Error, { message });
  }

}
