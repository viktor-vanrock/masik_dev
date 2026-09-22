import { Injectable } from '@nestjs/common';
import { BenchmarkTestRepository } from '@/catalog/benchmark-test/repository/benchmark-test.repository';
import { PrismaService } from '@/prisma/prisma.service';
import { bindingLabels, DICTIONARIES, SeedBundle, validateTest, withoutNulls } from './seed-bundle';

type Identity = { id: string; name: string; nameEn: string; deletedAt: Date | null };
const identitySelect = { id: true, name: true, nameEn: true, deletedAt: true } as const;
type DictionaryModel = {
  findMany(args: { select: typeof identitySelect }): Promise<Identity[]>;
  create(args: { data: { name: string; nameEn: string }; select: typeof identitySelect }): Promise<Identity>;
};
const key = (value: string) => value.toLowerCase();

export type SeedResult = {
  sourceRows: number;
  createdBenchmarks: number;
  createdTests: number;
  existingTests: number;
  skippedDeletedTests: number;
  createdDictionaryItems: number;
};

/** Insert-only: existing identities, timestamps, relations and deletions are respected. */
@Injectable()
export class CatalogSeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tests: BenchmarkTestRepository
  ) {}

  async sync(bundle: SeedBundle): Promise<SeedResult> {
    return this.prisma.$transaction(async (tx) => {
      // All release replicas serialize imports on the transaction's connection.
      // No network calls to embedding providers occur inside this transaction.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(19260822, 430)::text`;
      const result: SeedResult = {
        sourceRows: bundle.benchmarkTests.length,
        createdBenchmarks: 0, createdTests: 0, existingTests: 0,
        skippedDeletedTests: 0, createdDictionaryItems: 0,
      };
      const suiteRows = await tx.benchmark.findMany({ select: identitySelect });
      const suites: Identity[] = [];
      for (const suite of bundle.benchmarks) {
        const existing = this.findIdentity(suiteRows, suite.name, suite.nameEn, 'benchmark');
        if (existing) {
          suites.push(existing);
        } else {
          const created = await tx.benchmark.create({ data: suite, select: identitySelect });
          suiteRows.push(created);
          suites.push(created);
          result.createdBenchmarks += 1;
        }
      }

      const existingTests = await tx.benchmarkTest.findMany({
        where: { benchmarkId: { in: [...new Set(suites.map(suite => suite.id))] } },
        select: { ...identitySelect, benchmarkId: true },
      });
      const dictionaries = new Map<string, Identity[]>();
      for (const record of bundle.benchmarkTests) {
        const suite = suites[record.benchmarkIndex];
        const body = withoutNulls(record.body);
        const existing = this.findIdentity(
          existingTests.filter(test => test.benchmarkId === suite.id),
          String(body.name), String(body.nameEn), `test at Excel row ${record.excelRow}`
        );
        if (suite.deletedAt || existing?.deletedAt) {
          result.skippedDeletedTests += 1;
          continue;
        }
        if (existing) {
          result.existingTests += 1;
          continue;
        }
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
        const created = await this.tests.createBenchmarkInTransaction(tx, dto);
        existingTests.push({
          id: created.id, name: created.name, nameEn: created.nameEn,
          benchmarkId: suite.id, deletedAt: created.deletedAt,
        });
        result.createdTests += 1;
      }
      return result;
    }, { maxWait: 60_000, timeout: 600_000, isolationLevel: 'ReadCommitted' });
  }

  private findIdentity(rows: Identity[], name: string, nameEn: string, context: string): Identity | undefined {
    const matches = rows.filter(row => key(row.name) === key(name) || key(row.nameEn) === key(nameEn));
    if (matches.length > 1) throw new Error(`Conflicting name/nameEn identities for ${context}: "${name}"`);
    return matches[0];
  }
}
