import {
  ConversationStatus,
  MessageKind,
  MessageRole,
  Prisma,
} from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { conversationFullInclude } from '../types';
import { ConversationsRepository } from './conversations.repository';

describe('ConversationsRepository', () => {
  const conversation = {
    create: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  };
  const message = {
    create: jest.fn(),
    findFirst: jest.fn(),
  };
  const transaction = jest.fn();
  const queryRaw = jest.fn();
  const executeRaw = jest.fn();
  const prisma = {
    conversation,
    message,
    $transaction: transaction,
    $queryRaw: queryRaw,
    $executeRaw: executeRaw,
  } as unknown as PrismaService;
  const repository = new ConversationsRepository(prisma);

  beforeEach(() => {
    jest.clearAllMocks();
    message.findFirst.mockResolvedValue(null);
    queryRaw.mockResolvedValue([{ id: 'conversation-id', userId: 'owner-id', role: 'USER', status: 'active', agentContext: null }]);
    transaction.mockImplementation(
      async (
        action:
          | Promise<unknown>[]
          | ((client: {
            conversation: typeof conversation;
            message: typeof message;
          }) => Promise<unknown>)
      ) =>
        'function' === typeof action
          ? action({ conversation, message, $queryRaw: queryRaw, $executeRaw: executeRaw } as never)
          : Promise.all(action)
    );
  });

  it('does not let internal context acknowledgement remove or replace the frozen demo constructor marker', async () => {
    const demo_import = { kind: 'demo_import', actorId: 'superuser', editedAt: '2026-11-11T00:00:00Z' };
    const agentContext = { requirements: { goal: 'Test' }, benchmark_name: 'Example', creation_requested: true, demo_import };
    queryRaw.mockResolvedValue([{ id: 'conversation-id', userId: 'owner-id', role: 'USER', status: 'completed', agentContext }]);
    const { demo_import: omitted, ...withoutMarker } = agentContext;
    expect(omitted).toEqual(demo_import);
    await expect(repository.updateAgentContext('conversation-id', withoutMarker)).rejects.toMatchObject({ status: 409 });
    await expect(repository.updateAgentContext('conversation-id', { ...agentContext, demo_import: { kind: 'other' } }))
      .rejects.toMatchObject({ status: 409 });
    expect(conversation.update).not.toHaveBeenCalled();
    conversation.update.mockResolvedValue({ id: 'conversation-id' });
    await repository.updateAgentContext('conversation-id', { ...agentContext, acknowledgement: true });
    expect(conversation.update).toHaveBeenCalledWith({ where: { id: 'conversation-id' },
      data: { agentContext: { ...agentContext, acknowledgement: true } } });
  });

  describe('durable context fencing', () => {
    const requestId = '11111111-1111-4111-8111-111111111111';
    const checkpoint = { version: 1, revision: 6, request_id: requestId, attempt: 2, requirements: { goal: 'New answer' } };
    beforeEach(() => {
      queryRaw.mockResolvedValue([{ id: 'conversation-id', userId: 'owner-id', role: 'USER', status: 'active', agentContext: checkpoint }]);
      message.findFirst.mockResolvedValue({ id: requestId, role: 'user', options: {
        responseState: { attempt: 2, status: 'pending', updatedAt: new Date(0).toISOString() },
      } });
      conversation.update.mockImplementation(async ({ data }) => ({ id: 'conversation-id', ...data }));
    });

    it.each([
      { ...checkpoint, revision: 7, attempt: 1 },
      { ...checkpoint, revision: 7, request_id: '22222222-2222-4222-8222-222222222222' },
      { ...checkpoint, revision: 5 },
      { ...checkpoint, requirements: { goal: 'Concurrent different answer' } },
      { requirements: { goal: 'Legacy overwrite' } },
    ])('rejects a stale attempt, turn, revision or legacy overwrite before changing storage: %j', async context => {
      await expect(repository.updateAgentContext('conversation-id', context)).rejects.toMatchObject({ status: 409 });
      expect(conversation.update).not.toHaveBeenCalled();
    });

    it('allows an exact replay and increasing revision for the current response after delivery', async () => {
      message.findFirst.mockResolvedValue({ id: requestId, role: 'user', options: {
        responseState: { attempt: 2, status: 'responded', updatedAt: new Date(0).toISOString() },
      } });
      await repository.updateAgentContext('conversation-id', checkpoint);
      await repository.updateAgentContext('conversation-id', { ...checkpoint, revision: 7, pending_output: [] });
      expect(conversation.update).toHaveBeenCalledTimes(2);
    });

    it('rejects even an identical checkpoint once its response failed or a newer turn was accepted', async () => {
      for (const state of [{ id: requestId, status: 'failed' }, { id: 'newer-request', status: 'pending' }]) {
        message.findFirst.mockResolvedValue({ id: state.id, role: 'user', options: {
          responseState: { attempt: 2, status: state.status, updatedAt: new Date(0).toISOString() },
        } });
        await expect(repository.updateAgentContext('conversation-id', checkpoint)).rejects.toMatchObject({ status: 409 });
      }
      expect(conversation.update).not.toHaveBeenCalled();
    });

    it.each([null, -1, 1.5, '7', Number.MAX_SAFE_INTEGER + 1])('rejects an invalid revision %s', async revision => {
      await expect(repository.updateAgentContext('conversation-id', { ...checkpoint, revision })).rejects.toMatchObject({ status: 400 });
      expect(conversation.update).not.toHaveBeenCalled();
    });

    it('preserves standalone legacy writes and permits only an empty first greeting before a pending tracked turn', async () => {
      queryRaw.mockResolvedValue([{ id: 'conversation-id', userId: 'owner-id', role: 'USER', status: 'active', agentContext: null }]);
      message.findFirst.mockResolvedValue(null);
      await repository.updateAgentContext('conversation-id', { requirements: { goal: 'Legacy context' } });
      message.findFirst.mockResolvedValue({ id: requestId, role: 'user', options: {
        responseState: { attempt: 1, status: 'pending', updatedAt: new Date(0).toISOString() },
      } });
      const greeting = { version: 1, revision: 1, request_id: null, attempt: null, ready: false,
        user_history: [], messages: [{ role: 'assistant', content: 'Что проверяем?' }], requirements: {} };
      await repository.updateAgentContext('conversation-id', greeting);
      for (const context of [{ ...greeting, ready: true }, { ...greeting, user_history: [{ kind: 'text', label: 'Old user' }] },
        { ...greeting, generation_job_id: 'job' }, { ...greeting, messages: [{ role: 'tool', content: 'Old tool' }] }]) {
        await expect(repository.updateAgentContext('conversation-id', context)).rejects.toMatchObject({ status: 409 });
      }
      expect(conversation.update).toHaveBeenCalledTimes(2);
    });
  });

  it('uses the same owner filter for the page and its total', async () => {
    const rows = [{ id: 'conversation-id', userId: 'owner-id' }];
    conversation.findMany.mockResolvedValue(rows);
    conversation.count.mockResolvedValue(1);

    await expect(
      repository.findAll({ page: 3, limit: 10 }, 'owner-id')
    ).resolves.toEqual({ data: rows.map((row) => ({ ...row, generationStatus: 'none', productionStatus: 'none' })), total: 1 });

    expect(conversation.findMany).toHaveBeenCalledWith({
      where: { isDeleted: false, userId: 'owner-id' },
      orderBy: [{ pinnedDate: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }, { id: 'desc' }],
      skip: 20,
      take: 10,
    });
    expect(conversation.count).toHaveBeenCalledWith({
      where: { isDeleted: false, userId: 'owner-id' },
    });
  });

  it('loads the next history page without repeating pins or archived chats', async () => {
    conversation.findMany
      .mockResolvedValueOnce([{ id: 'history' }]);
    conversation.count.mockResolvedValue(41);

    await expect(repository.findSidebar(2, 'owner-id')).resolves.toEqual({
      pinned: [],
      data: [{ id: 'history', generationStatus: 'none', productionStatus: 'none' }],
      total: 41,
      pageSize: 20,
    });
    expect(conversation.findMany).toHaveBeenCalledTimes(1);
    expect(conversation.findMany).toHaveBeenCalledWith({
      where: { isDeleted: false, userId: 'owner-id', isArchived: false, pinnedDate: null },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      skip: 20,
      take: 20,
    });
    expect(conversation.count).toHaveBeenCalledWith({
      where: { isDeleted: false, userId: 'owner-id', isArchived: false, pinnedDate: null },
    });
  });

  it('returns every active pin with the first history page', async () => {
    conversation.findMany
      .mockResolvedValueOnce([{ id: 'history' }])
      .mockResolvedValueOnce([{ id: 'pin' }]);
    conversation.count.mockResolvedValue(21);
    await expect(repository.findSidebar(1, 'owner-id')).resolves.toEqual({
      pinned: [{ id: 'pin', generationStatus: 'none', productionStatus: 'none' }], data: [{ id: 'history', generationStatus: 'none', productionStatus: 'none' }], total: 21,
      pageSize: 20,
    });
    expect(conversation.findMany).toHaveBeenCalledWith({
      where: { isDeleted: false, userId: 'owner-id', isArchived: false, pinnedDate: { not: null } },
      orderBy: [{ pinnedDate: 'desc' }, { id: 'desc' }],
    });
  });

  it('paginates archived chats for the owner', async () => {
    conversation.findMany.mockResolvedValue([{ id: 'archive' }]);
    conversation.count.mockResolvedValue(25);
    await expect(repository.findArchived(2, 'owner-id')).resolves.toEqual({
      data: [{ id: 'archive', generationStatus: 'none', productionStatus: 'none' }], total: 25, pageSize: 20,
    });
    expect(conversation.findMany).toHaveBeenCalledWith({
      where: { isDeleted: false, userId: 'owner-id', isArchived: true },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      skip: 20,
      take: 20,
    });
    expect(conversation.count).toHaveBeenCalledWith({ where: { isDeleted: false, userId: 'owner-id', isArchived: true } });
  });

  it('loads generation states for pins and history in one batch', async () => {
    conversation.findMany.mockResolvedValueOnce([{ id: 'history' }]).mockResolvedValueOnce([{ id: 'pin' }]);
    conversation.count.mockResolvedValue(1);
    queryRaw.mockResolvedValue([
      { id: 'history', generationStatus: 'running', productionStatus: 'none' },
      { id: 'pin', generationStatus: 'succeeded', productionStatus: 'cancelled' },
    ]);
    expect(await repository.findSidebar(1, 'owner-id')).toMatchObject({
      pinned: [{ id: 'pin', generationStatus: 'succeeded', productionStatus: 'cancelled' }],
      data: [{ id: 'history', generationStatus: 'running', productionStatus: 'none' }],
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const [sql, ids] = queryRaw.mock.calls[0];
    expect(sql.join('')).toContain('WHEN i.status = \'accepted\' THEN \'queued\'');
    expect(sql.join('')).toContain('p.creator_job_id = i.id');
    expect(ids).toEqual(['pin', 'history']);
  });

  it('queries conversation details by both id and owner', async () => {
    conversation.findFirst.mockResolvedValue(null);

    await expect(
      repository.findByIdWithMessages('conversation-id', 'owner-id')
    ).resolves.toBeNull();

    expect(conversation.findFirst).toHaveBeenCalledWith({
      where: { id: 'conversation-id', userId: 'owner-id', isDeleted: false },
      include: conversationFullInclude,
    });
  });

  it('queries a conversation by both id and owner', async () => {
    conversation.findFirst.mockResolvedValue(null);

    await repository.findById('conversation-id', 'owner-id');

    expect(conversation.findFirst).toHaveBeenCalledWith({
      where: { id: 'conversation-id', userId: 'owner-id', isDeleted: false },
    });
  });

  it('rejects a missing owner ID before querying conversations', async () => {
    const missingOwner = undefined as unknown as string;

    await expect(repository.findAll({ page: 1, limit: 20 }, missingOwner))
      .rejects.toThrow('Conversation owner ID is required');
    await expect(repository.findById('conversation-id', missingOwner))
      .rejects.toThrow('Conversation owner ID is required');
    await expect(repository.findByIdWithMessages('conversation-id', missingOwner))
      .rejects.toThrow('Conversation owner ID is required');

    expect(conversation.findMany).not.toHaveBeenCalled();
    expect(conversation.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    ['omitted', undefined],
    ['null', null],
  ])('stores %s message options as database JSON null', async (_label, options) => {
    message.create.mockResolvedValue({ id: 'message-id' });

    await repository.createMessage({
      conversationId: 'conversation-id',
      role: MessageRole.agent,
      kind: MessageKind.question,
      content: 'Choose one',
      options,
    });

    expect(message.create).toHaveBeenCalledWith({
      data: {
        conversationId: 'conversation-id',
        role: MessageRole.agent,
        kind: MessageKind.question,
        content: 'Choose one',
        optionId: null,
        options: Prisma.JsonNull,
        interviewState: Prisma.DbNull,
      },
    });
  });

  it('preserves message options and an explicit selected option', async () => {
    const options = [{ id: 'a', label: 'Option A' }];
    message.create.mockResolvedValue({ id: 'message-id' });

    await repository.createMessage({
      conversationId: 'conversation-id',
      role: MessageRole.user,
      kind: MessageKind.option,
      content: 'Option A',
      optionId: 'a',
      options,
    });

    expect(message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ optionId: 'a', options }),
    });
  });

  it('updates status by conversation id', async () => {
    conversation.update.mockResolvedValue({ id: 'conversation-id' });

    await repository.updateStatus(
      'conversation-id',
      ConversationStatus.completed
    );

    expect(conversation.update).toHaveBeenCalledWith({
      where: { id: 'conversation-id' },
      data: { status: ConversationStatus.completed },
    });
  });

  it('atomically completes a conversation and records selection once', async () => {
    conversation.updateMany.mockResolvedValue({ count: 1 });
    message.create.mockResolvedValue({ id: 'message-id' });

    await expect(
      repository.completeWithRecommendation('conversation-id', 'benchmark-id')
    ).resolves.toBe(true);

    expect(conversation.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'conversation-id',
        status: { not: ConversationStatus.completed },
      },
      data: { status: ConversationStatus.completed },
    });
    expect(message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        conversationId: 'conversation-id',
        kind: 'recommendation_selected',
        content: 'benchmark-id',
      }),
    });
  });

  it('does not duplicate selection after the conversation is completed', async () => {
    conversation.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      repository.completeWithRecommendation('conversation-id', 'benchmark-id')
    ).resolves.toBe(false);

    expect(message.create).not.toHaveBeenCalled();
  });

  it('atomically claims benchmark creation and records one rejection', async () => {
    conversation.updateMany.mockResolvedValue({ count: 1 });
    message.create.mockResolvedValue({ id: 'message-id' });

    await expect(
      repository.beginBenchmarkCreation(
        'conversation-id',
        null,
        'benchmark-id'
      )
    ).resolves.toBe(true);

    expect(conversation.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'conversation-id',
        intent: null,
        status: { not: ConversationStatus.completed },
      },
      data: {
        intent: 'create_new',
        status: ConversationStatus.active,
      },
    });
    expect(message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: 'recommendation_rejected',
        content: 'benchmark-id',
      }),
    });
  });

  it('freezes completed DEMO status, intent, selections and title while preserving pins', async () => {
    queryRaw.mockResolvedValue([{ id: 'conversation-id', userId: 'owner-id', role: 'DEMO', status: 'completed', agentContext: null }]);
    conversation.findFirst.mockResolvedValue({ id: 'conversation-id', userId: 'owner-id' });
    await expect(repository.updateStatus('conversation-id', ConversationStatus.active)).rejects.toMatchObject({ status: 409 });
    await expect(repository.updateIntent('conversation-id', null)).rejects.toMatchObject({ status: 409 });
    await expect(repository.completeWithRecommendation('conversation-id', 'test')).rejects.toMatchObject({ status: 409 });
    await expect(repository.beginBenchmarkCreation('conversation-id', null)).rejects.toMatchObject({ status: 409 });
    await expect(repository.update('conversation-id', 'owner-id', { title: 'Changed' })).rejects.toMatchObject({ status: 409 });
    expect(conversation.update).not.toHaveBeenCalled();
    await repository.update('conversation-id', 'owner-id', { pinnedDate: new Date(0) });
    expect(conversation.update).toHaveBeenCalledWith({ where: { id: 'conversation-id' }, data: { pinnedDate: new Date(0) } });
  });

  it('soft deletes only an owned row, revokes active jobs, and does not touch retained messages', async () => {
    queryRaw.mockResolvedValueOnce([{ isDeleted: false }]);
    await repository.softDelete('conversation-id', 'owner-id');
    expect(queryRaw.mock.calls[0].slice(1)).toEqual(['conversation-id', 'owner-id']);
    expect(conversation.update).toHaveBeenCalledWith({
      where: { id: 'conversation-id' }, data: { isDeleted: true, deletedAt: expect.any(Date) },
    });
    expect(executeRaw).toHaveBeenCalledTimes(2);
    expect(message.create).not.toHaveBeenCalled();
    queryRaw.mockResolvedValueOnce([{ isDeleted: true }]);
    await repository.softDelete('conversation-id', 'owner-id');
    expect(conversation.update).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(2);
    queryRaw.mockResolvedValueOnce([]);
    await expect(repository.softDelete('conversation-id', 'foreign')).rejects.toMatchObject({ status: 404 });
  });
});
