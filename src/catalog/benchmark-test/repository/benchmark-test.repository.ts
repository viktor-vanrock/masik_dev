import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { SortDirection } from '@/common/enums/sortDirection.enum';
import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { Prisma } from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { DictionaryValidator } from '../dictionary-validator';
import {
  BenchmarkSortColumn,
  BenchmarkTestQueryDto,
} from '../dto/benchmarkTestQuery.dto';
import { CreateBenchmarkTestDto } from '../dto/createBenchmarkTest.dto';
import { UpdateBenchmarkTestDto } from '../dto/updateBenchmarkTest.dto';
import {
  benchmarkTestFullInclude,
  BenchmarkTestFilterOptionsType,
  BenchmarkTestWithRelations,
} from '../types';
import { IBenchmarkTestRepository } from './benchmark-test.repository.interface';

const activeTestWhere = {
  deletedAt: null,
  benchmark: { deletedAt: null },
} as const;

const activeJoinWhere = { test: activeTestWhere } as const;

@Injectable()
export class BenchmarkTestRepository implements IBenchmarkTestRepository {
  private readonly logger = new Logger(BenchmarkTestRepository.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dictionaryValidator: DictionaryValidator
  ) {}

  async findAllBenchmark(
    query: BenchmarkTestQueryDto
  ): Promise<InfiniteDataResponseType<BenchmarkTestWithRelations>> {
    const where = this.buildTestWhere(query);
    const orderBy = this.buildOrderBy(query);
    const skip = (query.page - 1) * query.limit;

    const [data, total] = await this.prisma.$transaction([
      this.prisma.benchmarkTest.findMany({
        where,
        include: benchmarkTestFullInclude,
        orderBy,
        skip,
        take: query.limit,
      }),
      this.prisma.benchmarkTest.count({ where }),
    ]);

    return { data, total };
  }

  async findBenchmarkById(
    id: string
  ): Promise<Nullable<BenchmarkTestWithRelations>> {
    return this.prisma.benchmarkTest.findFirst({
      where: { id, ...activeTestWhere },
      include: benchmarkTestFullInclude,
    });
  }

  async createBenchmark(
    data: CreateBenchmarkTestDto
  ): Promise<BenchmarkTestWithRelations> {
    const test = await this.prisma.$transaction((tx) =>
      this.createBenchmarkInTransaction(tx, data)
    );
    this.logger.log(`Benchmark test created: id="${test.id}"`);
    return test;
  }

  // Deployment imports use the same mapping/validation inside their locked
  // transaction. Embeddings are built only after that transaction commits.
  async createBenchmarkInTransaction(
    tx: Prisma.TransactionClient,
    data: CreateBenchmarkTestDto
  ): Promise<BenchmarkTestWithRelations> {
    await this.assertBenchmarkSuiteExists(tx, data.suiteId);
    await this.dictionaryValidator.validate(tx, data);

    const created = await tx.benchmarkTest.create({
      data: this.toCreateTestInput(data, data.suiteId),
      include: benchmarkTestFullInclude,
    });

    await this.replaceMetrics(tx, created.id, data.metrics);

    if (data.subDatasets?.length) {
      for (const subset of created.subDatasets) {
        const dtoSubset = data.subDatasets.find(
          (s) => s.name === subset.name
        );
        if (dtoSubset?.examples?.length) {
          await tx.benchmarkExample.createMany({
            data: dtoSubset.examples.map((example, index) => ({
              testId: created.id,
              subsetId: subset.id,
              input: example.input,
              output: example.output,
              explanation: example.explanation,
              sortOrder: index,
            })),
          });
        }
      }
    }

    return tx.benchmarkTest.findUniqueOrThrow({
      where: { id: created.id },
      include: benchmarkTestFullInclude,
    });
  }

  async updateBenchmarkById(
    id: string,
    data: UpdateBenchmarkTestDto
  ): Promise<BenchmarkTestWithRelations> {
    const test = await this.prisma.$transaction(async (tx) => {
      if (data.suiteId !== undefined) {
        await this.assertBenchmarkSuiteExists(tx, data.suiteId);
      }
      await this.dictionaryValidator.validate(tx, data);

      await tx.benchmarkTest.update({
        where: { id },
        data: this.toUpdateScalarInput(data),
      });

      await this.replaceRelations(tx, id, data);

      return tx.benchmarkTest.findUniqueOrThrow({
        where: { id },
        include: benchmarkTestFullInclude,
      });
    });

    this.logger.log(`Benchmark test updated: id="${test.id}"`);
    return test;
  }

