import { randomUUID } from 'node:crypto';
import { BenchmarkTestReadScope } from '@/catalog/benchmark-test/benchmark-test-read-scope';
import { BenchmarkType } from '@/catalog/benchmark-test/types';
import { CatalogTestProjectionQueryService } from '@/catalog/projection/catalog-test-projection-query.service';
import { PrismaService } from '@/prisma/prisma.service';
import { ConversationImprovementService } from '../conversation-improvement.service';
import { presentConversationSpecification } from '../conversation-specification';
import { presentSourceTest, sourceRequirements } from '../improvement-source';

const test = { id: 'source', name: 'Source', description: 'Проверка возвратов', taskDescription: 'Ответы поддержки',
  domains: [{ name: 'Поддержка' }], language: { name: 'Русский' }, difficulty: { name: 'Сложный' },
  metrics: ['Accuracy'], examples: [{ input: 'Вопрос', output: 'Ответ' }], references: [], links: [], sizeInSamples: 10000,
} as unknown as BenchmarkType;

describe('Server-owned improvement source', () => {
  function setup() {
    const conversation = { findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(async ({ data }) => data) };
    const catalogTestProjection = { findUnique: jest.fn().mockResolvedValue({
      aggregateVersion: 7, deletedAt: null, snapshot: { id: test.id, specification: { instructions: 'Source instruction' } },
    }) };
    const catalog = { findById: jest.fn().mockResolvedValue(test) };
    const service = new ConversationImprovementService({ conversation, catalogTestProjection } as unknown as PrismaService,
      catalog as unknown as CatalogTestProjectionQueryService);
    return { conversation, catalogTestProjection, catalog, service };
  }

  it('loads only a visible individual Test, captures context and does not modify the source', async () => {
    const h = setup();
    const original = JSON.stringify(test);
    const id = randomUUID();
    const created = await h.service.create('owner', test.id, id);
    expect(h.catalog.findById).toHaveBeenCalledWith(test.id, BenchmarkTestReadScope.Public);
    expect(created).toMatchObject({ id, userId: 'owner', title: 'Улучшение Source', intent: 'create_new', improvementSource: {
      testId: 'source', revision: 7, specification: { language: 'Русский', evaluation: 'Accuracy' }, examples: test.examples,
    } });
    expect(JSON.stringify(test)).toBe(original);
    const source = h.conversation.create.mock.calls[0][0].data.improvementSource;
    expect(source.specification.task_count).toBeUndefined();
    expect(presentSourceTest(source)).toEqual({ testId: 'source', name: 'Source', revision: 7 });
    expect(presentConversationSpecification(null, source)).toMatchObject({ scenario: 'modify', base: 'Source',
      goal: 'Ответы поддержки', language: 'Русский' });
    expect(presentConversationSpecification({ requirements: {}, benchmark_name: null }, source)).toEqual({ scenario: 'modify', base: 'Source', name: 'Новый бенчмарк' });
  });

  it('reuses an owned request across retries even if the source was subsequently removed', async () => {
    const h = setup();
    const previous = { id: randomUUID(), userId: 'owner', isDeleted: false, improvementSource: {
      testId: 'source', name: 'Source', revision: 7, specification: {}, examples: [],
    } };
    h.conversation.findUnique.mockResolvedValueOnce(previous);
    expect(await h.service.create('owner', 'source', previous.id)).toBe(previous);
    expect(h.catalog.findById).not.toHaveBeenCalled();
    expect(h.conversation.create).not.toHaveBeenCalled();
  });

  it.each([
    [{ userId: 'foreign', isDeleted: false }, 404],
    [{ userId: 'owner', isDeleted: true }, 404],
    [{ userId: 'owner', isDeleted: false, improvementSource: null }, 409],
  ])('rejects reused IDs without exposing another owner or reopening deleted chats', async (record, status) => {
    const h = setup();
    h.conversation.findUnique.mockResolvedValueOnce(record);
    await expect(h.service.create('owner', 'source', randomUUID())).rejects.toMatchObject({ status });
    expect(h.conversation.create).not.toHaveBeenCalled();
  });

  it('rejects unavailable sources, concurrent source revisions and oversized material before creating a chat', async () => {
    const h = setup();
    h.catalog.findById.mockResolvedValueOnce(null);
    await expect(h.service.create('owner', 'source', randomUUID())).rejects.toMatchObject({ status: 404 });
    h.catalogTestProjection.findUnique.mockResolvedValueOnce({ aggregateVersion: 7 })
      .mockResolvedValueOnce({ aggregateVersion: 8 });
    await expect(h.service.create('owner', 'source', randomUUID())).rejects.toMatchObject({ status: 409 });
    h.catalog.findById.mockResolvedValueOnce({ ...test, description: 'x'.repeat(210000) });
    await expect(h.service.create('owner', 'source', randomUUID())).rejects.toMatchObject({ status: 413 });
    expect(h.conversation.create).not.toHaveBeenCalled();
  });

  it('keeps missing format and target count unknown rather than inferring them from examples/source size', () => {
    expect(sourceRequirements(test)).not.toHaveProperty('input_format');
    expect(sourceRequirements(test)).not.toHaveProperty('output_format');
    expect(sourceRequirements(test)).not.toHaveProperty('task_count');
  });
});
