import 'dotenv/config';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import {
  BenchmarkLinkType,
  BenchmarkValidationStatus,
  Prisma,
  PrismaClient,
} from '@/generated/prisma/client';

interface TaxonomyItem {
  name: string;
  nameEn: string;
}

interface SubGroupItem extends TaxonomyItem {
  macroGroup: string;
}

interface SubdomainItem extends TaxonomyItem {
  domain: string;
}

interface ExampleItem {
  input: string;
  output: string;
  explanation?: string | null;
}

interface ReferenceItem {
  title: string;
  url: string;
}

interface LinkItem {
  type: string;
  title: string;
  url: string;
}

interface BenchmarkJson {
  name: string;
  nameEn: string;
  description?: string | null;
  descriptionEn?: string | null;
}

interface BenchmarkTestJson {
  benchmark: string;
  name: string;
  nameEn: string;
  slug?: string | null;
  description?: string | null;
  descriptionEn?: string | null;
  shortDescription?: string | null;
  taskDescription?: string | null;
  instructions?: string | null;
  instructionsEn?: string | null;
  codebaseName?: string | null;
  codebaseUrl?: string | null;
  macroGroup?: string | null;
  taskType?: string | null;
  language?: string | null;
  difficulty?: string | null;
  confidenceScore?: number | null;
  confidentialityLevel?: string | null;
  knowledgeLevel?: string | null;
  importance?: string | null;
  importanceComment?: string | null;
  contextFieldFormat?: string | null;
  answerFieldFormat?: string | null;
  evaluationLogic?: string | null;
  humanBaseline?: number | null;
  humanBaselineNotes?: string | null;
  recommendedMetricsDescription?: string | null;
  requiredGigaChatQualityLevel?: string | null;
  sizeInSamples?: number | null;
  medianSampleSizeWords?: number | null;
  requestLenMin?: number | null;
  requestLenMedian?: number | null;
  requestLenMax?: number | null;
  responseLenMin?: number | null;
  responseLenMedian?: number | null;
  responseLenMax?: number | null;
  isDifficultyAutoCalculated: boolean;
  difficultyCalculationComment?: string | null;
  gigaMetricsCodebaseUrl?: string | null;
  gigaMetricsAdapterName?: string | null;
  gigaMetricsSetUrl?: string | null;
  gigaMetricsLaunchCommand?: string | null;
  validationStatus?: string | null;
  isGenerated: boolean;
  jiraTicketId?: string | null;
  generatedAt?: string | null;
  skills: string[];
  abilityTags: string[];
  projectGroups: string[];
  featureLabels: string[];
  abilityTaxons: string[];
  subGroups: string[];
  domains: string[];
  subdomains: string[];
  modalities: string[];
  capabilities: string[];
  metrics: string[];
  examples: ExampleItem[];
  references: ReferenceItem[];
  links: LinkItem[];
}

interface CatalogJson {
  taxonomy: {
    MacroGroup: TaxonomyItem[];
    SubGroup: SubGroupItem[];
    AbilityTaxon: TaxonomyItem[];
    TaskType: TaxonomyItem[];
    Modality: TaxonomyItem[];
    Language: TaxonomyItem[];
    Difficulty: TaxonomyItem[];
    Capability: TaxonomyItem[];
    Domain: TaxonomyItem[];
    Subdomain: SubdomainItem[];
    MetricDefinition: TaxonomyItem[];
  };
  Benchmark: BenchmarkJson[];
  BenchmarkTest: BenchmarkTestJson[];
}

function normalizeKey(v: string): string {
  return v.trim().toLowerCase();
}

function normalizeText(v: string): string {
  return v.replace(/\s+/g, ' ').trim();
}

function normalizeDbKey(v: string): string {
  return normalizeKey(normalizeText(v));
}

function emptyToNull(v: string | null | undefined): string | null {
  if (!v || v.trim() === '') return null;
  return v;
}

function dedupeText(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const v = normalizeText(raw);
    if (!v) continue;
    if (!seen.has(v)) {
      seen.add(v);
      result.push(v);
    }
  }
  return result;
}

function collectByNormalizedName<T extends { name: string }>(items: T[]): Map<string, T[]> {
  const result = new Map<string, T[]>();
  for (const item of items) {
    const key = normalizeDbKey(item.name);
    result.set(key, [...(result.get(key) ?? []), item]);
  }
  return result;
}

const REQUIRED_TAXONOMY_KEYS = [
  'MacroGroup',
  'SubGroup',
  'AbilityTaxon',
  'TaskType',
  'Modality',
  'Language',
  'Difficulty',
  'Domain',
  'Subdomain',
] as const;

const VALID_LINK_TYPES = new Set<string>(Object.values(BenchmarkLinkType));
const VALID_STATUSES = new Set<string>(Object.values(BenchmarkValidationStatus));

function reqStr(
  obj: Record<string, unknown>,
  field: string,
  ctx: string,
  errors: string[],
): boolean {
  if (typeof obj[field] !== 'string' || !(obj[field] as string).trim()) {
    errors.push(`${ctx}: "${field}" must be a non-empty string`);
    return false;
  }
  return true;
}