  async softDeleteBenchmarkById(id: string): Promise<void> {
    await this.prisma.benchmarkTest.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    this.logger.log(`Benchmark test soft deleted: id="${id}"`);
  }

  async findDeletedByIdentity(
    benchmarkId: string,
    name: string,
    nameEn: string
  ): Promise<Nullable<{ id: string; name: string; nameEn: string }>> {
    return this.prisma.benchmarkTest.findFirst({
      where: {
        benchmarkId,
        deletedAt: { not: null },
        OR: [{ name }, { nameEn }],
      },
      select: { id: true, name: true, nameEn: true },
    });
  }

  async findByIdIncludingDeleted(id: string): Promise<Nullable<BenchmarkTestWithRelations>> {
    return this.prisma.benchmarkTest.findFirst({
      where: { id },
      include: benchmarkTestFullInclude,
    });
  }

  async restoreBenchmarkById(id: string): Promise<BenchmarkTestWithRelations> {
    const restored = await this.prisma.benchmarkTest.update({
      where: { id },
      data: { deletedAt: null },
      include: benchmarkTestFullInclude,
    });
    this.logger.log(`Benchmark test restored: id="${id}"`);
    return restored;
  }

  async getFilterOptions(): Promise<BenchmarkTestFilterOptionsType> {
    const dictRefSelect = { id: true, name: true, nameEn: true } as const;
    const subGroupSelect = { ...dictRefSelect, macroGroupId: true } as const;
    const subdomainSelect = { ...dictRefSelect, domainId: true } as const;
    const dictWhere = { deletedAt: null };
    const dictOrder = [{ name: 'asc' as const }];

    const [
      macroGroups,
      subGroups,
      abilityTaxons,
      domains,
      subdomains,
      languages,
      difficulties,
      taskTypes,
      modalities,
      capabilities,
      skillsRows,
      abilityTagsRows,
    ] = await this.prisma.$transaction([
      this.prisma.dictMacroGroup.findMany({ where: dictWhere, select: dictRefSelect, orderBy: dictOrder }),
      this.prisma.dictSubGroup.findMany({ where: dictWhere, select: subGroupSelect, orderBy: dictOrder }),
      this.prisma.dictAbilityTaxon.findMany({ where: dictWhere, select: dictRefSelect, orderBy: dictOrder }),
      this.prisma.dictDomain.findMany({ where: dictWhere, select: dictRefSelect, orderBy: dictOrder }),
      this.prisma.dictSubdomain.findMany({ where: dictWhere, select: subdomainSelect, orderBy: dictOrder }),
      this.prisma.dictLanguage.findMany({ where: dictWhere, select: dictRefSelect, orderBy: dictOrder }),
      this.prisma.dictDifficulty.findMany({ where: dictWhere, select: dictRefSelect, orderBy: dictOrder }),
      this.prisma.dictTaskType.findMany({ where: dictWhere, select: dictRefSelect, orderBy: dictOrder }),
      this.prisma.dictModality.findMany({ where: dictWhere, select: dictRefSelect, orderBy: dictOrder }),
      this.prisma.dictCapability.findMany({ where: dictWhere, select: dictRefSelect, orderBy: dictOrder }),
      this.prisma.benchmarkTestSkill.findMany({
        where: activeJoinWhere,
        distinct: ['skill'],
        select: { skill: true },
      }),
      this.prisma.benchmarkTestAbilityTag.findMany({
        where: activeJoinWhere,
        distinct: ['tag'],
        select: { tag: true },
      }),
    ]);

    return {
      macroGroups,
      subGroups,
      abilityTaxons,
      domains,
      subdomains,
      languages,
      difficulties,
      taskTypes,
      modalities,
      capabilities,
      skills: this.cleanSort(skillsRows.map((r) => r.skill)),
      abilityTags: this.cleanSort(abilityTagsRows.map((r) => r.tag)),
    };
  }

  private cleanSort(values: Array<string | null>): string[] {
    return values
      .filter((value): value is string => Boolean(value))
      .sort((a, b) => a.localeCompare(b));
  }

