import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BenchmarkTestRepository } from '@/catalog/benchmark-test/repository/benchmark-test.repository';
import { PrismaService } from '@/prisma/prisma.service';
import { CatalogSeedService } from '../catalog-seed.service';
import { bindingLabels, DICTIONARIES, readSeedBundle, SeedBundle } from '../seed-bundle';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const identity = (n: number, name: string, nameEn = name) => ({ id: uuid(n), name, nameEn, deletedAt: null as Date | null });
const source = { file: 'catalog.xlsx', sheet: 'Каталог', sha256: 'a'.repeat(64), catalogSha256: 'b'.repeat(64), manifestSha256: 'c'.repeat(64) };

function bundle(): SeedBundle {
  return {
    formatVersion: 1, source,
    benchmarks: [{ name: 'Suite', nameEn: 'Suite' }],
    benchmarkTests: [{
      excelRow: 4, benchmarkIndex: 0,
      body: { name: 'Тест', nameEn: 'Test', suiteId: null, description: 'нет описания', shortDescription: 'нет описания', confidenceScore: null, skills: ['Reasoning'], references: [{ title: 'Source', url: 'https://example.org/test' }] },
      lookupBindings: {
        difficultyId: { dictionary: 'difficulties', labels: ['advanced'], sourceLabels: ['advanced', 'diagnostic'], selection: { selectedLabel: 'advanced' }, many: false },
        languageId: { dictionary: 'languages', labels: ['Русский'], aliases: { Русский: ['Russian', 'ru'] }, many: false },
        subGroupIds: { dictionary: 'subGroups', labels: ['Reasoning'], many: true, requiresMappingApproval: true },
      },
    }],
  };
}

function database() {
  let sequence = 100;
  const suites: ReturnType<typeof identity>[] = [];
  const tests: (ReturnType<typeof identity> & { benchmarkId: string; body?: unknown })[] = [];
  const difficulty = [identity(10, 'advanced, diagnostic'), identity(11, 'advanced')];
  const languages = [identity(12, 'Russian')];
  const events: string[] = [];
  const delegate = (rows: ReturnType<typeof identity>[]) => ({
    findMany: jest.fn(async () => [...rows]),
    create: jest.fn(async ({ data }) => {
      const created = identity(sequence++, data.name, data.nameEn);
      rows.push(created);
      return created;
    }),
  });
  const tx = {
    $queryRaw: jest.fn(async (sql: TemplateStringsArray) => { events.push(sql.join('')); return []; }),
    benchmark: delegate(suites),
    benchmarkTest: { findMany: jest.fn(async () => [...tests]) },
    dictDifficulty: delegate(difficulty), dictLanguage: delegate(languages),
    dictMacroGroup: delegate([]), dictTaskType: delegate([]), dictAbilityTaxon: delegate([]),
    dictDomain: delegate([]), dictModality: delegate([]), dictCapability: delegate([]),
  };
  const prisma = { $transaction: jest.fn(async (fn) => fn(tx)) };
  const create = jest.fn(async (transaction, body) => {
    expect(transaction).toBe(tx);
    expect(events[0]).toContain('pg_advisory_xact_lock');
    const record = { ...identity(sequence++, body.name, body.nameEn), benchmarkId: body.suiteId, body: structuredClone(body) };
    tests.push(record);
    return record;
  });
  const service = new CatalogSeedService(
    prisma as unknown as PrismaService,
    { createBenchmarkInTransaction: create } as unknown as BenchmarkTestRepository
  );
  return { service, suites, tests, difficulty, languages, tx, prisma, create, events };
}

