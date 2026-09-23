import { ValidationPipe } from '@nestjs/common';
import { CreateBenchmarkDto } from '@/catalog/benchmark/dto/createBenchmark.dto';
import { CreateBenchmarkTestDto } from '@/catalog/benchmark-test/dto/createBenchmarkTest.dto';

export const DICTIONARIES = {
  difficultyId: { dictionary: 'difficulties', delegate: 'dictDifficulty', many: false },
  macroGroupId: { dictionary: 'macroGroups', delegate: 'dictMacroGroup', many: false },
  taskTypeId: { dictionary: 'taskTypes', delegate: 'dictTaskType', many: false },
  languageId: { dictionary: 'languages', delegate: 'dictLanguage', many: false },
  abilityTaxonIds: { dictionary: 'abilityTaxons', delegate: 'dictAbilityTaxon', many: true },
  domainIds: { dictionary: 'domains', delegate: 'dictDomain', many: true },
  modalityIds: { dictionary: 'modalities', delegate: 'dictModality', many: true },
  capabilityIds: { dictionary: 'capabilities', delegate: 'dictCapability', many: true },
} as const;

export const CATALOG_SOURCE_SHEET = 'GigaMetrics x Каталог Q3';

export type SeedBinding = {
  dictionary: string;
  labels: string[];
  many: boolean;
  aliases?: Record<string, string[]>;
  sourceLabels?: string[];
  selection?: { selectedLabel: string };
  requiresMappingApproval?: boolean;
};

export type SeedTest = {
  excelRow: number;
  benchmarkIndex: number;
  body: Record<string, unknown>;
  lookupBindings: Record<string, SeedBinding>;
};

export type SeedBundle = {
  formatVersion: 1;
  source: { file: string; sheet: string; sha256: string; catalogSha256: string; manifestSha256: string };
  benchmarks: CreateBenchmarkDto[];
  benchmarkTests: SeedTest[];
};

const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });

export function withoutNulls(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== null));
}

export async function validateTest(body: Record<string, unknown>): Promise<CreateBenchmarkTestDto> {
  return pipe.transform(withoutNulls(body), { type: 'body', metatype: CreateBenchmarkTestDto });
}

export function bindingLabels(field: string, binding: SeedBinding): string[] {
  const spec = DICTIONARIES[field as keyof typeof DICTIONARIES];
  const childDictionary = 'subGroupIds' === field ? 'subGroups' : 'subdomainIds' === field ? 'subdomains' : undefined;
  if (!binding || (!spec && !childDictionary) || binding.dictionary !== (spec?.dictionary ?? childDictionary)) {
    throw new Error(`Unknown seed dictionary: ${field}`);
  }
  const many = spec?.many ?? true;
  if (binding.many !== many || !Array.isArray(binding.labels) || binding.labels.some(label => typeof label !== 'string' || !label.trim())) {
    throw new Error(`Invalid seed labels: ${field}`);
  }
  const labels = [...new Set(binding.labels)];
  if (!many && labels.length > 1) throw new Error(`Select one seed label: ${field}`);
  if (binding.sourceLabels && (!Array.isArray(binding.sourceLabels) || labels.some(label => !binding.sourceLabels!.includes(label)))) {
    throw new Error(`Selected seed label is not in the source: ${field}`);
  }
  if (binding.selection && (
    many || labels.length !== 1 || labels[0] !== binding.selection.selectedLabel || !binding.sourceLabels?.includes(labels[0])
  )) {
    throw new Error(`Inconsistent seed selection: ${field}`);
  }
  if (!many && (binding.sourceLabels?.length ?? 0) > 1 && !binding.selection) {
    throw new Error(`Missing seed selection: ${field}`);
  }
  if ('subGroupIds' === field) {
    if (binding.requiresMappingApproval !== true && labels.length) {
      throw new Error('Seed subgroup creation requires an approved parent mapping');
    }
    return []; // Source skills are retained in body.skills; enrichment is unapproved.
  }
  if ('subdomainIds' === field && labels.length) {
    throw new Error('Seed subdomain creation requires an approved parent mapping');
  }
  return labels;
}

/** Fail before connecting to PostgreSQL if the packaged catalogue is malformed. */
export async function readSeedBundle(value: unknown): Promise<SeedBundle> {
  const bundle = value as SeedBundle;
  if (!bundle || bundle.formatVersion !== 1 || !bundle.source ||
    ![bundle.source.sha256, bundle.source.catalogSha256, bundle.source.manifestSha256]
      .every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)) ||
    bundle.source.sheet !== CATALOG_SOURCE_SHEET ||
    !Array.isArray(bundle.benchmarks) || !bundle.benchmarks.length ||
    !Array.isArray(bundle.benchmarkTests) || !bundle.benchmarkTests.length) {
    throw new Error('Invalid or empty catalogue seed bundle');
  }
  const names = new Set<string>();
  for (const suite of bundle.benchmarks) {
    await pipe.transform(suite, { type: 'body', metatype: CreateBenchmarkDto });
    for (const key of ['name', 'nameEn'] as const) {
      const identity = `${key}:${suite[key].toLowerCase()}`;
      if (names.has(identity)) throw new Error(`Duplicate seed benchmark ${identity}`);
      names.add(identity);
    }
  }
  const rows = new Set<number>();
  const tests = new Set<string>();
  for (const record of bundle.benchmarkTests) {
    if (!record || !Number.isInteger(record.excelRow) || rows.has(record.excelRow) ||
      !Number.isInteger(record.benchmarkIndex) || !bundle.benchmarks[record.benchmarkIndex] || !record.body || !record.lookupBindings) {
      throw new Error('Invalid catalogue seed record or duplicate source row');
    }
    rows.add(record.excelRow);
    for (const key of ['name', 'nameEn']) {
      if (typeof record.body[key] !== 'string') throw new Error(`Row ${record.excelRow}: missing ${key}`);
      const identity = `${record.benchmarkIndex}:${key}:${record.body[key].toLowerCase()}`;
      if (tests.has(identity)) throw new Error(`Duplicate seed test ${identity}`);
      tests.add(identity);
    }
    const body = withoutNulls(record.body);
    for (const field of ['suiteId', ...Object.keys(DICTIONARIES), 'subGroupIds', 'subdomainIds']) {
      if (body[field] !== undefined && (!Array.isArray(body[field]) || body[field].length)) {
        throw new Error(`Row ${record.excelRow}: seed must bind ${field} by name, not fixed UUID`);
      }
      delete body[field];
    }
    for (const [field, binding] of Object.entries(record.lookupBindings)) bindingLabels(field, binding);
    // The synthetic UUID is validation-only, never saved in the seed or database.
    await validateTest({ ...body, suiteId: '00000000-0000-4000-8000-000000000001' });
  }
  return bundle;
}