  private async assertBenchmarkSuiteExists(
    tx: Prisma.TransactionClient,
    suiteId: string
  ): Promise<void> {
    const suite = await tx.benchmark.findFirst({
      where: { id: suiteId, deletedAt: null },
      select: { id: true },
    });

    if (!suite) {
      throw new BadRequestException(
        `Benchmark suite with id "${suiteId}" was not found`
      );
    }
  }

  buildTestWhere(
    query: BenchmarkTestQueryDto
  ): Prisma.BenchmarkTestWhereInput {
    const where = this.buildTestWhereWithoutSearch(query);

    if (query.search) {
      where.OR = [
        { name: { contains: query.search, mode: 'insensitive' } },
        { nameEn: { contains: query.search, mode: 'insensitive' } },
        { description: { contains: query.search, mode: 'insensitive' } },
        { descriptionEn: { contains: query.search, mode: 'insensitive' } },
        { shortDescription: { contains: query.search, mode: 'insensitive' } },
        { taskDescription: { contains: query.search, mode: 'insensitive' } },
        { benchmark: { name: { contains: query.search, mode: 'insensitive' } } },
        { benchmark: { nameEn: { contains: query.search, mode: 'insensitive' } } },
      ];
    }

    return where;
  }

  buildTestWhereWithoutSearch(
    query: BenchmarkTestQueryDto
  ): Prisma.BenchmarkTestWhereInput {
    const where: Prisma.BenchmarkTestWhereInput = {
      deletedAt: null,
      benchmark: { deletedAt: null },
    };

    if (query.suiteIds?.length) {
      where.benchmarkId = { in: query.suiteIds };
    }

    if (query.macroGroupIds?.length) {
      where.macroGroupId = { in: query.macroGroupIds };
    }

    if (query.subGroupIds?.length) {
      where.subGroups = {
        some: { subGroupId: { in: query.subGroupIds } },
      };
    }

    if (query.abilityTaxonIds?.length) {
      where.abilityTaxons = {
        some: { abilityTaxonId: { in: query.abilityTaxonIds } },
      };
    }

    if (query.domainIds?.length) {
      where.domains = {
        some: { domainId: { in: query.domainIds } },
      };
    }

    if (query.subdomainIds?.length) {
      where.subdomains = {
        some: { subdomainId: { in: query.subdomainIds } },
      };
    }

    if (query.languageIds?.length) {
      where.languageId = { in: query.languageIds };
    }

    if (query.difficultyIds?.length) {
      where.difficultyId = { in: query.difficultyIds };
    }

    if (query.taskTypeIds?.length) {
      where.taskTypeId = { in: query.taskTypeIds };
    }

    if (query.modalityIds?.length) {
      where.modalities = {
        some: { modalityId: { in: query.modalityIds } },
      };
    }

    if (query.capabilityIds?.length) {
      where.capabilities = {
        some: { capabilityId: { in: query.capabilityIds } },
      };
    }

    if (query.abilityTags?.length) {
      where.abilityTags = { some: { tag: { in: query.abilityTags } } };
    }

    if (query.skills?.length) {
      where.skills = { some: { skill: { in: query.skills } } };
    }

    if (query.sizeMin !== undefined || query.sizeMax !== undefined) {
      where.sizeInSamples = {
        ...(query.sizeMin !== undefined ? { gte: query.sizeMin } : {}),
        ...(query.sizeMax !== undefined ? { lte: query.sizeMax } : {}),
      };
    }

    return where;
  }

  private buildOrderBy(
    query: BenchmarkTestQueryDto
  ): Prisma.BenchmarkTestOrderByWithRelationInput[] {
    const direction =
      query.sortDirection === SortDirection.Asc ? 'asc' : 'desc';

    const stable: Prisma.BenchmarkTestOrderByWithRelationInput = { id: 'asc' };

    switch (query.sortColumn) {
      case BenchmarkSortColumn.Name:
        return [{ name: direction }, stable];

      case BenchmarkSortColumn.SizeInSamples:
        return [{ sizeInSamples: direction }, stable];

      case BenchmarkSortColumn.Difficulty:
        return [{ difficulty: { name: direction } }, stable];

      case BenchmarkSortColumn.Language:
        return [{ language: { name: direction } }, stable];

      case BenchmarkSortColumn.CreatedAt:
      default:
        return [{ createdAt: direction }, stable];
    }
  }