function reqBool(obj: Record<string, unknown>, field: string, ctx: string, errors: string[]): void {
  if (typeof obj[field] !== 'boolean') errors.push(`${ctx}: "${field}" must be a boolean`);
}

function reqArray(
  obj: Record<string, unknown>,
  field: string,
  ctx: string,
  errors: string[],
): boolean {
  if (!Array.isArray(obj[field])) {
    errors.push(`${ctx}: "${field}" must be an array`);
    return false;
  }
  return true;
}

function optStr(obj: Record<string, unknown>, field: string, ctx: string, errors: string[]): void {
  const v = obj[field];
  if (v !== null && v !== undefined && typeof v !== 'string') {
    errors.push(`${ctx}: "${field}" must be a string or null, got ${typeof v}`);
  }
}

function optNum(obj: Record<string, unknown>, field: string, ctx: string, errors: string[]): void {
  const v = obj[field];
  if (v !== null && v !== undefined && typeof v !== 'number') {
    errors.push(`${ctx}: "${field}" must be a number or null, got ${typeof v}`);
  }
}

function optInt(obj: Record<string, unknown>, field: string, ctx: string, errors: string[]): void {
  const v = obj[field];
  if (v === null || v === undefined) return;
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    errors.push(
      `${ctx}: "${field}" must be an integer or null, got ${typeof v === 'number' ? v : typeof v}`,
    );
  }
}

const BT_OPT_STRINGS = [
  'slug',
  'description',
  'descriptionEn',
  'shortDescription',
  'taskDescription',
  'instructions',
  'instructionsEn',
  'codebaseName',
  'codebaseUrl',
  'macroGroup',
  'taskType',
  'language',
  'difficulty',
  'confidentialityLevel',
  'knowledgeLevel',
  'importance',
  'importanceComment',
  'contextFieldFormat',
  'answerFieldFormat',
  'evaluationLogic',
  'humanBaselineNotes',
  'recommendedMetricsDescription',
  'requiredGigaChatQualityLevel',
  'difficultyCalculationComment',
  'gigaMetricsCodebaseUrl',
  'gigaMetricsAdapterName',
  'gigaMetricsSetUrl',
  'gigaMetricsLaunchCommand',
  'jiraTicketId',
] as const;

const BT_OPT_FLOATS = [
  'confidenceScore',
  'humanBaseline',
] as const;

const BT_OPT_INTS = [
  'sizeInSamples',
  'medianSampleSizeWords',
  'requestLenMin',
  'requestLenMedian',
  'requestLenMax',
  'responseLenMin',
  'responseLenMedian',
  'responseLenMax',
] as const;

const BT_STRING_ARRAYS = [
  'skills',
  'abilityTags',
  'projectGroups',
  'featureLabels',
  'abilityTaxons',
  'subGroups',
  'domains',
  'subdomains',
  'modalities',
  'capabilities',
  'metrics',
] as const;