describe('deployment catalogue import', () => {
  it('validates all packaged rows against the real create DTO without a database', async () => {
    const seed = await readSeedBundle(JSON.parse(readFileSync(resolve('data/catalog-seed.json'), 'utf8')));
    expect(seed.benchmarkTests).toHaveLength(430);
    expect(seed.benchmarks).toHaveLength(114);
    expect(seed.benchmarkTests.map(row => row.excelRow)).toEqual(Array.from({ length: 430 }, (_, i) => i + 4));
  });

  it('imports every packaged row and resolves every approved binding; a repeat changes nothing', async () => {
    const seed = await readSeedBundle(JSON.parse(readFileSync(resolve('data/catalog-seed.json'), 'utf8')));
    const db = database();
    const first = await db.service.sync(seed);
    expect(first).toMatchObject({ sourceRows: 430, createdBenchmarks: 114, createdTests: 430, existingTests: 0 });
    for (const [i, record] of seed.benchmarkTests.entries()) {
      const body = db.create.mock.calls[i][1];
      expect(body.name).toBe(record.body.name);
      expect(body.description).toBe(record.body.description);
      expect(body.validationStatus).toBe('validation');
      for (const [field, spec] of Object.entries(DICTIONARIES)) {
        const binding = record.lookupBindings[field];
        if (!binding?.labels.length) continue;
        expect(spec.many ? body[field].length : Number(Boolean(body[field]))).toBe(binding.labels.length);
      }
    }
    const before = structuredClone(db.tests);
    expect(await db.service.sync(seed)).toMatchObject({ createdBenchmarks: 0, createdTests: 0, existingTests: 430 });
    expect(db.tests).toEqual(before);
  });

  it('creates missing parents/tests with selected dictionary UUIDs; the next deployment is a no-op', async () => {
    const db = database();
    const seed = await readSeedBundle(bundle());
    const first = await db.service.sync(seed);
    expect(first).toMatchObject({ createdBenchmarks: 1, createdTests: 1, existingTests: 0, createdDictionaryItems: 0 });
    expect(db.create.mock.calls[0][1]).toMatchObject({
      suiteId: db.suites[0].id, difficultyId: uuid(11), languageId: uuid(12),
      validationStatus: 'validation', description: 'нет описания', skills: ['Reasoning'],
      references: [{ title: 'Source', url: 'https://example.org/test' }],
    });
    expect(db.create.mock.calls[0][1].subGroupIds).toBeUndefined();
    expect(db.create.mock.calls[0][1].confidenceScore).toBeUndefined();
    const saved = structuredClone(db.tests);
    const second = await db.service.sync(seed);
    expect(second).toMatchObject({ createdBenchmarks: 0, createdTests: 0, existingTests: 1, createdDictionaryItems: 0 });
    expect(db.create).toHaveBeenCalledTimes(1);
    expect(db.tests).toEqual(saved);
    expect(db.prisma.$transaction.mock.calls[0][1]).toMatchObject({ timeout: 600_000 });
  });

  it('keeps existing content and status when nameEn matches despite a renamed Russian title', async () => {
    const db = database();
    db.suites.push(identity(1, 'suite'));
    db.tests.push({ ...identity(2, 'Редактированное название', 'test'), benchmarkId: uuid(1), body: { description: 'User edit', validationStatus: 'published' } });
    const before = structuredClone(db.tests);
    expect(await db.service.sync(bundle())).toMatchObject({ existingTests: 1, createdTests: 0 });
    expect(db.tests).toEqual(before);
    expect(db.create).not.toHaveBeenCalled();
    expect(db.tx.dictDifficulty.findMany).not.toHaveBeenCalled();
  });

  it('scopes test identities to the suite', async () => {
    const db = database();
    db.suites.push(identity(1, 'Other suite'));
    db.tests.push({ ...identity(2, 'Тест', 'Test'), benchmarkId: uuid(1) });
    expect(await db.service.sync(bundle())).toMatchObject({ createdTests: 1, existingTests: 0 });
  });

  it.each(['suite', 'test'])('does not restore deleted %s records', async (deleted) => {
    const db = database();
    db.suites.push(identity(1, 'Suite'));
    db.tests.push({ ...identity(2, 'Тест', 'Test'), benchmarkId: uuid(1) });
    ('suite' === deleted ? db.suites[0] : db.tests[0]).deletedAt = new Date('2026-01-01');
    expect(await db.service.sync(bundle())).toMatchObject({ skippedDeletedTests: 1, createdTests: 0 });
    expect(db.create).not.toHaveBeenCalled();
  });

  it('creates a missing dictionary entry once and reuses its returned UUID', async () => {
    const db = database();
    db.languages.length = 0;
    const seed = bundle();
    seed.benchmarkTests.push({ ...structuredClone(seed.benchmarkTests[0]), excelRow: 5, body: { ...seed.benchmarkTests[0].body, name: 'Second', nameEn: 'Second' } });
    expect(await db.service.sync(seed)).toMatchObject({ createdTests: 2, createdDictionaryItems: 1 });
    expect(db.tx.dictLanguage.create).toHaveBeenCalledTimes(1);
    expect(db.tx.dictLanguage.create.mock.calls[0][0].data).toEqual({ name: 'Русский', nameEn: 'Russian' });
    expect(db.create.mock.calls.map(call => call[1].languageId)).toEqual([db.languages[0].id, db.languages[0].id]);
  });

  it('fails on two conflicting identity matches instead of silently picking a test', async () => {
    const db = database();
    db.suites.push(identity(1, 'Suite'));
    db.tests.push({ ...identity(2, 'Тест', 'Another'), benchmarkId: uuid(1) }, { ...identity(3, 'Other', 'Test'), benchmarkId: uuid(1) });
    await expect(db.service.sync(bundle())).rejects.toThrow('Conflicting name/nameEn');
    expect(db.create).not.toHaveBeenCalled();
  });

  it('fails on deleted or ambiguous dictionary aliases', async () => {
    const db = database();
    db.languages[0].deletedAt = new Date();
    await expect(db.service.sync(bundle())).rejects.toThrow('Deleted languages');
    db.languages[0].deletedAt = null;
    db.languages.push(identity(13, 'Русский'));
    await expect(db.service.sync(bundle())).rejects.toThrow('Ambiguous languages');
  });

  it('propagates insertion failures to stop the deployment transaction', async () => {
    const db = database();
    db.create.mockRejectedValueOnce(new Error('write failed'));
    await expect(db.service.sync(bundle())).rejects.toThrow('write failed');
  });

  it('rejects incomplete selections and fabricated UUIDs during offline validation', async () => {
    const seed = bundle();
    seed.benchmarkTests[0].lookupBindings.difficultyId.labels = ['advanced', 'diagnostic'];
    await expect(readSeedBundle(seed)).rejects.toThrow('Select one');
    seed.benchmarkTests[0].lookupBindings.difficultyId.labels = ['advanced'];
    seed.benchmarkTests[0].body.suiteId = uuid(1);
    await expect(readSeedBundle(seed)).rejects.toThrow('not fixed UUID');
    expect(() => bindingLabels('difficultyId', { dictionary: 'difficulties', labels: ['frontier'], sourceLabels: ['advanced'], many: false })).toThrow('not in the source');
  });
});