  private toCreateTestInput(
    dto: CreateBenchmarkTestDto,
    benchmarkId: string
  ): Prisma.BenchmarkTestCreateInput {
    return {
      benchmark: { connect: { id: benchmarkId } },
      name: dto.name,
      nameEn: dto.nameEn,
      description: dto.description,
      descriptionEn: dto.descriptionEn,
      shortDescription: dto.shortDescription,
      taskDescription: dto.taskDescription,
      instructions: dto.instructions,
      instructionsEn: dto.instructionsEn,
      codebaseName: dto.codebase?.name,
      codebaseUrl: dto.codebase?.url,

      macroGroup: dto.macroGroupId ? { connect: { id: dto.macroGroupId } } : undefined,
      taskType: dto.taskTypeId ? { connect: { id: dto.taskTypeId } } : undefined,
      language: dto.languageId ? { connect: { id: dto.languageId } } : undefined,
      difficulty: dto.difficultyId ? { connect: { id: dto.difficultyId } } : undefined,

      confidenceScore: dto.confidenceScore,
      confidentialityLevel: dto.confidentialityLevel,
      knowledgeLevel: dto.knowledgeLevel,
      importance: dto.importance,
      importanceComment: dto.importanceComment,
      contextFieldFormat: dto.contextFieldFormat,
      answerFieldFormat: dto.answerFieldFormat,
      evaluationLogic: dto.evaluationLogic,
      humanBaseline: dto.humanBaseline,
      humanBaselineNotes: dto.humanBaselineNotes,
      recommendedMetricsDescription: dto.recommendedMetricsDescription,
      requiredGigaChatQualityLevel: dto.requiredGigaChatQualityLevel,
      sizeInSamples: dto.sizeInSamples,
      medianSampleSizeWords: dto.medianSampleSizeWords,
      requestLenMin: dto.requestLengthDist?.min,
      requestLenMedian: dto.requestLengthDist?.median,
      requestLenMax: dto.requestLengthDist?.max,
      responseLenMin: dto.responseLengthDist?.min,
      responseLenMedian: dto.responseLengthDist?.median,
      responseLenMax: dto.responseLengthDist?.max,
      isDifficultyAutoCalculated: dto.isDifficultyAutoCalculated ?? false,
      difficultyCalculationComment: dto.difficultyCalculationComment,
      gigaMetricsCodebaseUrl: dto.gigaMetricsCodebaseUrl,
      gigaMetricsAdapterName: dto.gigaMetricAdapterName,
      gigaMetricsSetUrl: dto.gigaMetricSetUrl,
      gigaMetricsLaunchCommand: dto.gigaMetricLaunchCommand,
      validationStatus: dto.validationStatus,
      isGenerated: dto.isGenerated ?? false,
      jiraTicketId: dto.jiraTicketId,

      skills: { create: this.toSkillCreateInput(dto.skills) },
      abilityTags: { create: this.toAbilityTagCreateInput(dto.abilityTags) },

      subGroups: { create: this.toFkJoinCreate(dto.subGroupIds, 'subGroupId') },
      abilityTaxons: { create: this.toFkJoinCreate(dto.abilityTaxonIds, 'abilityTaxonId') },
      domains: { create: this.toFkJoinCreate(dto.domainIds, 'domainId') },
      subdomains: { create: this.toFkJoinCreate(dto.subdomainIds, 'subdomainId') },
      modalities: { create: this.toFkJoinCreate(dto.modalityIds, 'modalityId') },
      capabilities: { create: this.toFkJoinCreate(dto.capabilityIds, 'capabilityId') },

      examples: {
        create: dto.examples?.map((example, index) => ({
          input: example.input,
          output: example.output,
          explanation: example.explanation,
          sortOrder: index,
        })),
      },

      references: {
        create: dto.references?.map((reference, index) => ({
          title: reference.title,
          url: reference.url,
          sortOrder: index,
        })),
      },

      links: {
        create: dto.links?.map((link, index) => ({
          type: link.type,
          title: link.title,
          url: link.url,
          sortOrder: index,
        })),
      },

      subDatasets: {
        create: dto.subDatasets?.map((subset, index) => ({
          name: subset.name,
          nameEn: subset.nameEn,
          description: subset.description,
          split: subset.split,
          taskType: subset.taskTypeId ? { connect: { id: subset.taskTypeId } } : undefined,
          sizeInSamples: subset.sizeInSamples,
          medianSampleSizeWords: subset.medianSampleSizeWords,
          requestLenMin: subset.requestLengthDist?.min,
          requestLenMedian: subset.requestLengthDist?.median,
          requestLenMax: subset.requestLengthDist?.max,
          responseLenMin: subset.responseLengthDist?.min,
          responseLenMedian: subset.responseLengthDist?.median,
          responseLenMax: subset.responseLengthDist?.max,
          sortOrder: index,
          domains: { create: this.toSubsetFkJoinCreate(subset.domainIds, 'domainId') },
          subdomains: { create: this.toSubsetFkJoinCreate(subset.subdomainIds, 'subdomainId') },
        })),
      },
    };
  }

