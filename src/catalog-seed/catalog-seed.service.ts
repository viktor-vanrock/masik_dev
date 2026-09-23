import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { BenchmarkTestRepository } from '@/catalog/benchmark-test/repository/benchmark-test.repository';
import { PrismaService } from '@/prisma/prisma.service';
import { bindingLabels, DICTIONARIES, readSeedBundle, SeedBundle, validateTest, withoutNulls } from './seed-bundle';

type Identity = { id: string; name: string; nameEn: string; deletedAt: Date | null };
const identitySelect = { id: true, name: true, nameEn: true, deletedAt: true } as const;
type DictionaryModel = {
  findMany(args: { select: typeof identitySelect }): Promise<Identity[]>;
  create(args: { data: { name: string; nameEn: string }; select: typeof identitySelect }): Promise<Identity>;
};
const key = (value: string) => value.toLowerCase();

export type SeedResult = {
  sourceRows: number;
  unchanged: boolean;
  removedBenchmarks: number;
  removedTests: number;
  createdBenchmarks: number;
  createdTests: number;
  createdDictionaryItems: number;
};

/** Replace the catalogue atomically when the packaged source changes. */
@Injectable()
export class CatalogSeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tests: BenchmarkTestRepository
  ) {}

  async sync(bundle: SeedBundle): Promise<SeedResult> {
    // Validate before opening a transaction that can delete the current catalogue.
    const verified = await readSeedBundle(bundle);
    const bundleSha256 = createHash('sha256').update(JSON.stringify(verified)).digest('hex');
    return this.prisma.$transaction(async (tx) => {
      // All release replicas serialize imports on the transaction's connection.
      // No network calls to embedding providers occur inside this transaction.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(19260822, 430)::text`;
      const result: SeedResult = {
        sourceRows: verified.benchmarkTests.length,
        unchanged: false,
        removedBenchmarks: 0, removedTests: 0,
        createdBenchmarks: 0, createdTests: 0, createdDictionaryItems: 0,
      };
      const lastImport = await tx.catalogSeedState.findUnique({ where: { id: 1 } });
      if (lastImport?.bundleSha256 === bundleSha256) {
        result.unchanged = true;
        return result;
      }

      result.removedTests = await tx.benchmarkTest.count();
      result.removedBenchmarks = (await tx.benchmark.deleteMany({})).count;

      const suites: Identity[] = [];
      for (const suite of verified.benchmarks) {
        const created = await tx.benchmark.create({ data: suite, select: identitySelect });
        suites.push(created);
        result.createdBenchmarks += 1;
      }

      const dictionaries = new Map<string, Identity[]>();
      for (const record of verified.benchmarkTests) {
        const suite = suites[record.benchmarkIndex];
        const body = withoutNulls(record.body);
        body.suiteId = suite.id;
        // The supplied catalogue has not been approved as published. Validation
        // is searchable and lets the subsequent pgvector sync index new tests.
        body.validationStatus ??= 'validation';
        delete body.confidenceScore;
        for (const [field, binding] of Object.entries(record.lookupBindings)) {
          const labels = bindingLabels(field, binding);
          delete body[field];
          if (!labels.length) continue;
          const spec = DICTIONARIES[field as keyof typeof DICTIONARIES];
          const delegate: DictionaryModel = tx[spec.delegate];
          let rows = dictionaries.get(spec.dictionary);
          if (!rows) {
            rows = await delegate.findMany({ select: identitySelect });
            dictionaries.set(spec.dictionary, rows);
          }
          const ids: string[] = [];
          for (const label of labels) {
            const aliases = binding.aliases?.[label] ?? [];
            const candidates = new Set([label, ...aliases].map(key));
            const matches = rows.filter(item => candidates.has(key(item.name)) || candidates.has(key(item.nameEn)));
            if (matches.length > 1) {
              throw new Error(`Ambiguous ${spec.dictionary} label "${label}" at Excel row ${record.excelRow}`);
            }
            let item = matches[0];
            if (item?.deletedAt) {
              throw new Error(`Deleted ${spec.dictionary} label "${label}" blocks Excel row ${record.excelRow}; restore or resolve it explicitly`);
            }
            if (!item) {
              // Use an already documented English alias where available. Other
              // dictionary labels retain the source spelling in both locales.
              item = await delegate.create({
                data: { name: label, nameEn: aliases.find(alias => /^[A-Za-z]/.test(alias)) ?? label },
                select: identitySelect,
              });
              rows.push(item);
              result.createdDictionaryItems += 1;
            }
            ids.push(item.id);
          }
          body[field] = spec.many ? [...new Set(ids)] : ids[0];
        }
        const dto = await validateTest(body);
        await this.tests.createBenchmarkInTransaction(tx, dto);
        result.createdTests += 1;
      }
      await tx.catalogSeedState.upsert({
        where: { id: 1 },
        create: {
          id: 1, bundleSha256,
          sourceSha256: verified.source.sha256,
          catalogSha256: verified.source.catalogSha256,
          manifestSha256: verified.source.manifestSha256,
          sheet: verified.source.sheet,
        },
        update: {
          bundleSha256,
          sourceSha256: verified.source.sha256,
          catalogSha256: verified.source.catalogSha256,
          manifestSha256: verified.source.manifestSha256,
          sheet: verified.source.sheet,
          appliedAt: new Date(),
        },
      });
      return result;
    }, { maxWait: 60_000, timeout: 600_000, isolationLevel: 'ReadCommitted' });
  }
}