function validateStructure(raw: unknown): { errors: string[]; json: CatalogJson | null } {
  const errors: string[] = [];

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { errors: ['Root value must be a JSON object'], json: null };
  }

  const obj = raw as Record<string, unknown>;

  if (!obj.taxonomy || typeof obj.taxonomy !== 'object' || Array.isArray(obj.taxonomy)) {
    errors.push('Root: "taxonomy" must be an object');
  } else {
    const tax = obj.taxonomy as Record<string, unknown>;

    for (const key of REQUIRED_TAXONOMY_KEYS) {
      if (!reqArray(tax, key, 'taxonomy', errors)) continue;
      const items = tax[key] as unknown[];
      for (const [i, item] of items.entries()) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          errors.push(`taxonomy.${key}[${i}]: must be an object`);
          continue;
        }
        const it = item as Record<string, unknown>;
        reqStr(it, 'name', `taxonomy.${key}[${i}]`, errors);
        reqStr(it, 'nameEn', `taxonomy.${key}[${i}]`, errors);
        if (key === 'SubGroup') reqStr(it, 'macroGroup', `taxonomy.SubGroup[${i}]`, errors);
        if (key === 'Subdomain') reqStr(it, 'domain', `taxonomy.Subdomain[${i}]`, errors);
      }
    }

    // Capability: optional, must be array if present
    if ('Capability' in tax && !Array.isArray(tax.Capability)) {
      errors.push('taxonomy.Capability must be an array if present');
    }
  }

  if (!reqArray(obj, 'Benchmark', 'Root', errors)) {
    // keep going
  } else {
    for (const [i, b] of (obj.Benchmark as unknown[]).entries()) {
      if (!b || typeof b !== 'object' || Array.isArray(b)) {
        errors.push(`Benchmark[${i}]: must be an object`);
        continue;
      }
      const it = b as Record<string, unknown>;
      const ctx = `Benchmark[${i}]`;
      reqStr(it, 'name', ctx, errors);
      reqStr(it, 'nameEn', ctx, errors);
      optStr(it, 'description', ctx, errors);
      optStr(it, 'descriptionEn', ctx, errors);
    }
  }

  if (!reqArray(obj, 'BenchmarkTest', 'Root', errors)) {
  } else {
    for (const [i, t] of (obj.BenchmarkTest as unknown[]).entries()) {
      if (!t || typeof t !== 'object' || Array.isArray(t)) {
        errors.push(`BenchmarkTest[${i}]: must be an object`);
        continue;
      }
      const it = t as Record<string, unknown>;
      const ctx = `BenchmarkTest[${i}]`;

      reqStr(it, 'benchmark', ctx, errors);
      reqStr(it, 'name', ctx, errors);
      reqStr(it, 'nameEn', ctx, errors);
      reqBool(it, 'isDifficultyAutoCalculated', ctx, errors);
      reqBool(it, 'isGenerated', ctx, errors);

      for (const field of BT_OPT_STRINGS) optStr(it, field, ctx, errors);

      for (const field of BT_OPT_FLOATS) optNum(it, field, ctx, errors);
      for (const field of BT_OPT_INTS) optInt(it, field, ctx, errors);

      for (const arrField of BT_STRING_ARRAYS) {
        if (!reqArray(it, arrField, ctx, errors)) continue;
        const arr = it[arrField] as unknown[];
        for (const [j, item] of arr.entries()) {
          if (typeof item !== 'string') {
            errors.push(`${ctx}.${arrField}[${j}]: must be a string, got ${typeof item}`);
          }
        }
      }

      if (reqArray(it, 'examples', ctx, errors)) {
        for (const [j, ex] of (it.examples as unknown[]).entries()) {
          if (!ex || typeof ex !== 'object' || Array.isArray(ex)) {
            errors.push(`${ctx}.examples[${j}]: must be an object`);
            continue;
          }
          const e = ex as Record<string, unknown>;
          reqStr(e, 'input', `${ctx}.examples[${j}]`, errors);
          // output: must be a string but can be "" (NOT NULL, intentionally empty per source data)
          if (typeof e.output !== 'string') {
            errors.push(
              `${ctx}.examples[${j}].output must be a string (can be empty), got ${typeof e.output}`,
            );
          }
          optStr(e, 'explanation', `${ctx}.examples[${j}]`, errors);
        }
      }

      if (reqArray(it, 'references', ctx, errors)) {
        for (const [j, ref] of (it.references as unknown[]).entries()) {
          if (!ref || typeof ref !== 'object' || Array.isArray(ref)) {
            errors.push(`${ctx}.references[${j}]: must be an object`);
            continue;
          }
          const r = ref as Record<string, unknown>;
          reqStr(r, 'title', `${ctx}.references[${j}]`, errors);
          reqStr(r, 'url', `${ctx}.references[${j}]`, errors);
        }
      }

      if (reqArray(it, 'links', ctx, errors)) {
        for (const [j, link] of (it.links as unknown[]).entries()) {
          if (!link || typeof link !== 'object' || Array.isArray(link)) {
            errors.push(`${ctx}.links[${j}]: must be an object`);
            continue;
          }
          const lk = link as Record<string, unknown>;
          reqStr(lk, 'title', `${ctx}.links[${j}]`, errors);
          reqStr(lk, 'url', `${ctx}.links[${j}]`, errors);
          if (typeof lk.type !== 'string' || !lk.type) {
            errors.push(`${ctx}.links[${j}].type must be a non-empty string`);
          } else if (!VALID_LINK_TYPES.has(lk.type)) {
            errors.push(`${ctx}.links[${j}].type "${lk.type}" is not a valid BenchmarkLinkType`);
          }
        }
      }

      if (it.generatedAt != null && it.generatedAt !== '') {
        if (typeof it.generatedAt !== 'string') {
          errors.push(`${ctx}.generatedAt must be a string or null`);
        } else if (isNaN(new Date(it.generatedAt).getTime())) {
          errors.push(`${ctx}.generatedAt "${it.generatedAt}" is not a valid date`);
        }
      }

      optStr(it, 'validationStatus', ctx, errors);
      const rawStatus = typeof it.validationStatus === 'string' ? it.validationStatus : null;
      const status = emptyToNull(rawStatus);
      if (status !== null && !VALID_STATUSES.has(status)) {
        errors.push(`${ctx}.validationStatus "${status}" is not a valid BenchmarkValidationStatus`);
      }
    }
  }

  if (errors.length > 0) return { errors, json: null };
  return { errors: [], json: raw as CatalogJson };
}

function checkDupes<T>(
  items: T[],
  keyFn: (item: T) => string,
  label: string,
  errors: string[],
): void {
  const seen = new Set<string>();
  for (const item of items) {
    const k = keyFn(item);
    if (seen.has(k)) errors.push(`Duplicate ${label}: "${k}"`);
    seen.add(k);
  }
}

function checkArrayDupes(
  values: string[],
  keyFn: (v: string) => string,
  ctx: string,
  errors: string[],
): void {
  const seen = new Set<string>();
  for (const v of values) {
    const k = keyFn(v);
    if (!k) continue;
    if (seen.has(k)) errors.push(`${ctx}: duplicate value "${v}" after normalization`);
    seen.add(k);
  }
}