  private toUpdateScalarInput(
    dto: UpdateBenchmarkTestDto
  ): Prisma.BenchmarkTestUpdateInput {
    return {
      ...(dto.suiteId !== undefined
        ? { benchmark: { connect: { id: dto.suiteId } } }
        : {}),
      name: dto.name,
      nameEn: dto.nameEn,
      description: dto.description,
      descriptionEn: dto.descriptionEn,
      shortDescription: dto.shortDescription,
      taskDescription: dto.taskDescription,
      instructions: dto.instructions,
      instructionsEn: dto.instructionsEn,
      codebaseName: dto.codebase?.name,
      codebaseUrl: dto.codebase?.url,

      ...(dto.macroGroupId !== undefined
        ? { macroGroup: { connect: { id: dto.macroGroupId } } }
        : {}),
      ...(dto.taskTypeId !== undefined
        ? { taskType: { connect: { id: dto.taskTypeId } } }
        : {}),
      ...(dto.languageId !== undefined
        ? { language: { connect: { id: dto.languageId } } }
        : {}),
      ...(dto.difficultyId !== undefined
        ? { difficulty: { connect: { id: dto.difficultyId } } }
        : {}),

      confidenceScore: dto.confidenceScore,
      confidentialityLevel: dto.confidentialityLevel,
      knowledgeLevel: dto.knowledgeLevel,
      importance: dto.importance,
      importanceComment: dto.importanceComment,
      contextFieldFormat: dto.contextFieldFormat,
      answerFieldFormat: dto.answerFieldFormat,
      evaluationLogic: dto.evaluationLogic,
      humanBaseline: dto.humanBaseline,
      humanBaselineNotes: dto.humanBaselineNotes,
      recommendedMetricsDescription: dto.recommendedMetricsDescription,
      requiredGigaChatQualityLevel: dto.requiredGigaChatQualityLevel,
      sizeInSamples: dto.sizeInSamples,
      medianSampleSizeWords: dto.medianSampleSizeWords,
      requestLenMin: dto.requestLengthDist?.min,
      requestLenMedian: dto.requestLengthDist?.median,
      requestLenMax: dto.requestLengthDist?.max,
      responseLenMin: dto.responseLengthDist?.min,
      responseLenMedian: dto.responseLengthDist?.median,
      responseLenMax: dto.responseLengthDist?.max,
      isDifficultyAutoCalculated: dto.isDifficultyAutoCalculated,
      difficultyCalculationComment: dto.difficultyCalculationComment,
      gigaMetricsCodebaseUrl: dto.gigaMetricsCodebaseUrl,
      gigaMetricsAdapterName: dto.gigaMetricAdapterName,
      gigaMetricsSetUrl: dto.gigaMetricSetUrl,
      gigaMetricsLaunchCommand: dto.gigaMetricLaunchCommand,
      validationStatus: dto.validationStatus,
      isGenerated: dto.isGenerated,
      jiraTicketId: dto.jiraTicketId,
    };
  }

