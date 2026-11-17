import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { BenchmarkCommandReceiptDto } from '@/benchmark-service/integration/benchmark-command-receipt.dto';
import { BenchmarkRemoteWriteService } from '@/benchmark-service/integration/benchmark-remote-write.service';
import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { BenchmarkValidationStatus, Prisma } from '@/generated/prisma/client';
import { CatalogEntryCreateContext } from '../catalog-entry/catalog-entry-create-context';
import { CatalogTestProjectionQueryService } from '../projection/catalog-test-projection-query.service';
import { SettingsAggregateService } from '../settings/settings-aggregate.service';
import { canonicalAbilityTags, localizeTaxonomyRef, taxonomyKey, taxonomyNames, TaxonomyGroup } from '../settings/taxonomy-labels';
import { BenchmarkTestReadScope } from './benchmark-test-read-scope';
import { BenchmarkTestQueryDto } from './dto/benchmarkTestQuery.dto';
import { CreateBenchmarkTestDto } from './dto/createBenchmarkTest.dto';
import { UpdateBenchmarkTestDto } from './dto/updateBenchmarkTest.dto';
import { BenchmarkTestFilterOptionsType, BenchmarkType } from './types';

const canonicalUuid = (id: string): string => isUUID(id) ? id.toLowerCase() : id;

@Injectable()
export class BenchmarkTestService {
  constructor(
    private readonly projectionQuery: CatalogTestProjectionQueryService,
    private readonly remoteWrites: BenchmarkRemoteWriteService,
    private readonly settingsAggregate: SettingsAggregateService
  ) {}

  findAllBenchmark(
    query: BenchmarkTestQueryDto
  ): Promise<InfiniteDataResponseType<BenchmarkType>> {
    return this.projectionQuery.findAll(query, BenchmarkTestReadScope.Public);
  }

  findAllForManagement(
    query: BenchmarkTestQueryDto
  ): Promise<InfiniteDataResponseType<BenchmarkType>> {
    return this.projectionQuery.findAll(query, BenchmarkTestReadScope.Management);
  }

  findPublishedBenchmarkById(id: string): Promise<BenchmarkType> {
    return this.findProjectionById(
      id,
      BenchmarkTestReadScope.Public
    );
  }

  findBenchmarkById(id: string): Promise<BenchmarkType> {
    return this.findProjectionById(
      id,
      BenchmarkTestReadScope.Management
    );
  }

  async createBenchmark(
    dto: CreateBenchmarkTestDto,
    catalogEntry?: CatalogEntryCreateContext,
    tx?: Prisma.TransactionClient
  ): Promise<BenchmarkType | BenchmarkCommandReceiptDto> {
    const normalized = this.normalizeCreate(await this.resolveTaxonomy(dto));
    if (tx) return this.remoteWrites.createTest(normalized, catalogEntry, tx);
    return this.remoteWrites.createTest(normalized, catalogEntry);
  }

  createSubmission(
    dto: CreateBenchmarkTestDto,
    authorId: string,
    sourceConversationId?: string,
    tx?: Prisma.TransactionClient
  ): Promise<BenchmarkType | BenchmarkCommandReceiptDto> {
    const entry = {
      status: BenchmarkValidationStatus.validation,
      authorId,
      sourceConversationId,
    };
    return tx ? this.createBenchmark(dto, entry, tx) : this.createBenchmark(dto, entry);
  }

  async updateBenchmarkById(
    id: string,
    dto: UpdateBenchmarkTestDto
  ): Promise<BenchmarkType | BenchmarkCommandReceiptDto> {
    const normalized = this.normalizeUpdate(await this.resolveTaxonomy(dto, id));
    return this.remoteWrites.updateTest(id, normalized);
  }

  restoreBenchmarkById(
    id: string
  ): Promise<BenchmarkType | BenchmarkCommandReceiptDto> {
    return this.remoteWrites.restoreTest(id);
  }

  softDeleteBenchmarkById(
    id: string
  ): Promise<void | BenchmarkCommandReceiptDto> {
    return this.remoteWrites.deleteTest(id);
  }

  async getFilterOptions(): Promise<BenchmarkTestFilterOptionsType> {
    const [settings, strings] = await Promise.all([
      this.settingsAggregate.getAll(),
      this.projectionQuery.getPublishedStringFilterOptions(),
    ]);
    return {
      macroGroups: settings.taxonomy.macroGroups,
      subGroups: settings.taxonomy.subGroups.map(
        ({ id, name, nameEn, macroGroupId }) => ({
          id,
          name,
          nameEn,
          macroGroupId: macroGroupId!,
        })
      ),
      abilityTaxons: settings.taxonomy.abilityTaxons,
      taskTypes: settings.parameters.taskTypes,
      modalities: settings.parameters.modalities,
      languages: settings.parameters.languages,
      difficulties: settings.parameters.difficulties,
      capabilities: settings.parameters.capabilities,
      domains: settings.domains.domains,
      subdomains: settings.domains.subdomains.map(
        ({ id, name, nameEn, domainId }) => ({
          id,
          name,
          nameEn,
          domainId: domainId!,
        })
      ),
      ...strings,
    };
  }

