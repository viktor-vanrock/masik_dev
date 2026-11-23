import { Module } from '@nestjs/common';
import { AuthModule } from '@/auth/auth.module';
import { WsJwtAuthGuard } from '@/auth/jwt/ws-jwt-auth.guard';
import { CatalogModule } from '@/catalog/catalog.module';
import { CatalogProjectionReadModule } from '@/catalog/projection/catalog-projection-read.module';
import { SettingsModule } from '@/catalog/settings/settings.module';
import { GenerationModule } from '@/generation/generation.module';
import { InterviewerServiceTokenGuard } from '@/generation/interviewer-service-token.guard';
import { HypothesesModule } from '@/hypotheses/hypotheses.module';
import { RecommendationsModule } from '@/recommendations/recommendations.module';
import { AdminConversationsController } from './admin-conversations.controller';
import { AdminConversationsService } from './admin-conversations.service';
import { AdminInterviewsService } from './admin-interviews.service';
import { agentServiceProvider } from './agent/agent.provider';
import { AgentWsService } from './agent/agent.ws.service';
import { ConversationImprovementService } from './conversation-improvement.service';
import { ConversationResultService } from './conversation-result.service';
import { ConversationsController } from './conversations.controller';
import { ConversationsGateway } from './conversations.gateway';
import { ConversationsService } from './conversations.service';
import { DemoConversationEditorService } from './demo-conversation-editor.service';
import { DemoConversationImportService } from './demo-conversation-import.service';
import { InterviewerAgentContextController } from './interviewer-agent-context.controller';
import { AgentMockService } from './mock/agent.mock.service';
import { conversationsRepositoryProvider } from './repository/conversations.repository.provider';

@Module({
  imports: [
    AuthModule, RecommendationsModule, HypothesesModule, CatalogProjectionReadModule,
    CatalogModule, SettingsModule, GenerationModule,
  ],
  controllers: [ConversationsController, InterviewerAgentContextController, AdminConversationsController],
  providers: [
    ConversationsService,
    AdminConversationsService,
    AdminInterviewsService,
    DemoConversationImportService,
    DemoConversationEditorService,
    ConversationImprovementService,
    ConversationResultService,
    ConversationsGateway,
    AgentMockService,
    AgentWsService,
    agentServiceProvider,
    conversationsRepositoryProvider,
    WsJwtAuthGuard,
    InterviewerServiceTokenGuard,
  ],
  exports: [ConversationsService],
})
export class ConversationsModule {}