  private async replaceRelations(
    tx: Prisma.TransactionClient,
    id: string,
    data: UpdateBenchmarkTestDto
  ): Promise<void> {
    await this.replaceStringSkill(tx, id, data.skills);
    await this.replaceStringAbilityTag(tx, id, data.abilityTags);

    await this.replaceFkSubGroup(tx, id, data.subGroupIds);
    await this.replaceFkAbilityTaxon(tx, id, data.abilityTaxonIds);
    await this.replaceFkDomain(tx, id, data.domainIds);
    await this.replaceFkSubdomain(tx, id, data.subdomainIds);
    await this.replaceFkModality(tx, id, data.modalityIds);
    await this.replaceFkCapability(tx, id, data.capabilityIds);

    await this.replaceMetrics(tx, id, data.metrics);

    if (data.examples !== undefined) {
      await tx.benchmarkExample.deleteMany({
        where: { testId: id, subsetId: null },
      });
      if (data.examples.length) {
        await tx.benchmarkExample.createMany({
          data: data.examples.map((example, index) => ({
            testId: id,
            input: example.input,
            output: example.output,
            explanation: example.explanation,
            sortOrder: index,
          })),
        });
      }
    }

    if (data.references !== undefined) {
      await tx.benchmarkReference.deleteMany({ where: { testId: id } });
      if (data.references.length) {
        await tx.benchmarkReference.createMany({
          data: data.references.map((reference, index) => ({
            testId: id,
            title: reference.title,
            url: reference.url,
            sortOrder: index,
          })),
        });
      }
    }

    if (data.links !== undefined) {
      await tx.benchmarkLink.deleteMany({ where: { testId: id } });
      if (data.links.length) {
        await tx.benchmarkLink.createMany({
          data: data.links.map((link, index) => ({
            testId: id,
            type: link.type,
            title: link.title,
            url: link.url,
            sortOrder: index,
          })),
        });
      }
    }

    if (data.subDatasets !== undefined) {
      await tx.datasetSubset.deleteMany({ where: { testId: id } });

      for (const [index, subset] of data.subDatasets.entries()) {
        await tx.datasetSubset.create({
          data: {
            test: { connect: { id } },
            name: subset.name,
            nameEn: subset.nameEn,
            description: subset.description,
            split: subset.split,
            taskType: subset.taskTypeId
              ? { connect: { id: subset.taskTypeId } }
              : undefined,
            sizeInSamples: subset.sizeInSamples,
            medianSampleSizeWords: subset.medianSampleSizeWords,
            requestLenMin: subset.requestLengthDist?.min,
            requestLenMedian: subset.requestLengthDist?.median,
            requestLenMax: subset.requestLengthDist?.max,
            responseLenMin: subset.responseLengthDist?.min,
            responseLenMedian: subset.responseLengthDist?.median,
            responseLenMax: subset.responseLengthDist?.max,
            sortOrder: index,
            domains: { create: this.toSubsetFkJoinCreate(subset.domainIds, 'domainId') },
            subdomains: { create: this.toSubsetFkJoinCreate(subset.subdomainIds, 'subdomainId') },
            examples: {
              create: subset.examples?.map((example, exampleIndex) => ({
                test: { connect: { id } },
                input: example.input,
                output: example.output,
                explanation: example.explanation,
                sortOrder: exampleIndex,
              })),
            },
          },
        });
      }
    }
  }

  private async replaceStringSkill(
    tx: Prisma.TransactionClient,
    testId: string,
    values: string[] | undefined
  ): Promise<void> {
    if (values === undefined) return;
    await tx.benchmarkTestSkill.deleteMany({ where: { testId } });
    if (!values.length) return;
    await tx.benchmarkTestSkill.createMany({
      data: values.map((skill, index) => ({ testId, skill, sortOrder: index })),
    });
  }

  private async replaceStringAbilityTag(
    tx: Prisma.TransactionClient,
    testId: string,
    values: string[] | undefined
  ): Promise<void> {
    if (values === undefined) return;
    await tx.benchmarkTestAbilityTag.deleteMany({ where: { testId } });
    if (!values.length) return;
    await tx.benchmarkTestAbilityTag.createMany({
      data: values.map((tag, index) => ({ testId, tag, sortOrder: index })),
    });
  }

  private async replaceFkSubGroup(
    tx: Prisma.TransactionClient,
    testId: string,
    ids: string[] | undefined
  ): Promise<void> {
    if (ids === undefined) return;
    await tx.benchmarkTestSubGroup.deleteMany({ where: { testId } });
    if (!ids.length) return;
    await tx.benchmarkTestSubGroup.createMany({
      data: ids.map((subGroupId, index) => ({ testId, subGroupId, sortOrder: index })),
    });
  }

  private async replaceFkAbilityTaxon(
    tx: Prisma.TransactionClient,
    testId: string,
    ids: string[] | undefined
  ): Promise<void> {
    if (ids === undefined) return;
    await tx.benchmarkTestAbilityTaxon.deleteMany({ where: { testId } });
    if (!ids.length) return;
    await tx.benchmarkTestAbilityTaxon.createMany({
      data: ids.map((abilityTaxonId, index) => ({ testId, abilityTaxonId, sortOrder: index })),
    });
  }

