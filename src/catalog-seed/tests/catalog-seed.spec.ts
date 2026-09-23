import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BenchmarkTestRepository } from '@/catalog/benchmark-test/repository/benchmark-test.repository';
import { PrismaService } from '@/prisma/prisma.service';
import { CatalogSeedService } from '../catalog-seed.service';
import { bindingLabels, DICTIONARIES, readSeedBundle, SeedBundle } from '../seed-bundle';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const identity = (n: number, name: string, nameEn = name) => ({
  id: uuid(n), name, nameEn, deletedAt: null as Date | null,
});
const source = {
  file: 'catalog.xlsx', sheet: 'GigaMetrics x Каталог Q3', sha256: 'a'.repeat(64),
  catalogSha256: 'b'.repeat(64), manifestSha256: 'c'.repeat(64),
};

function bundle(): SeedBundle {
  return {
    formatVersion: 1, source: { ...source },
    benchmarks: [{ name: 'Suite', nameEn: 'Suite' }],
    benchmarkTests: [{
      excelRow: 4, benchmarkIndex: 0,
      body: {
        name: 'Тест', nameEn: 'Test', suiteId: null, description: 'нет описания',
        shortDescription: 'нет описания', confidenceScore: null, skills: ['Reasoning'],
        references: [{ title: 'Source', url: 'https://example.org/test' }],
      },
      lookupBindings: {
        difficultyId: {
          dictionary: 'difficulties', labels: ['advanced'],
          sourceLabels: ['advanced', 'diagnostic'],
          selection: { selectedLabel: 'advanced' }, many: false,
        },
        languageId: {
          dictionary: 'languages', labels: ['Русский'],
          aliases: { Русский: ['Russian', 'ru'] }, many: false,
        },
        subGroupIds: {
          dictionary: 'subGroups', labels: ['Reasoning'], many: true,
          requiresMappingApproval: true,
        },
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
  const otherDictionaries: Record<string, ReturnType<typeof identity>[]> = {
    dictMacroGroup: [], dictTaskType: [], dictAbilityTaxon: [],
    dictDomain: [], dictModality: [], dictCapability: [],
  };
  const marker: { current: Record<string, unknown> | null } = { current: null };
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
    catalogSeedState: {
      findUnique: jest.fn(async () => marker.current),
      upsert: jest.fn(async ({ create }) => {
        events.push('marker-upsert');
        marker.current = structuredClone(create);
        return marker.current;
      }),
    },
    benchmark: {
      ...delegate(suites),
      deleteMany: jest.fn(async () => {
        events.push('delete-old-catalog');
        const count = suites.length;
        suites.length = 0;
        tests.length = 0; // The production FK cascades from benchmarks to tests.
        return { count };
      }),
    },
    benchmarkTest: { count: jest.fn(async () => tests.length) },
    dictDifficulty: delegate(difficulty), dictLanguage: delegate(languages),
    ...Object.fromEntries(Object.entries(otherDictionaries).map(([name, rows]) => [name, delegate(rows)])),
  };
  const prisma = {
    $transaction: jest.fn(async (fn) => {
      const before = {
        suites: structuredClone(suites), tests: structuredClone(tests),
        difficulty: structuredClone(difficulty), languages: structuredClone(languages),
        others: structuredClone(otherDictionaries), marker: structuredClone(marker.current),
      };
      try {
        return await fn(tx);
      } catch (error) {
        suites.splice(0, suites.length, ...before.suites);
        tests.splice(0, tests.length, ...before.tests);
        difficulty.splice(0, difficulty.length, ...before.difficulty);
        languages.splice(0, languages.length, ...before.languages);
        for (const [name, rows] of Object.entries(before.others)) {
          otherDictionaries[name].splice(0, otherDictionaries[name].length, ...rows);
        }
        marker.current = before.marker;
        throw error;
      }
    }),
  };
  const create = jest.fn(async (transaction, body) => {
    expect(transaction).toBe(tx);
    expect(events[0]).toContain('pg_advisory_xact_lock');
    const record = {
      ...identity(sequence++, body.name, body.nameEn), benchmarkId: body.suiteId,
      body: structuredClone(body),
    };
    tests.push(record);
    return record;
  });
  const service = new CatalogSeedService(
    prisma as unknown as PrismaService,
    { createBenchmarkInTransaction: create } as unknown as BenchmarkTestRepository
  );
  return { service, suites, tests, difficulty, languages, marker, tx, prisma, create, events };
}

describe('deployment catalogue replacement', () => {
  it('validates the packaged catalogue against the real create DTO', async () => {
    const seed = await readSeedBundle(JSON.parse(readFileSync(resolve('data/catalog-seed.json'), 'utf8')));
    expect(seed.benchmarks.length).toBeGreaterThan(0);
    expect(seed.benchmarkTests.length).toBeGreaterThan(0);
    expect(new Set(seed.benchmarkTests.map(row => row.excelRow)).size).toBe(seed.benchmarkTests.length);
  });

  it('imports every packaged row, binds dictionaries and leaves the same version untouched', async () => {
    const seed = await readSeedBundle(JSON.parse(readFileSync(resolve('data/catalog-seed.json'), 'utf8')));
    const db = database();
    const first = await db.service.sync(seed);
    expect(first).toMatchObject({
      sourceRows: seed.benchmarkTests.length, unchanged: false,
      removedBenchmarks: 0, removedTests: 0,
      createdBenchmarks: seed.benchmarks.length, createdTests: seed.benchmarkTests.length,
    });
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
    const suiteIds = db.suites.map(suite => suite.id);
    const second = await db.service.sync(seed);
    expect(second).toMatchObject({
      unchanged: true, removedBenchmarks: 0, removedTests: 0,
      createdBenchmarks: 0, createdTests: 0,
    });
    expect(db.suites.map(suite => suite.id)).toEqual(suiteIds);
    expect(db.tx.benchmark.deleteMany).toHaveBeenCalledTimes(1);
    expect(db.create).toHaveBeenCalledTimes(seed.benchmarkTests.length);
  });

  it('physically replaces every old suite and test, even matching names or soft-deleted rows', async () => {
    const db = database();
    db.suites.push(identity(1, 'Suite'), identity(2, 'Old suite'));
    db.suites[0].deletedAt = new Date('2026-01-01');
    db.tests.push(
      { ...identity(3, 'Тест', 'Test'), benchmarkId: uuid(1) },
      { ...identity(4, 'Old test'), benchmarkId: uuid(2) },
    );
    const result = await db.service.sync(bundle());
    expect(result).toMatchObject({
      unchanged: false, removedBenchmarks: 2, removedTests: 2,
      createdBenchmarks: 1, createdTests: 1,
    });
    expect(db.suites).toHaveLength(1);
    expect(db.suites[0].id).not.toBe(uuid(1));
    expect(db.tests).toHaveLength(1);
    expect(db.tests[0].id).not.toBe(uuid(3));
    expect(db.marker.current).toMatchObject({
      catalogSha256: source.catalogSha256, manifestSha256: source.manifestSha256,
      sheet: source.sheet,
    });
    expect(db.events.indexOf('marker-upsert')).toBeGreaterThan(db.events.indexOf('delete-old-catalog'));
  });

  it.each(['catalogSha256', 'manifestSha256'] as const)(
    'replaces the catalogue when %s changes', async (field) => {
      const db = database();
      const first = bundle();
      await db.service.sync(first);
      const firstId = db.suites[0].id;
      const changed = structuredClone(first);
      changed.source[field] = 'd'.repeat(64);
      const result = await db.service.sync(changed);
      expect(result).toMatchObject({
        unchanged: false, removedBenchmarks: 1, removedTests: 1,
        createdBenchmarks: 1, createdTests: 1,
      });
      expect(db.suites[0].id).not.toBe(firstId);
    }
  );

  it('detects changed packaged content even if provenance hashes were not updated', async () => {
    const db = database();
    await db.service.sync(bundle());
    const changed = bundle();
    changed.benchmarkTests[0].body.description = 'Updated source content';
    expect(await db.service.sync(changed)).toMatchObject({ unchanged: false, removedTests: 1 });
    expect(db.tests[0].body).toMatchObject({ description: 'Updated source content' });
  });

  it('resolves dictionary UUIDs and skips unapproved child mappings', async () => {
    const db = database();
    const result = await db.service.sync(bundle());
    expect(result.createdDictionaryItems).toBe(0);
    expect(db.create.mock.calls[0][1]).toMatchObject({
      suiteId: db.suites[0].id, difficultyId: uuid(11), languageId: uuid(12),
      validationStatus: 'validation', description: 'нет описания', skills: ['Reasoning'],
      references: [{ title: 'Source', url: 'https://example.org/test' }],
    });
    expect(db.create.mock.calls[0][1].subGroupIds).toBeUndefined();
    expect(db.create.mock.calls[0][1].confidenceScore).toBeUndefined();
  });

  it('rolls back the delete and marker when insertion fails', async () => {
    const db = database();
    await db.service.sync(bundle());
    const oldSuite = structuredClone(db.suites);
    const oldTests = structuredClone(db.tests);
    const oldMarker = structuredClone(db.marker.current);
    const changed = bundle();
    changed.source.catalogSha256 = 'd'.repeat(64);
    db.create.mockRejectedValueOnce(new Error('write failed'));
    await expect(db.service.sync(changed)).rejects.toThrow('write failed');
    expect(db.suites).toEqual(oldSuite);
    expect(db.tests).toEqual(oldTests);
    expect(db.marker.current).toEqual(oldMarker);
  });

  it('rejects empty or malformed bundles before the destructive transaction', async () => {
    const db = database();
    const empty = bundle();
    empty.benchmarkTests = [];
    await expect(db.service.sync(empty)).rejects.toThrow('Invalid or empty');
    const badHash = bundle();
    badHash.source.manifestSha256 = '';
    await expect(db.service.sync(badHash)).rejects.toThrow('Invalid or empty');
    const wrongSheet = bundle();
    wrongSheet.source.sheet = 'Каталог';
    await expect(db.service.sync(wrongSheet)).rejects.toThrow('Invalid or empty');
    expect(db.prisma.$transaction).not.toHaveBeenCalled();
    expect(db.tx.benchmark.deleteMany).not.toHaveBeenCalled();
  });

  it('fails on deleted or ambiguous dictionary aliases without changing existing data', async () => {
    const db = database();
    db.suites.push(identity(1, 'Existing'));
    db.languages[0].deletedAt = new Date();
    await expect(db.service.sync(bundle())).rejects.toThrow('Deleted languages');
    expect(db.suites.map(suite => suite.name)).toEqual(['Existing']);
    db.languages[0].deletedAt = null;
    db.languages.push(identity(13, 'Русский'));
    await expect(db.service.sync(bundle())).rejects.toThrow('Ambiguous languages');
    expect(db.suites.map(suite => suite.name)).toEqual(['Existing']);
  });

  it('rejects incomplete selections and fabricated UUIDs during offline validation', async () => {
    const seed = bundle();
    seed.benchmarkTests[0].lookupBindings.difficultyId.labels = ['advanced', 'diagnostic'];
    await expect(readSeedBundle(seed)).rejects.toThrow('Select one');
    seed.benchmarkTests[0].lookupBindings.difficultyId.labels = ['advanced'];
    seed.benchmarkTests[0].body.suiteId = uuid(1);
    await expect(readSeedBundle(seed)).rejects.toThrow('not fixed UUID');
    expect(() => bindingLabels('difficultyId', {
      dictionary: 'difficulties', labels: ['frontier'], sourceLabels: ['advanced'], many: false,
    })).toThrow('not in the source');
  });
});
