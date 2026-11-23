import { Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post, Put, Query, Res, ValidationPipe } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBody, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiHeader, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { AUTH_COOKIE_NAME } from '@/auth/cookie/authCookie';
import { CurrentUser } from '@/common/decorators/currentUser.decorator';
import { Roles } from '@/common/decorators/role.decorator';
import { Role } from '@/common/enums/role.enum';
import { AdminConversationsService } from './admin-conversations.service';
import { AdminInterviewsService } from './admin-interviews.service';
import { DemoConversationEditorService } from './demo-conversation-editor.service';
import { DemoConversationImportService } from './demo-conversation-import.service';
import { ListAdminConversationsDto, SearchAdminConversationsDto, TransferConversationDto } from './dto/adminConversations.dto';
import { DemoConversationEditorDto, EditDemoConversationDto } from './dto/edit-demo-conversation.dto';
import { ImportDemoConversationDto, ImportedDemoConversationDto } from './dto/import-demo-conversation.dto';
import { DEMO_CHAT_IMPORT_EXAMPLE } from './dto/import-demo-conversation.example';
import type { RequestUser } from '@/common/types/request.type';
import type { Response } from 'express';

@ApiTags('admin-conversations')
@ApiCookieAuth(AUTH_COOKIE_NAME)
@Roles(Role.SuperUser)
@Controller('admin/conversations')
export class AdminConversationsController {
  constructor(private readonly service: AdminConversationsService, private readonly imports: DemoConversationImportService,
    private readonly editor: DemoConversationEditorService, private readonly interviews: AdminInterviewsService) {}

  @Get('interviews')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List collected interviews and saved Brief availability, including unfinished chats' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiOkResponse({ description: 'Paginated summaries with data and total. Requires a SUPERUSER session.' })
  listInterviews(@Query() query: ListAdminConversationsDto) {
    return this.interviews.list(query);
  }

  @Get('interviews/export')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Download all matching interviews and Briefs as JSON' })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiOkResponse({ description: 'JSON attachment with complete interview documents. Requires a SUPERUSER session.',
    schema: { type: 'array', items: { type: 'object' } } })
  exportInterviews(@Query() query: SearchAdminConversationsDto, @CurrentUser() actor: RequestUser,
    @Res({ passthrough: true }) response: Response) {
    const file = this.interviews.export(query.search, actor.id);
    return file.setErrorHandler(error => {
      file.errorLogger(error);
      if (response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response.removeHeader('Content-Disposition');
      response.status(500).json({ statusCode: 500, message: 'Не удалось выгрузить интервью' });
    });
  }

  @Get(':id/interview')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read an interview with ordered messages, captured requirements and its saved Brief' })
  @ApiOkResponse({ description: 'Complete interview document. Requires a SUPERUSER session.' })
  @ApiNotFoundResponse({ description: 'The interview was deleted, does not exist or contains no collected material.' })
  getInterview(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.interviews.findById(id);
  }

  @Post('import')
  @ApiOperation({ summary: 'Import a completed demonstration chat with ready Inventor and Producer results',
    description: 'SUPERUSER only. The target must be an existing DEMO account or the current SUPERUSER (preview before transfer). Imports ordered messages, specification and ready results atomically. Does not call any model, enqueue generation or publish a catalog card. The DEMO owner can read/download results and submit contacts for saved material. Repeat the same body with the same Idempotency-Key to retrieve the original import; use a new key for another chat. Requires the normal session cookie and trusted Origin.' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'UUID v4, unique for this import. Preserve it when retrying after a network error.' })
  @ApiBody({ type: ImportDemoConversationDto, examples: { completed: { summary: 'Completed support benchmark; replace targetUserId with your DEMO user UUID', value: DEMO_CHAT_IMPORT_EXAMPLE } } })
  @ApiCreatedResponse({ type: ImportedDemoConversationDto, description: 'Imported chat, or the original response on an identical retry.' })
  @ApiBadRequestResponse({ description: 'Invalid payload/header/history, or target user is neither DEMO nor the current SUPERUSER.' })
  @ApiUnauthorizedResponse({ description: 'No authenticated session.' })
  @ApiForbiddenResponse({ description: 'Current user is not SUPERUSER, or Origin is not trusted.' })
  @ApiNotFoundResponse({ description: 'Target account does not exist.' })
  @ApiConflictResponse({ description: 'Idempotency key reused with different data, or original chat deleted/transferred.' })
  import(@Body(new ValidationPipe({ expectedType: ImportDemoConversationDto,
    transform: true, whitelist: true, forbidNonWhitelisted: true })) body: unknown,
    @Headers('idempotency-key') key: string, @CurrentUser() actor: RequestUser,
    @Res({ passthrough: true }) response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    return this.imports.import(body as ImportDemoConversationDto, actor.id, key);
  }

  @Get(':id/editor')
  @ApiOperation({ summary: 'SUPERUSER preview of a completed idle chat for the demo constructor',
    description: 'Explicit administrative access to the history, specification and results of any completed chat. Does not expose contacts or internal ML context. Returns owner and exact updatedAt version for optimistic save. Does not grant access through ordinary owner-only conversation routes.' })
  @ApiOkResponse({ type: DemoConversationEditorDto, description: 'Editable document: id, userId, owner {id,username,role}, updatedAt ISO, isPinned, title, specification, messages (with IDs), inventorExamples, productionExamples, productionRequestedCount.' })
  @ApiConflictResponse({ description: 'Chat is active or has pending work.' })
  getEditor(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @CurrentUser() actor: RequestUser,
    @Res({ passthrough: true }) response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    return this.editor.get(id, actor.id);
  }

  @Put(':id/editor')
  @ApiOperation({ summary: 'Save a completed demonstration chat without running any generation',
    description: 'SUPERUSER only. Atomically edits title, ordered messages, specification and ready results. Requires expectedOwnerId and expectedUpdatedAt from GET; stale edits/transfers return 409. Existing message IDs are preserved. Related contacts and catalog records are not changed. Saving rebuilds internal context as a synthetic demo and freezes model continuation, including after transfer to a non-DEMO owner. Replacing examples discards their original task metadata; unchanged examples retain it. No model calls, worker queues or catalog publication.' })
  @ApiBody({ type: EditDemoConversationDto })
  @ApiOkResponse({ type: DemoConversationEditorDto, description: 'Updated editor document with a fresh updatedAt; same shape as GET.' })
  @ApiBadRequestResponse({ description: 'Invalid document, foreign/duplicate message IDs or invalid choice history.' })
  @ApiConflictResponse({ description: 'Chat/owner changed, chat active, or pending work.' })
  saveEditor(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body(new ValidationPipe({ expectedType: EditDemoConversationDto,
      transform: true, whitelist: true, forbidNonWhitelisted: true })) body: unknown,
    @CurrentUser() actor: RequestUser, @Res({ passthrough: true }) response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    return this.editor.save(id, body as EditDemoConversationDto, actor.id);
  }

  @Get()
  @ApiOperation({ summary: 'List completed conversations with owners, without message history or contacts' })
  list(@Query() query: ListAdminConversationsDto, @CurrentUser() actor: RequestUser,
    @Res({ passthrough: true }) response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    return this.service.list(query, actor.id);
  }

  @Post(':id/transfer')
  @ApiOperation({ summary: 'Transfer a completed idle conversation to an existing account' })
  transfer(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() body: TransferConversationDto,
    @CurrentUser() actor: RequestUser, @Res({ passthrough: true }) response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    return this.service.transfer(id, body, actor.id);
  }
}