function validateReferences(json: CatalogJson): string[] {
  const errors: string[] = [];
  const tax = json.taxonomy;

  // ── Capabilities Option B ─────────────────────────────────────────────────
  if ((tax.Capability ?? []).length > 0) {
    errors.push('taxonomy.Capability is not empty: capability import is not supported in v1');
  }

  for (const [key, items] of Object.entries(tax) as [string, TaxonomyItem[]][]) {
    if (!Array.isArray(items) || items.length === 0) continue;
    checkDupes(items, (x) => normalizeDbKey(x.name), `taxonomy.${key} name`, errors);
    checkDupes(items, (x) => normalizeDbKey(x.nameEn), `taxonomy.${key} nameEn`, errors);
  }

  for (const [, items] of collectByNormalizedName(tax.SubGroup)) {
    if (items.length > 1) {
      errors.push(
        `SubGroup name "${items[0].name}" is globally ambiguous: tests reference subGroups by name only`,
      );
    }
  }
  for (const [, items] of collectByNormalizedName(tax.Subdomain)) {
    if (items.length > 1) {
      errors.push(
        `Subdomain name "${items[0].name}" is globally ambiguous: tests reference subdomains by name only`,
      );
    }
  }

  const macroSet = new Set(tax.MacroGroup.map((x) => normalizeDbKey(x.name)));
  for (const sg of tax.SubGroup) {
    if (!macroSet.has(normalizeDbKey(sg.macroGroup))) {
      errors.push(`SubGroup "${sg.name}": macroGroup "${sg.macroGroup}" not found in taxonomy`);
    }
  }

  const domainSet = new Set(tax.Domain.map((x) => normalizeDbKey(x.name)));
  for (const sd of tax.Subdomain) {
    if (!domainSet.has(normalizeDbKey(sd.domain))) {
      errors.push(`Subdomain "${sd.name}": domain "${sd.domain}" not found in taxonomy`);
    }
  }

  checkDupes(json.Benchmark, (b) => normalizeDbKey(b.name), 'Benchmark name', errors);
  checkDupes(json.Benchmark, (b) => normalizeDbKey(b.nameEn), 'Benchmark nameEn', errors);

  const benchmarkAliasMap = new Map<string, number>();
  for (const [index, b] of json.Benchmark.entries()) {
    for (const alias of [b.name, b.nameEn]) {
      const key = normalizeDbKey(alias);
      const existingIndex = benchmarkAliasMap.get(key);
      if (existingIndex !== undefined && existingIndex !== index) {
        errors.push(
          `Benchmark alias "${alias}" is ambiguous: resolves to multiple Benchmark records`,
        );
      } else {
        benchmarkAliasMap.set(key, index);
      }
    }
  }

  const subGroupSet = new Set(tax.SubGroup.map((x) => normalizeDbKey(x.name)));
  const abilitySet = new Set(tax.AbilityTaxon.map((x) => normalizeDbKey(x.name)));
  const taskTypeSet = new Set(tax.TaskType.map((x) => normalizeDbKey(x.name)));
  const modalitySet = new Set(tax.Modality.map((x) => normalizeDbKey(x.name)));
  const langSet = new Set(tax.Language.map((x) => normalizeDbKey(x.name)));
  const diffSet = new Set(tax.Difficulty.map((x) => normalizeDbKey(x.name)));
  const subdomainSet = new Set(tax.Subdomain.map((x) => normalizeDbKey(x.name)));

  const seenByName = new Set<string>();
  const seenByNameEn = new Set<string>();

  for (const t of json.BenchmarkTest) {
    const ctx = `BenchmarkTest "${t.name}" (benchmark: "${t.benchmark}")`;

    const benchmarkIndex = benchmarkAliasMap.get(normalizeDbKey(t.benchmark));
    if (benchmarkIndex === undefined) {
      errors.push(`${ctx}: benchmark "${t.benchmark}" not found`);
      continue;
    }

    const keyByName = `${benchmarkIndex}|${normalizeDbKey(t.name)}`;
    if (seenByName.has(keyByName)) errors.push(`${ctx}: duplicate (benchmark + name)`);
    seenByName.add(keyByName);

    const keyByNameEn = `${benchmarkIndex}|${normalizeDbKey(t.nameEn)}`;
    if (seenByNameEn.has(keyByNameEn)) errors.push(`${ctx}: duplicate (benchmark + nameEn)`);
    seenByNameEn.add(keyByNameEn);

    if (t.capabilities.length > 0) {
      errors.push(
        `${ctx}: capabilities are not supported in v1 (found ${t.capabilities.length} items)`,
      );
    }

    if (t.macroGroup && !macroSet.has(normalizeDbKey(t.macroGroup)))
      errors.push(`${ctx}: macroGroup "${t.macroGroup}" not found`);
    if (t.taskType && !taskTypeSet.has(normalizeDbKey(t.taskType)))
      errors.push(`${ctx}: taskType "${t.taskType}" not found`);
    if (t.language && !langSet.has(normalizeDbKey(t.language)))
      errors.push(`${ctx}: language "${t.language}" not found`);
    if (t.difficulty && !diffSet.has(normalizeDbKey(t.difficulty)))
      errors.push(`${ctx}: difficulty "${t.difficulty}" not found`);

    for (const sg of t.subGroups)
      if (!subGroupSet.has(normalizeDbKey(sg))) errors.push(`${ctx}: subGroup "${sg}" not found`);
    for (const d of t.domains)
      if (!domainSet.has(normalizeDbKey(d))) errors.push(`${ctx}: domain "${d}" not found`);
    for (const sd of t.subdomains)
      if (!subdomainSet.has(normalizeDbKey(sd))) errors.push(`${ctx}: subdomain "${sd}" not found`);
    for (const m of t.modalities)
      if (!modalitySet.has(normalizeDbKey(m))) errors.push(`${ctx}: modality "${m}" not found`);
    for (const at of t.abilityTaxons)
      if (!abilitySet.has(normalizeDbKey(at)))
        errors.push(`${ctx}: abilityTaxon "${at}" not found`);

    checkArrayDupes(t.subGroups, normalizeDbKey, `${ctx}.subGroups`, errors);
    checkArrayDupes(t.domains, normalizeDbKey, `${ctx}.domains`, errors);
    checkArrayDupes(t.subdomains, normalizeDbKey, `${ctx}.subdomains`, errors);
    checkArrayDupes(t.modalities, normalizeDbKey, `${ctx}.modalities`, errors);
    checkArrayDupes(t.abilityTaxons, normalizeDbKey, `${ctx}.abilityTaxons`, errors);

    checkArrayDupes(t.metrics, normalizeText, `${ctx}.metrics`, errors);
    checkArrayDupes(t.skills, normalizeText, `${ctx}.skills`, errors);
    checkArrayDupes(t.abilityTags, normalizeText, `${ctx}.abilityTags`, errors);
    checkArrayDupes(t.projectGroups, normalizeText, `${ctx}.projectGroups`, errors);
    checkArrayDupes(t.featureLabels, normalizeText, `${ctx}.featureLabels`, errors);
  }

  return errors;
}