  private async findProjectionById(
    id: string,
    scope: BenchmarkTestReadScope
  ): Promise<BenchmarkType> {
    const test = await this.projectionQuery.findById(id, scope);
    if (!test) {
      throw new NotFoundException(`Benchmark with id "${id}" was not found`);
    }
    return test;
  }

  private normalizeCreate(dto: CreateBenchmarkTestDto): CreateBenchmarkTestDto {
    return {
      ...dto,
      ...this.dedupTopLevelIds(dto),
      suiteId: canonicalUuid(dto.suiteId),
      datasetSubsamples: dto.datasetSubsamples,
    };
  }

  private normalizeUpdate(dto: UpdateBenchmarkTestDto): UpdateBenchmarkTestDto {
    return {
      ...dto,
      ...this.dedupTopLevelIds(dto),
      suiteId: dto.suiteId === undefined ? undefined : canonicalUuid(dto.suiteId),
      datasetSubsamples: dto.datasetSubsamples,
    };
  }

  private dedupTopLevelIds(
    dto: CreateBenchmarkTestDto | UpdateBenchmarkTestDto
  ) {
    return {
      macroGroupId: dto.macroGroupId ? canonicalUuid(dto.macroGroupId) : dto.macroGroupId,
      taskTypeId: dto.taskTypeId ? canonicalUuid(dto.taskTypeId) : dto.taskTypeId,
      languageId: dto.languageId ? canonicalUuid(dto.languageId) : dto.languageId,
      difficultyId: dto.difficultyId ? canonicalUuid(dto.difficultyId) : dto.difficultyId,
      skills: this.unique(dto.skills),
      abilityTags: dto.abilityTags === undefined ? undefined : canonicalAbilityTags(dto.abilityTags),
      metrics: this.unique(
        dto.metrics
          ?.map((metric) => metric.trim())
          .filter((metric) => 0 < metric.length)
      ),
      subGroupIds: this.unique(dto.subGroupIds?.map(canonicalUuid)),
      abilityTaxonIds: this.unique(dto.abilityTaxonIds?.map(canonicalUuid)),
      domainIds: this.unique(dto.domainIds?.map(canonicalUuid)),
      subdomainIds: this.unique(dto.subdomainIds?.map(canonicalUuid)),
      modalityIds: this.unique(dto.modalityIds?.map(canonicalUuid)),
      capabilityIds: this.unique(dto.capabilityIds?.map(canonicalUuid)),
    };
  }

  private unique(ids: string[] | undefined): string[] | undefined {
    return ids === undefined ? undefined : [...new Set(ids)];
  }

  private async resolveTaxonomy<T extends CreateBenchmarkTestDto | UpdateBenchmarkTestDto>(dto: T, testId?: string): Promise<T> {
    const { macroGroup, subGroups, abilityTaxons, ...payload } = dto;
    if (macroGroup === undefined && subGroups === undefined && abilityTaxons === undefined) return payload as T;
    const { taxonomy } = await this.settingsAggregate.getAll();
    const resolve = (group: TaxonomyGroup, value: string, rows: { id: string; name: string; nameEn: string }[]) => {
      const keys = new Set([taxonomyKey(value), taxonomyKey(taxonomyNames(group, value)?.nameEn ?? value)]);
      const matches = rows.filter((row) => {
        const translated = localizeTaxonomyRef(group, row);
        return [row.name, row.nameEn, translated.name, translated.nameEn].some((name) => keys.has(taxonomyKey(name)));
      });
      if (matches.length !== 1) throw new BadRequestException(`Unknown or ambiguous ${group} value: ${value}`);
      return matches[0].id;
    };
    const assign = (field: 'macroGroupId' | 'subGroupIds' | 'abilityTaxonIds', value: string | string[] | null) => {
      const existing = payload[field];
      const comparable = (item: typeof existing) => JSON.stringify(Array.isArray(item)
        ? [...new Set(item.map((id) => id.toLowerCase()))].sort()
        : item?.toLowerCase() ?? item);
      if (existing !== undefined && comparable(existing) !== comparable(value)) {
        throw new BadRequestException(`Conflicting taxonomy name and ${field}`);
      }
      Object.assign(payload, { [field]: value });
    };
    if (macroGroup !== undefined) assign('macroGroupId', null === macroGroup ? null : resolve('macroGroups', macroGroup, taxonomy.macroGroups));
    if (subGroups !== undefined) {
      let parentId = payload.macroGroupId;
      if (parentId === undefined && subGroups.length && testId) {
        parentId = (await this.findBenchmarkById(testId)).macroGroup?.id ?? null;
      }
      assign('subGroupIds', subGroups.map((value) => resolve('subGroups', value, taxonomy.subGroups.filter((row) => row.macroGroupId?.toLowerCase() === parentId?.toLowerCase()))));
    }
    if (abilityTaxons !== undefined) assign('abilityTaxonIds', abilityTaxons.map((value) => resolve('abilityTaxons', value, taxonomy.abilityTaxons)));
    return payload as T;
  }

}
