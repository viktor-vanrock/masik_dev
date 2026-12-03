import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Optional, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { AUTH_COOKIE_NAME } from '@/auth/cookie/authCookie';
import { isBenchmarkCommandReceipt } from '@/benchmark-service/integration/benchmark-command-receipt.dto';
import { CurrentUser } from '@/common/decorators/currentUser.decorator';
import { PaginationDto } from '@/common/dtos/paginationDto.dto';
import { Role } from '@/common/enums/role.enum';
import { isFrozenConversation } from './conversation-access';
import { ConversationResultService } from './conversation-result.service';
import { presentConversationSpecification } from './conversation-specification';
import { presentConversationTitle } from './conversation-title';
import { ConversationsService } from './conversations.service';
import { demoContactMaterial } from './demo-contact-material';
import { SidebarPaginationDto } from './dto/sidebarPagination.dto';
import { UpdateConversationDto } from './dto/updateConversation.dto';
import { presentSourceTest } from './improvement-source';
import type { RequestUser } from '@/common/types/request.type';
import type { Response } from 'express';

@ApiCookieAuth(AUTH_COOKIE_NAME)
@Controller('conversations')
export class ConversationsController {
  constructor(private readonly service: ConversationsService, @Optional() private readonly results?: ConversationResultService) {}

  @Post(':id/result')
  @ApiOperation({ summary: 'Save the current improved Test result as a new moderated catalog submission' })
  async saveResult(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) response: Response) {
    if (!this.results) throw new BadRequestException('Result workflow is unavailable');
    const result = await this.results.submit(id, user.id);
    response.status(isBenchmarkCommandReceipt(result) ? 202 : 201);
    return result;
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Soft delete an owned conversation and revoke its running jobs' })
  async delete(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @CurrentUser() user: RequestUser) {
    await this.service.deleteConversation(id, user);
  }

  @Get()
  @ApiOperation({
    summary: 'List conversations',
    description: 'Returns paginated conversations with pinned ones first by pinnedDate, then others by updatedAt desc.',
  })
  @ApiOkResponse({ description: 'Paginated conversations response' })
  async findAll(
    @Query() queryParams: PaginationDto,
    @CurrentUser() user: RequestUser
  ) {
    const result = await this.service.findAll(queryParams, user);
    return { ...result, data: result.data.map(({ agentContext, improvementSource, ...conversation }) => {
      return { ...presentConversationTitle(conversation, agentContext),
        ...(presentSourceTest(improvementSource) ? { sourceTest: presentSourceTest(improvementSource) } : {}) };
    }) };
  }

  @Get('sidebar')
  @ApiOperation({
    summary: 'List active pinned chats and one page of active history',
    description: 'Page 1 returns all active pins; later pages return only unpinned history. History uses a fixed page size of 20, sorted by updatedAt descending. The response includes total, pageSize and hasNextPage.',
  })
  @ApiOkResponse({
    description: 'Active sidebar conversations. Archived chats are available through /conversations/sidebar/archive.',
    schema: {
      type: 'object',
      required: ['pinned', 'data', 'total', 'pageSize', 'hasNextPage'],
      properties: {
        pinned: { type: 'array', items: { type: 'object' } },
        data: { type: 'array', items: { type: 'object' } },
        total: { type: 'integer', minimum: 0 },
        pageSize: { type: 'integer', example: 20 },
        hasNextPage: { type: 'boolean' },
      },
    },
  })
  async findSidebar(
    @Query() queryParams: SidebarPaginationDto,
    @CurrentUser() user: RequestUser
  ) {
    const result = await this.service.findSidebar(queryParams.page, user);
    const publicConversation = ({ agentContext, improvementSource, ...conversation }: (typeof result.data)[number]) => {
      return { ...presentConversationTitle(conversation, agentContext),
        ...(presentSourceTest(improvementSource) ? { sourceTest: presentSourceTest(improvementSource) } : {}) };
    };
    return {
      pinned: result.pinned.map(publicConversation),
      data: result.data.map(publicConversation),
      total: result.total,
      pageSize: result.pageSize,
      hasNextPage: result.data.length > 0 && (queryParams.page - 1) * result.pageSize + result.data.length < result.total,
    };
  }

  @Get('sidebar/archive')
  @ApiOperation({ summary: 'List archived chats 20 at a time, sorted by updatedAt descending' })
  @ApiOkResponse({
    description: 'Archived conversations with total, pageSize and hasNextPage',
    schema: {
      type: 'object',
      required: ['data', 'total', 'pageSize', 'hasNextPage'],
      properties: {
        data: { type: 'array', items: { type: 'object' } },
        total: { type: 'integer', minimum: 0 },
        pageSize: { type: 'integer', example: 20 },
        hasNextPage: { type: 'boolean' },
      },
    },
  })
  async findArchived(
    @Query() queryParams: SidebarPaginationDto,
    @CurrentUser() user: RequestUser
  ) {
    const result = await this.service.findArchived(queryParams.page, user);
    return {
      data: result.data.map(({ agentContext, improvementSource, ...conversation }) => {
        return { ...presentConversationTitle(conversation, agentContext),
          ...(presentSourceTest(improvementSource) ? { sourceTest: presentSourceTest(improvementSource) } : {}) };
      }),
      total: result.total,
      pageSize: result.pageSize,
      hasNextPage: result.data.length > 0 && (queryParams.page - 1) * result.pageSize + result.data.length < result.total,
    };
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get conversation by id',
    description: 'Returns one owned conversation with full ordered message history, public specification and readOnly. readOnly is true when completed demo/improvement material cannot continue interview or generation. contactRequestAvailable is true for a DEMO owner with saved prepared or completed constructed material; this does not enable interview or generation.',
  })
  async findById(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: RequestUser
  ) {
    const { agentContext, improvementSource, ...conversation } = await this.service.findByIdWithMessages(id, user);
    return { ...presentConversationTitle(conversation, agentContext),
      ...(presentSourceTest(improvementSource) ? { sourceTest: presentSourceTest(improvementSource) } : {}),
      ...(Role.Demo === user.role && demoContactMaterial(conversation.status, agentContext) ? { contactRequestAvailable: true } : {}),
      readOnly: isFrozenConversation({
        status: conversation.status, intent: conversation.intent, role: user.role, agentContext, improvementSource,
      }),
      specification: presentConversationSpecification(agentContext, improvementSource) };
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Update conversation title, archive or pin status',
  })
  async update(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: RequestUser,
    @Body() body: UpdateConversationDto
  ) {
    return this.service.updateConversation(id, user, body);
  }
}