type DictMaps = {
  macroGroupMap: Map<string, string>;
  subGroupMap: Map<string, string>;
  abilityTaxonMap: Map<string, string>;
  taskTypeMap: Map<string, string>;
  modalityMap: Map<string, string>;
  languageMap: Map<string, string>;
  difficultyMap: Map<string, string>;
  domainMap: Map<string, string>;
  subdomainMap: Map<string, string>;
};

async function upsertDicts(tx: Prisma.TransactionClient, json: CatalogJson): Promise<DictMaps> {
  const tax = json.taxonomy;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function upsertRoot(model: any, items: TaxonomyItem[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    for (const item of items) {
      const name = normalizeText(item.name);
      const nameEn = normalizeText(item.nameEn);
      const row = await model.upsert({
        where: { name },
        update: { nameEn },
        create: { name, nameEn },
        select: { id: true },
      });
      map.set(normalizeDbKey(item.name), row.id);
    }
    return map;
  }

  const macroGroupMap = await upsertRoot(tx.dictMacroGroup, tax.MacroGroup);
  const abilityTaxonMap = await upsertRoot(tx.dictAbilityTaxon, tax.AbilityTaxon);
  const taskTypeMap = await upsertRoot(tx.dictTaskType, tax.TaskType);
  const modalityMap = await upsertRoot(tx.dictModality, tax.Modality);
  const languageMap = await upsertRoot(tx.dictLanguage, tax.Language);
  const difficultyMap = await upsertRoot(tx.dictDifficulty, tax.Difficulty);
  const domainMap = await upsertRoot(tx.dictDomain, tax.Domain);

  const subGroupMap = new Map<string, string>();
  for (const sg of tax.SubGroup) {
    const macroGroupId = macroGroupMap.get(normalizeDbKey(sg.macroGroup))!;
    const name = normalizeText(sg.name);
    const nameEn = normalizeText(sg.nameEn);
    const row = await tx.dictSubGroup.upsert({
      where: { macroGroupId_name: { macroGroupId, name } },
      update: { nameEn },
      create: { name, nameEn, macroGroupId },
      select: { id: true },
    });
    subGroupMap.set(normalizeDbKey(sg.name), row.id);
  }

  const subdomainMap = new Map<string, string>();
  for (const sd of tax.Subdomain) {
    const domainId = domainMap.get(normalizeDbKey(sd.domain))!;
    const name = normalizeText(sd.name);
    const nameEn = normalizeText(sd.nameEn);
    const row = await tx.dictSubdomain.upsert({
      where: { domainId_name: { domainId, name } },
      update: { nameEn },
      create: { name, nameEn, domainId },
      select: { id: true },
    });
    subdomainMap.set(normalizeDbKey(sd.name), row.id);
  }

  return {
    macroGroupMap,
    subGroupMap,
    abilityTaxonMap,
    taskTypeMap,
    modalityMap,
    languageMap,
    difficultyMap,
    domainMap,
    subdomainMap,
  };
}

async function replaceMetrics(
  tx: Prisma.TransactionClient,
  testId: string,
  rawMetricNames: string[],
): Promise<number> {
  await tx.benchmarkTestMetric.deleteMany({ where: { testId } });

  const metricNames = dedupeText(rawMetricNames);
  if (!metricNames.length) return 0;

  const priority = await tx.metricPriorityLookup.upsert({
    where: { code: 'primary' },
    update: {},
    create: { code: 'primary', name: 'Primary', description: 'Default primary metric priority' },
    select: { id: true },
  });
  const direction = await tx.metricDirectionLookup.upsert({
    where: { code: 'higher_is_better' },
    update: {},
    create: {
      code: 'higher_is_better',
      name: 'Higher is better',
      description: 'Default metric direction',
    },
    select: { id: true },
  });

  for (const [index, name] of metricNames.entries()) {
    const metric = await tx.metricDefinition.upsert({
      where: { name },
      update: {},
      create: {
        name,
        displayName: name,
        priority: { connect: { id: priority.id } },
        direction: { connect: { id: direction.id } },
        metadata: {},
      },
      select: { id: true },
    });
    await tx.benchmarkTestMetric.create({
      data: { testId, metricId: metric.id, sortOrder: index },
    });
  }
  return metricNames.length;
}

async function replaceM2m(
  tx: Prisma.TransactionClient,
  testId: string,
  t: BenchmarkTestJson,
  maps: DictMaps,
): Promise<number> {
  let count = 0;

  await tx.benchmarkTestSubGroup.deleteMany({ where: { testId } });
  if (t.subGroups.length) {
    await tx.benchmarkTestSubGroup.createMany({
      data: t.subGroups.map((sg, i) => ({
        testId,
        subGroupId: maps.subGroupMap.get(normalizeDbKey(sg))!,
        sortOrder: i,
      })),
    });
    count += t.subGroups.length;
  }

  await tx.benchmarkTestDomain.deleteMany({ where: { testId } });
  if (t.domains.length) {
    await tx.benchmarkTestDomain.createMany({
      data: t.domains.map((d, i) => ({
        testId,
        domainId: maps.domainMap.get(normalizeDbKey(d))!,
        sortOrder: i,
      })),
    });
    count += t.domains.length;
  }

  await tx.benchmarkTestSubdomain.deleteMany({ where: { testId } });
  if (t.subdomains.length) {
    await tx.benchmarkTestSubdomain.createMany({
      data: t.subdomains.map((sd, i) => ({
        testId,
        subdomainId: maps.subdomainMap.get(normalizeDbKey(sd))!,
        sortOrder: i,
      })),
    });
    count += t.subdomains.length;
  }

  await tx.benchmarkTestModality.deleteMany({ where: { testId } });
  if (t.modalities.length) {
    await tx.benchmarkTestModality.createMany({
      data: t.modalities.map((m, i) => ({
        testId,
        modalityId: maps.modalityMap.get(normalizeDbKey(m))!,
        sortOrder: i,
      })),
    });
    count += t.modalities.length;
  }

  await tx.benchmarkTestAbilityTaxon.deleteMany({ where: { testId } });
  if (t.abilityTaxons.length) {
    await tx.benchmarkTestAbilityTaxon.createMany({
      data: t.abilityTaxons.map((at, i) => ({
        testId,
        abilityTaxonId: maps.abilityTaxonMap.get(normalizeDbKey(at))!,
        sortOrder: i,
      })),
    });
    count += t.abilityTaxons.length;
  }

  const skills = dedupeText(t.skills);
  await tx.benchmarkTestSkill.deleteMany({ where: { testId } });
  if (skills.length) {
    await tx.benchmarkTestSkill.createMany({
      data: skills.map((skill, i) => ({ testId, skill, sortOrder: i })),
    });
    count += skills.length;
  }

  const abilityTags = dedupeText(t.abilityTags);
  await tx.benchmarkTestAbilityTag.deleteMany({ where: { testId } });
  if (abilityTags.length) {
    await tx.benchmarkTestAbilityTag.createMany({
      data: abilityTags.map((tag, i) => ({ testId, tag, sortOrder: i })),
    });
    count += abilityTags.length;
  }

  const projectGroups = dedupeText(t.projectGroups);
  await tx.benchmarkTestProjectGroup.deleteMany({ where: { testId } });
  if (projectGroups.length) {
    await tx.benchmarkTestProjectGroup.createMany({
      data: projectGroups.map((projectGroup, i) => ({ testId, projectGroup, sortOrder: i })),
    });
    count += projectGroups.length;
  }

  const featureLabels = dedupeText(t.featureLabels);
  await tx.benchmarkTestFeatureLabel.deleteMany({ where: { testId } });
  if (featureLabels.length) {
    await tx.benchmarkTestFeatureLabel.createMany({
      data: featureLabels.map((featureLabel, i) => ({ testId, featureLabel, sortOrder: i })),
    });
    count += featureLabels.length;
  }

  return count;
}

async function replaceChildren(
  tx: Prisma.TransactionClient,
  testId: string,
  t: BenchmarkTestJson,
): Promise<number> {
  let count = 0;

  await tx.benchmarkExample.deleteMany({ where: { testId } });
  if (t.examples.length) {
    await tx.benchmarkExample.createMany({
      data: t.examples.map((ex, i) => ({
        testId,
        input: ex.input,
        output: ex.output,
        explanation: ex.explanation ?? null,
        sortOrder: i,
      })),
    });
    count += t.examples.length;
  }

  await tx.benchmarkReference.deleteMany({ where: { testId } });
  if (t.references.length) {
    await tx.benchmarkReference.createMany({
      data: t.references.map((ref, i) => ({
        testId,
        title: ref.title,
        url: ref.url,
        sortOrder: i,
      })),
    });
    count += t.references.length;
  }

  await tx.benchmarkLink.deleteMany({ where: { testId } });
  if (t.links.length) {
    await tx.benchmarkLink.createMany({
      data: t.links.map((link, i) => ({
        testId,
        type: link.type as BenchmarkLinkType,
        title: link.title,
        url: link.url,
        sortOrder: i,
      })),
    });
    count += t.links.length;
  }

  return count;
}

async function runImport(json: CatalogJson, prisma: PrismaClient): Promise<void> {
  const summary = {
    dictEntries: 0,
    benchmarksUpserted: 0,
    testsUpserted: 0,
    m2mRelations: 0,
    childRecords: 0,
    metricsLinked: 0,
  };

  await prisma.$transaction(
    async (tx) => {
      const maps = await upsertDicts(tx, json);
      const tax = json.taxonomy;
      summary.dictEntries =
        tax.MacroGroup.length +
        tax.SubGroup.length +
        tax.AbilityTaxon.length +
        tax.TaskType.length +
        tax.Modality.length +
        tax.Language.length +
        tax.Difficulty.length +
        tax.Domain.length +
        tax.Subdomain.length;

      const benchmarkMap = new Map<string, string>();
      for (const b of json.Benchmark) {
        const nameEn = normalizeText(b.nameEn);
        const row = await tx.benchmark.upsert({
          where: { nameEn },
          update: {
            name: normalizeText(b.name),
            description: emptyToNull(b.description),
            descriptionEn: emptyToNull(b.descriptionEn),
            deletedAt: null,
          },
          create: {
            name: normalizeText(b.name),
            nameEn,
            description: emptyToNull(b.description),
            descriptionEn: emptyToNull(b.descriptionEn),
          },
          select: { id: true },
        });
        benchmarkMap.set(normalizeDbKey(b.name), row.id);
        if (normalizeDbKey(b.nameEn) !== normalizeDbKey(b.name)) {
          benchmarkMap.set(normalizeDbKey(b.nameEn), row.id);
        }
        summary.benchmarksUpserted++;
      }

      for (const t of json.BenchmarkTest) {
        const benchmarkId = benchmarkMap.get(normalizeDbKey(t.benchmark))!;
        const nameEn = normalizeText(t.nameEn);
        const validationStatus = emptyToNull(
          t.validationStatus,
        ) as BenchmarkValidationStatus | null;

        const scalarData = {
          benchmarkId,
          name: normalizeText(t.name),
          nameEn,
          slug: emptyToNull(t.slug?.trim()),
          description: emptyToNull(t.description),
          descriptionEn: emptyToNull(t.descriptionEn),
          shortDescription: emptyToNull(t.shortDescription),
          taskDescription: emptyToNull(t.taskDescription),
          instructions: emptyToNull(t.instructions),
          instructionsEn: emptyToNull(t.instructionsEn),
          codebaseName: emptyToNull(t.codebaseName),
          codebaseUrl: emptyToNull(t.codebaseUrl),
          macroGroupId: t.macroGroup
            ? (maps.macroGroupMap.get(normalizeDbKey(t.macroGroup)) ?? null)
            : null,
          taskTypeId: t.taskType
            ? (maps.taskTypeMap.get(normalizeDbKey(t.taskType)) ?? null)
            : null,
          languageId: t.language
            ? (maps.languageMap.get(normalizeDbKey(t.language)) ?? null)
            : null,
          difficultyId: t.difficulty
            ? (maps.difficultyMap.get(normalizeDbKey(t.difficulty)) ?? null)
            : null,
          confidenceScore: t.confidenceScore ?? null,
          confidentialityLevel: emptyToNull(t.confidentialityLevel),
          knowledgeLevel: emptyToNull(t.knowledgeLevel),
          importance: emptyToNull(t.importance),
          importanceComment: emptyToNull(t.importanceComment),
          contextFieldFormat: emptyToNull(t.contextFieldFormat),
          answerFieldFormat: emptyToNull(t.answerFieldFormat),
          evaluationLogic: emptyToNull(t.evaluationLogic),
          humanBaseline: t.humanBaseline ?? null,
          humanBaselineNotes: emptyToNull(t.humanBaselineNotes),
          recommendedMetricsDescription: emptyToNull(t.recommendedMetricsDescription),
          requiredGigaChatQualityLevel: emptyToNull(t.requiredGigaChatQualityLevel),
          sizeInSamples: t.sizeInSamples ?? null,
          medianSampleSizeWords: t.medianSampleSizeWords ?? null,
          requestLenMin: t.requestLenMin ?? null,
          requestLenMedian: t.requestLenMedian ?? null,
          requestLenMax: t.requestLenMax ?? null,
          responseLenMin: t.responseLenMin ?? null,
          responseLenMedian: t.responseLenMedian ?? null,
          responseLenMax: t.responseLenMax ?? null,
          isDifficultyAutoCalculated: t.isDifficultyAutoCalculated,
          difficultyCalculationComment: emptyToNull(t.difficultyCalculationComment),
          gigaMetricsCodebaseUrl: emptyToNull(t.gigaMetricsCodebaseUrl),
          gigaMetricsAdapterName: emptyToNull(t.gigaMetricsAdapterName),
          gigaMetricsSetUrl: emptyToNull(t.gigaMetricsSetUrl),
          gigaMetricsLaunchCommand: emptyToNull(t.gigaMetricsLaunchCommand),
          validationStatus,
          isGenerated: t.isGenerated,
          jiraTicketId: emptyToNull(t.jiraTicketId),
          generatedAt: t.generatedAt ? new Date(t.generatedAt) : null,
          deletedAt: null,
        };

        const testRow = await tx.benchmarkTest.upsert({
          where: { benchmarkId_nameEn: { benchmarkId, nameEn } },
          update: scalarData,
          create: scalarData,
          select: { id: true },
        });

        summary.m2mRelations += await replaceM2m(tx, testRow.id, t, maps);
        summary.metricsLinked += await replaceMetrics(tx, testRow.id, t.metrics);
        summary.childRecords += await replaceChildren(tx, testRow.id, t);
        summary.testsUpserted++;
      }
    },
    { timeout: 60_000, maxWait: 10_000 },
  );

  console.log('\n✓ Import complete');
  console.log(`  dict entries   : ${summary.dictEntries}`);
  console.log(`  benchmarks     : ${summary.benchmarksUpserted}`);
  console.log(`  tests          : ${summary.testsUpserted}`);
  console.log(`  m2m relations  : ${summary.m2mRelations}`);
  console.log(`  child records  : ${summary.childRecords}`);
  console.log(`  metrics linked : ${summary.metricsLinked}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const fileIdx = args.indexOf('--file');
  const file = fileIdx !== -1 ? (args[fileIdx + 1] ?? null) : null;
  const dryRun = args.includes('--dry-run');
  const apply = args.includes('--apply');

  if (!file) {
    console.error('Error: --file <path> is required');
    process.exit(1);
  }
  if (!dryRun && !apply) {
    console.error('Error: specify --dry-run or --apply');
    process.exit(1);
  }
  if (dryRun && apply) {
    console.error('Error: cannot use both --dry-run and --apply');
    process.exit(1);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.resolve(file), 'utf-8'));
  } catch (e) {
    console.error('Error reading JSON:', e instanceof Error ? e.message : e);
    process.exit(1);
  }

  console.log(`Mode : ${dryRun ? '--dry-run' : '--apply'}`);
  console.log(`File : ${file}`);

  console.log('Validating structure...');
  const { errors: structErrors, json } = validateStructure(raw);
  if (structErrors.length) {
    console.error(`\n✗ Structural validation failed (${structErrors.length} error(s)):`);
    structErrors.forEach((e) => console.error(`  • ${e}`));
    process.exit(1);
  }
  console.log('✓ Structure valid');

  console.log('Validating references and duplicates...');
  const refErrors = validateReferences(json!);
  if (refErrors.length) {
    console.error(`\n✗ Reference/duplicate validation failed (${refErrors.length} error(s)):`);
    refErrors.forEach((e) => console.error(`  • ${e}`));
    process.exit(1);
  }
  console.log('✓ References and duplicates valid');

  if (dryRun) {
    const tax = json!.taxonomy;
    console.log('\nDry-run summary (nothing written).');
    console.log(
      'Note: dry-run is file-only in v1 — validates structure, duplicates, and references',
    );
    console.log('inside the file, but does not compare against the current database state.');
    console.log(`  MacroGroup    : ${tax.MacroGroup.length}`);
    console.log(`  SubGroup      : ${tax.SubGroup.length}`);
    console.log(`  AbilityTaxon  : ${tax.AbilityTaxon.length}`);
    console.log(`  TaskType      : ${tax.TaskType.length}`);
    console.log(`  Modality      : ${tax.Modality.length}`);
    console.log(`  Language      : ${tax.Language.length}`);
    console.log(`  Difficulty    : ${tax.Difficulty.length}`);
    console.log(`  Domain        : ${tax.Domain.length}`);
    console.log(`  Subdomain     : ${tax.Subdomain.length}`);
    console.log(`  Benchmark     : ${json!.Benchmark.length}`);
    console.log(`  BenchmarkTest : ${json!.BenchmarkTest.length}`);
    return;
  }

  const connectionString = process.env.DB_URL;
  if (!connectionString) {
    console.error('Error: DB_URL env variable is not set');
    process.exit(1);
  }

  const adapter = new PrismaPg({ connectionString });
  const prisma = new PrismaClient({ adapter });

  try {
    await runImport(json!, prisma);
  } catch (e) {
    console.error('\n✗ Import failed:', e instanceof Error ? e.message : e);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

void main();