  private async replaceFkDomain(
    tx: Prisma.TransactionClient,
    testId: string,
    ids: string[] | undefined
  ): Promise<void> {
    if (ids === undefined) return;
    await tx.benchmarkTestDomain.deleteMany({ where: { testId } });
    if (!ids.length) return;
    await tx.benchmarkTestDomain.createMany({
      data: ids.map((domainId, index) => ({ testId, domainId, sortOrder: index })),
    });
  }

  private async replaceFkSubdomain(
    tx: Prisma.TransactionClient,
    testId: string,
    ids: string[] | undefined
  ): Promise<void> {
    if (ids === undefined) return;
    await tx.benchmarkTestSubdomain.deleteMany({ where: { testId } });
    if (!ids.length) return;
    await tx.benchmarkTestSubdomain.createMany({
      data: ids.map((subdomainId, index) => ({ testId, subdomainId, sortOrder: index })),
    });
  }

  private async replaceFkModality(
    tx: Prisma.TransactionClient,
    testId: string,
    ids: string[] | undefined
  ): Promise<void> {
    if (ids === undefined) return;
    await tx.benchmarkTestModality.deleteMany({ where: { testId } });
    if (!ids.length) return;
    await tx.benchmarkTestModality.createMany({
      data: ids.map((modalityId, index) => ({ testId, modalityId, sortOrder: index })),
    });
  }

  private async replaceFkCapability(
    tx: Prisma.TransactionClient,
    testId: string,
    ids: string[] | undefined
  ): Promise<void> {
    if (ids === undefined) return;
    await tx.benchmarkTestCapability.deleteMany({ where: { testId } });
    if (!ids.length) return;
    await tx.benchmarkTestCapability.createMany({
      data: ids.map((capabilityId, index) => ({ testId, capabilityId, sortOrder: index })),
    });
  }

  private toSkillCreateInput(
    values?: string[]
  ): Prisma.BenchmarkTestSkillCreateWithoutTestInput[] {
    return values?.map((skill, index) => ({ skill, sortOrder: index })) ?? [];
  }

  private toAbilityTagCreateInput(
    values?: string[]
  ): Prisma.BenchmarkTestAbilityTagCreateWithoutTestInput[] {
    return values?.map((tag, index) => ({ tag, sortOrder: index })) ?? [];
  }

  private toFkJoinCreate<TFkField extends string>(
    ids: string[] | undefined,
    fkField: TFkField
  ): Array<Record<TFkField, string> & { sortOrder: number }> {
    return (
      ids?.map((id, index) => ({
        [fkField]: id,
        sortOrder: index,
      })) as Array<Record<TFkField, string> & { sortOrder: number }>
    ) ?? [];
  }


  private toSubsetFkJoinCreate<TFkField extends string>(
    ids: string[] | undefined,
    fkField: TFkField
  ): Array<Record<TFkField, string> & { sortOrder: number }> {
    return (
      ids?.map((id, index) => ({
        [fkField]: id,
        sortOrder: index,
      })) as Array<Record<TFkField, string> & { sortOrder: number }>
    ) ?? [];
  }

  private async replaceMetrics(
    tx: Prisma.TransactionClient,
    testId: string,
    metricNames?: string[]
  ): Promise<void> {
    if (metricNames === undefined) return;

    await tx.benchmarkTestMetric.deleteMany({ where: { testId } });

    if (!metricNames.length) return;

    const { priorityId, directionId } =
      await this.ensureDefaultMetricLookups(tx);

    for (const [index, name] of metricNames.entries()) {
      const metric = await tx.metricDefinition.upsert({
        where: { name },
        update: {},
        create: {
          name,
          displayName: name,
          priority: { connect: { id: priorityId } },
          direction: { connect: { id: directionId } },
          metadata: {},
        },
        select: { id: true },
      });

      await tx.benchmarkTestMetric.create({
        data: { testId, metricId: metric.id, sortOrder: index },
      });
    }
  }

  private async ensureDefaultMetricLookups(
    tx: Prisma.TransactionClient
  ): Promise<{ priorityId: string; directionId: string }> {
    const priority = await tx.metricPriorityLookup.upsert({
      where: { code: 'primary' },
      update: {},
      create: {
        code: 'primary',
        name: 'Primary',
        description: 'Default primary metric priority',
      },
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

    return { priorityId: priority.id, directionId: direction.id };
  }
}
