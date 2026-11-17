import { NotFoundException } from '@nestjs/common';
import { BenchmarkRemoteWriteService } from '@/benchmark-service/integration/benchmark-remote-write.service';
import { CatalogTestProjectionQueryService } from '@/catalog/projection/catalog-test-projection-query.service';
import { SettingsAggregateService } from '@/catalog/settings/settings-aggregate.service';
import { BenchmarkTestReadScope } from '../benchmark-test-read-scope';
import { BenchmarkTestService } from '../benchmark-test.service';

describe('BenchmarkTestService', () => {
  const projection = {
    findAll: jest.fn(),
    findById: jest.fn(),
    getPublishedStringFilterOptions: jest.fn(),
  };
  const remoteWrites = {
    createTest: jest.fn(),
    updateTest: jest.fn(),
    restoreTest: jest.fn(),
    deleteTest: jest.fn(),
  };
  const settings = { getAll: jest.fn() };
  const service = new BenchmarkTestService(
    projection as unknown as CatalogTestProjectionQueryService,
    remoteWrites as unknown as BenchmarkRemoteWriteService,
    settings as unknown as SettingsAggregateService
  );

  beforeEach(() => jest.clearAllMocks());

  it('uses separate public and management projection scopes', async () => {
    const page = { data: [{ id: 'test-id' }], total: 1 };
    projection.findAll.mockResolvedValue(page);

    await expect(
      service.findAllBenchmark({ page: 1, limit: 20 })
    ).resolves.toBe(page);
    await expect(
      service.findAllForManagement({ page: 1, limit: 20 })
    ).resolves.toBe(page);
    expect(projection.findAll).toHaveBeenNthCalledWith(
      1,
      { page: 1, limit: 20 },
      BenchmarkTestReadScope.Public
    );
    expect(projection.findAll).toHaveBeenNthCalledWith(
      2,
      { page: 1, limit: 20 },
      BenchmarkTestReadScope.Management
    );
  });

  it('keeps public and management not-found behavior', async () => {
    projection.findById.mockResolvedValue(null);
    await expect(
      service.findPublishedBenchmarkById('missing')
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.findBenchmarkById('missing')).rejects.toBeInstanceOf(
      NotFoundException
    );
  });

  it('normalizes set-like fields before sending Kafka commands', async () => {
    const receipt = { status: 'queued', operationId: 'operation-id' };
    remoteWrites.createTest.mockResolvedValue(receipt);
    remoteWrites.updateTest.mockResolvedValue(receipt);

    await service.createBenchmark({
      suiteId: '11111111-1111-4111-8111-111111111111',
      name: 'Тест',
      nameEn: 'Test',
      description: 'Description',
      metrics: [' accuracy ', '', 'accuracy', ' f1 '],
      domainIds: ['domain-a', 'domain-a'],
    });
    await service.updateBenchmarkById('test-id', {
      skills: ['math', 'math'],
    });

    expect(remoteWrites.createTest).toHaveBeenCalledWith(
      expect.objectContaining({
        metrics: ['accuracy', 'f1'],
        domainIds: ['domain-a'],
      }),
      undefined
    );
    expect(remoteWrites.updateTest).toHaveBeenCalledWith(
      'test-id',
      expect.objectContaining({ skills: ['math'] })
    );
  });

  it('merges taxonomy dictionaries with projected string filters', async () => {
    settings.getAll.mockResolvedValue({
      taxonomy: { macroGroups: [], subGroups: [], abilityTaxons: [] },
      parameters: {
        taskTypes: [],
        modalities: [],
        languages: [],
        difficulties: [],
        capabilities: [],
      },
      domains: { domains: [], subdomains: [] },
    });
    projection.getPublishedStringFilterOptions.mockResolvedValue({
      skills: ['reasoning'],
      abilityTags: ['math'],
    });

    await expect(service.getFilterOptions()).resolves.toMatchObject({
      skills: ['reasoning'],
      abilityTags: ['math'],
    });
  });

  it('canonicalizes only UUID references for create and update, including mixed-case duplicates', async () => {
    const id = 'abcdef01-abcd-4abc-8abc-abcdefabcdef';
    const upper = id.toUpperCase();
    const fields = { suiteId: upper, macroGroupId: upper, taskTypeId: upper, languageId: upper, difficultyId: upper,
      subGroupIds: [upper, id], abilityTaxonIds: [upper, id], domainIds: [upper, id], subdomainIds: [upper, id],
      modalityIds: [upper, id], capabilityIds: [upper, id], skills: ['Case Sensitive'], abilityTags: ['Custom Tag'], metrics: ['Custom Metric'] };
    await service.createBenchmark({ ...fields, name: 'Test', nameEn: 'Test', description: 'Description' });
    await service.updateBenchmarkById('test-id', fields);
    const expected = { suiteId: id, macroGroupId: id, taskTypeId: id, languageId: id, difficultyId: id,
      subGroupIds: [id], abilityTaxonIds: [id], domainIds: [id], subdomainIds: [id], modalityIds: [id], capabilityIds: [id],
      skills: ['Case Sensitive'], abilityTags: ['Custom Tag'], metrics: ['Custom Metric'] };
    expect(remoteWrites.createTest).toHaveBeenLastCalledWith(expect.objectContaining(expected), undefined);
    expect(remoteWrites.updateTest).toHaveBeenLastCalledWith('test-id', expect.objectContaining(expected));
    await service.updateBenchmarkById('test-id', { macroGroupId: null, difficultyId: null });
    expect(remoteWrites.updateTest).toHaveBeenLastCalledWith('test-id', expect.objectContaining({ macroGroupId: null, difficultyId: null }));
  });

  it('resolves Russian and English names to the same UUIDs and removes import aliases', async () => {
    settings.getAll.mockResolvedValue({ taxonomy: {
      macroGroups: [{ id: 'macro-id', name: 'Text Foundational Capabilities', nameEn: 'Text Foundational Capabilities' }],
      subGroups: [{ id: 'sub-id', name: 'Knowledge & Comprehension', nameEn: 'Knowledge & Comprehension', macroGroupId: 'macro-id' }],
      abilityTaxons: [{ id: 'taxon-id', name: 'Code review', nameEn: 'Code review' }],
    } });
    for (const macroGroup of ['Text Foundational Capabilities', 'Базовые текстовые способности']) {
      await service.updateBenchmarkById('test-id', {
        macroGroup,
        subGroups: ['Знания и понимание'],
        abilityTaxons: ['Ревью кода'],
        abilityTags: ['Анализировать юридические положения и обязательства'],
      });
      expect(remoteWrites.updateTest).toHaveBeenLastCalledWith('test-id', expect.objectContaining({
        macroGroupId: 'macro-id', subGroupIds: ['sub-id'], abilityTaxonIds: ['taxon-id'],
        abilityTags: ['Analyze legal clauses and obligations'],
      }));
      const body = remoteWrites.updateTest.mock.calls.at(-1)![1];
      expect(body).not.toHaveProperty('macroGroup');
      expect(body).not.toHaveProperty('subGroups');
      expect(body).not.toHaveProperty('abilityTaxons');
    }
  });

  it('rejects unknown, conflicting and wrong-parent names before queueing a write', async () => {
    settings.getAll.mockResolvedValue({ taxonomy: {
      macroGroups: [{ id: 'a', name: 'Text Foundational Capabilities', nameEn: 'Text Foundational Capabilities' }],
      subGroups: [{ id: 'sub', name: 'Knowledge & Comprehension', nameEn: 'Knowledge & Comprehension', macroGroupId: 'other' }],
      abilityTaxons: [],
    } });
    await expect(service.updateBenchmarkById('test', { macroGroup: 'missing' })).rejects.toThrow('Unknown or ambiguous');
    await expect(service.updateBenchmarkById('test', { macroGroup: 'Базовые текстовые способности', macroGroupId: 'different' })).rejects.toThrow('Conflicting');
    await expect(service.updateBenchmarkById('test', { macroGroupId: 'a', subGroups: ['Знания и понимание'] })).rejects.toThrow('Unknown or ambiguous');
    expect(remoteWrites.updateTest).not.toHaveBeenCalled();
  });

  it('uses current macro group for a subgroup-only patch and can clear arrays', async () => {
    projection.findById.mockResolvedValue({ macroGroup: { id: 'parent' } });
    settings.getAll.mockResolvedValue({ taxonomy: {
      macroGroups: [], abilityTaxons: [], subGroups: [
        { id: 'sub', name: 'Knowledge & Comprehension', nameEn: 'Knowledge & Comprehension', macroGroupId: 'parent' },
      ],
    } });
    await service.updateBenchmarkById('test', { subGroups: ['Знания и понимание'] });
    expect(remoteWrites.updateTest).toHaveBeenLastCalledWith('test', expect.objectContaining({ subGroupIds: ['sub'] }));
    await service.updateBenchmarkById('test', { subGroups: [], abilityTaxons: [], macroGroup: null });
    expect(remoteWrites.updateTest).toHaveBeenLastCalledWith('test', expect.objectContaining({ subGroupIds: [], abilityTaxonIds: [], macroGroupId: null }));
  });

  it('does not silently select the approved UUID when a custom row has the same displayed label', async () => {
    settings.getAll.mockResolvedValue({ taxonomy: {
      macroGroups: [
        { id: 'approved', name: 'Text Foundational Capabilities', nameEn: 'Text Foundational Capabilities' },
        { id: 'custom', name: 'Базовые текстовые способности', nameEn: 'Custom editorial macro' },
      ], subGroups: [], abilityTaxons: [],
    } });
    await expect(service.updateBenchmarkById('test', { macroGroup: 'Базовые текстовые способности' })).rejects.toThrow('Unknown or ambiguous');
    expect(remoteWrites.updateTest).not.toHaveBeenCalled();
    await service.updateBenchmarkById('test', { macroGroup: 'Custom editorial macro' });
    expect(remoteWrites.updateTest).toHaveBeenLastCalledWith('test', expect.objectContaining({ macroGroupId: 'custom' }));
  });
});
