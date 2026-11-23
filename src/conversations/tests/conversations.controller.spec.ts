import { Role } from '@/common/enums/role.enum';
import { ConversationsController } from '../conversations.controller';
import type { ConversationsService } from '../conversations.service';

describe('Public conversation context isolation', () => {
  const user = { id: 'owner', username: 'owner', role: Role.User };
  const hidden = { messages: [{ role: 'tool', content: 'internal search results' }] };
  const record = { id: 'conversation', userId: user.id, agentContext: hidden };
  const findAll = jest.fn();
  const findByIdWithMessages = jest.fn();
  const controller = new ConversationsController({ findAll, findByIdWithMessages } as unknown as ConversationsService);

  beforeEach(() => jest.clearAllMocks());

  it('omits internal model context from list responses while preserving owner scope', async () => {
    findAll.mockResolvedValue({ data: [record], total: 1 });
    const query = { page: 1, limit: 20 };
    const response = await controller.findAll(query, user);
    expect(findAll).toHaveBeenCalledWith(query, user);
    expect(response).toEqual({ data: [{ id: 'conversation', userId: user.id }], total: 1 });
  });

  it('omits internal model context from detail responses while preserving owner scope', async () => {
    findByIdWithMessages.mockResolvedValue({ ...record, messages: [] });
    expect(await controller.findById(record.id, user)).toEqual({
      id: record.id, userId: user.id, messages: [], readOnly: false, specification: {},
    });
    expect(findByIdWithMessages).toHaveBeenCalledWith(record.id, user);
  });

  it('presents the saved benchmark name in lists and detail without changing a custom chat title', async () => {
    const automatic = { ...record, title: null, agentContext: { ...hidden, benchmark_name: 'Налоговый тест' } };
    const renamed = { ...automatic, id: 'renamed', title: 'Рабочее обсуждение' };
    findAll.mockResolvedValue({ data: [automatic, renamed], total: 2 });
    expect((await controller.findAll({ page: 1, limit: 20 }, user)).data).toEqual([
      { id: record.id, userId: user.id, title: 'Налоговый тест' },
      { id: 'renamed', userId: user.id, title: 'Рабочее обсуждение' },
    ]);
    findByIdWithMessages.mockResolvedValue({ ...automatic, messages: [] });
    expect(await controller.findById(record.id, user)).toMatchObject({ title: 'Налоговый тест', specification: { name: 'Налоговый тест' } });
  });

  it.each([{}, { demo_import: { kind: 'demo_import' } }])('preserves an explicitly saved default-looking title in manual or imported history %j', origin => {
    const saved = { ...record, title: 'Новый бенчмарк', agentContext: { ...origin, benchmark_name: 'Налоговый тест' } };
    findAll.mockResolvedValue({ data: [saved], total: 1 });
    findByIdWithMessages.mockResolvedValue({ ...saved, messages: [] });
    return Promise.all([
      expect(controller.findAll({ page: 1, limit: 20 }, user)).resolves.toMatchObject({ data: [{ title: 'Новый бенчмарк' }] }),
      expect(controller.findById(record.id, user)).resolves.toMatchObject({ title: 'Новый бенчмарк', specification: { name: 'Налоговый тест' } }),
    ]);
  });

  it.each([Role.SuperUser, Role.User, Role.Demo])('marks constructed history read-only for owner role %s', async (role) => {
    findByIdWithMessages.mockResolvedValue({ ...record, status: 'completed', messages: [], agentContext: {
      ...hidden, demo_import: { kind: 'demo_import', source: 'demo_constructor' },
    } });
    const detail = await controller.findById(record.id, { ...user, role });
    expect(detail.readOnly).toBe(true);
    expect(detail).not.toHaveProperty('agentContext');
    expect(JSON.stringify(detail)).not.toContain('demo_import');
  });

  it('keeps ordinary completed history continuable but freezes finished DEMO and improvement history', async () => {
    findByIdWithMessages.mockResolvedValue({ ...record, status: 'completed', messages: [] });
    expect((await controller.findById(record.id, user)).readOnly).toBe(false);
    expect((await controller.findById(record.id, { ...user, role: Role.Demo })).readOnly).toBe(true);
    findByIdWithMessages.mockResolvedValue({ ...record, status: 'completed', messages: [], improvementSource: {} });
    expect((await controller.findById(record.id, user)).readOnly).toBe(true);
  });

  it('offers contacts only to the DEMO owner of a completed constructed specification without unfreezing it', async () => {
    findByIdWithMessages.mockResolvedValue({ ...record, status: 'completed', messages: [], agentContext: {
      demo_import: { kind: 'demo_import', source: 'demo_constructor' }, requirements: {
        goal: 'Evaluate support', scope: 'Email', output_format: 'Instruction', language: 'Russian', evaluation: 'Accuracy', task_count: '2',
      },
    } });
    const detail = await controller.findById(record.id, { ...user, role: Role.Demo });
    expect(detail).toMatchObject({ readOnly: true, contactRequestAvailable: true });
    expect(detail).not.toHaveProperty('agentContext');
    for (const role of [Role.User, Role.Admin, Role.SuperUser]) {
      expect(await controller.findById(record.id, { ...user, role })).not.toHaveProperty('contactRequestAvailable');
    }
    findByIdWithMessages.mockResolvedValue({ ...record, status: 'completed', messages: [] });
    expect(await controller.findById(record.id, { ...user, role: Role.Demo })).not.toHaveProperty('contactRequestAvailable');
  });

  it('projects only the seven public specification fields from model context', async () => {
    findByIdWithMessages.mockResolvedValue({ ...record, title: 'Chat title', messages: [], agentContext: {
      ...hidden,
      requirements: {
        goal: '  Проверить знания  ', scope: ' Налоги ', language: ' русский ', evaluation: ' Доля правильных ответов ',
        output_format: ' Один из четырёх вариантов ', input_format: 'internal input', difficulty: 'internal difficulty',
        task_count: '10', extra: 'internal extra',
      },
      benchmark_name: ' Налоговый тест ', creation_requested: true, generation_job_id: 'internal job',
      brief: { secret: 'internal brief' }, tool_calls: ['internal tools'],
    } });
    expect(await controller.findById(record.id, user)).toEqual({
      id: record.id, userId: user.id, title: 'Chat title', messages: [], readOnly: false,
      specification: {
        goal: 'Проверить знания', domain: 'Налоги', language: 'русский', metric: 'Доля правильных ответов',
        taskFormat: 'Один из четырёх вариантов', name: 'Налоговый тест', scenario: 'create',
      },
    });
  });

  it.each([undefined, null, [], 'context', 1, true])('returns an empty specification for invalid context %j', async (agentContext) => {
    findByIdWithMessages.mockResolvedValue({ ...record, agentContext, title: 'Not a benchmark name', messages: [] });
    const response = await controller.findById(record.id, user);
    expect(response.specification).toEqual({});
    expect(response).not.toHaveProperty('agentContext');
  });

  it.each([undefined, null, [], 'requirements', 1])('ignores invalid requirements %j', async (requirements) => {
    findByIdWithMessages.mockResolvedValue({ ...record, messages: [], agentContext: { requirements } });
    expect((await controller.findById(record.id, user)).specification).toEqual({});
  });

  it('ignores blank, nested and non-string values without parsing chat text or title', async () => {
    findByIdWithMessages.mockResolvedValue({ ...record, title: 'Название из заголовка', messages: [
      { content: '**Язык:** русский\n**Название:** Не извлекать из Markdown' },
    ], agentContext: {
      requirements: { goal: ' \n ', scope: { name: 'Домен' }, language: ['русский'], evaluation: 1, output_format: false },
      benchmark_name: { name: 'Название' }, creation_requested: 'true',
    } });
    expect((await controller.findById(record.id, user)).specification).toEqual({});
  });

  it('returns partial fields and does not infer a scenario from intent alone', async () => {
    findByIdWithMessages.mockResolvedValue({ ...record, intent: 'create_new', messages: [], agentContext: {
      requirements: { language: ' русский ' }, creation_requested: false,
    } });
    expect((await controller.findById(record.id, user)).specification).toEqual({ language: 'русский' });
  });
});
