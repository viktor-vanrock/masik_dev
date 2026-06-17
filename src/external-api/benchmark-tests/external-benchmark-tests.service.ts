import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { SortDirection } from '@/common/enums/sortDirection.enum';
import {
  Prisma,
} from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { ExternalBenchmarkTestListResponseDto, ExternalBenchmarkTestDto } from './dto/externalBenchmarkTestResponseDto.dto';
import { ExternalBenchmarkTestSearchDto, ExternalBenchmarkTestSortColumn, ExternalNumberRangeDto, ExternalDateRangeDto } from './dto/externalBenchmarkTestSearchDto.dto';
import { ExternalAvailableFieldsResponseDto, ExternalFieldValuesResponseDto } from './dto/externalFieldValuesResponseDto.dto';
import { ExternalBenchmarkTestsMapper } from './external-benchmark-tests.mapper';
import {
  EXTERNAL_BENCHMARK_TEST_FIELDS,
  ExternalBenchmarkTestField,
  externalBenchmarkTestInclude,
} from './types';

@Injectable()
export class ExternalBenchmarkTestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mapper: ExternalBenchmarkTestsMapper
  ) {}

  async search(
    dto: ExternalBenchmarkTestSearchDto
  ): Promise<ExternalBenchmarkTestListResponseDto> {
    const page = dto.pagination?.page ?? 1;
    const limit = dto.pagination?.limit ?? 50;
    const skip = (page - 1) * limit;

    const where = this.buildWhere(dto);
    const orderBy = this.buildOrderBy(dto);

    const [data, total] = await this.prisma.$transaction([
      this.prisma.benchmarkTest.findMany({
        where,
        include: externalBenchmarkTestInclude,
        orderBy,
        skip,
        take: limit,
      }),
      this.prisma.benchmarkTest.count({ where }),
    ]);

    return {
      data: this.mapper.toDtoList(data),
      total,
      page,
      limit,
    };
  }

  async findById(id: string): Promise<ExternalBenchmarkTestDto> {
    const test = await this.prisma.benchmarkTest.findFirst({
      where: {
        id,
        deletedAt: null,
        benchmark: {
          deletedAt: null,
        },
      },
      include: externalBenchmarkTestInclude,
    });

    if (!test) {
      throw new NotFoundException(
        `Benchmark test with id "${id}" was not found`
      );
    }

    return this.mapper.toDto(test);
  }

  getAvailableFields(): ExternalAvailableFieldsResponseDto {
    return {
      fields: EXTERNAL_BENCHMARK_TEST_FIELDS,
    };
  }

  async getFieldValues(
    field: string
  ): Promise<ExternalFieldValuesResponseDto> {
    if (!EXTERNAL_BENCHMARK_TEST_FIELDS.includes(field as ExternalBenchmarkTestField)) {
      throw new BadRequestException(
        `Unsupported field "${field}". Use GET /external/v1/benchmark-tests/fields to see available fields.`
      );
    }

    const values = await this.findDistinctValues(field as ExternalBenchmarkTestField);

    return {
      field,
      values,
    };
  }

  private buildWhere(
    dto: ExternalBenchmarkTestSearchDto
  ): Prisma.BenchmarkTestWhereInput {
    const filters = dto.filters;

    const where: Prisma.BenchmarkTestWhereInput = {
      deletedAt: null,
      benchmark: {
        deletedAt: null,
      },
    };

    if (!filters) return where;

    if (this.hasText(filters.search)) {
      const search = filters.search.trim();

      const or: Prisma.BenchmarkTestWhereInput[] = [
        { name: { contains: search, mode: 'insensitive' } },
        { nameEn: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
        { descriptionEn: { contains: search, mode: 'insensitive' } },
        { shortDescription: { contains: search, mode: 'insensitive' } },
        { taskDescription: { contains: search, mode: 'insensitive' } },
        {
          benchmark: {
            name: { contains: search, mode: 'insensitive' },
          },
        },
        {
          benchmark: {
            nameEn: { contains: search, mode: 'insensitive' },
          },
        },
      ];

      if (this.isUuid(search)) {
        or.push(
          { id: search },
          { benchmarkId: search }
        );
      }

      where.OR = or;
    }

    if (this.hasText(filters.benchmarkId)) {
      if (!this.isUuid(filters.benchmarkId)) {
        throw new BadRequestException('benchmarkId must be a valid UUID');
      }

      where.benchmarkId = filters.benchmarkId;
    }

    if (this.hasText(filters.macroGroup)) {
      where.macroGroup = filters.macroGroup;
    }

    if (filters.taskType !== undefined && filters.taskType !== null) {
      where.taskType = filters.taskType;
    }

    if (filters.language !== undefined && filters.language !== null) {
      where.language = filters.language;
    }

    if (filters.difficulty !== undefined && filters.difficulty !== null) {
      where.difficulty = filters.difficulty;
    }

    if (
      filters.validationStatus !== undefined &&
      filters.validationStatus !== null
    ) {
      where.validationStatus =
        filters.validationStatus;
    }

    if (this.hasText(filters.knowledgeLevel)) {
      where.knowledgeLevel = filters.knowledgeLevel;
    }

    if (this.hasText(filters.confidentialityLevel)) {
      where.confidentialityLevel = filters.confidentialityLevel;
    }

    if (this.hasText(filters.importance)) {
      where.importance = filters.importance;
    }

    if (filters.fewShot !== undefined && filters.fewShot !== null) {
      where.fewShot = filters.fewShot;
    }

    if (filters.rag !== undefined && filters.rag !== null) {
      where.rag = filters.rag;
    }

    if (filters.tools !== undefined && filters.tools !== null) {
      where.tools = filters.tools;
    }

    if (filters.reasoning !== undefined && filters.reasoning !== null) {
      where.reasoning = filters.reasoning;
    }

    if (filters.longContext !== undefined && filters.longContext !== null) {
      where.longContext = filters.longContext;
    }

    if (filters.isGenerated !== undefined && filters.isGenerated !== null) {
      where.isGenerated = filters.isGenerated;
    }

    if (filters.skills?.length) {
      where.skills = {
        some: {
          skill: { in: filters.skills },
        },
      };
    }

    if (filters.abilityTaxons?.length) {
      where.abilityTaxons = {
        some: {
          taxon: { in: filters.abilityTaxons },
        },
      };
    }

    if (filters.abilityTags?.length) {
      where.abilityTags = {
        some: {
          tag: { in: filters.abilityTags },
        },
      };
    }

    if (filters.subGroups?.length) {
      where.subGroups = {
        some: {
          subGroup: { in: filters.subGroups },
        },
      };
    }

    if (filters.domains?.length) {
      where.domains = {
        some: {
          domain: { in: filters.domains },
        },
      };
    }

    if (filters.subdomains?.length) {
      where.subdomains = {
        some: {
          subdomain: { in: filters.subdomains },
        },
      };
    }

    if (filters.modalities?.length) {
      where.modalities = {
        some: {
          modality: { in: filters.modalities },
        },
      };
    }

    if (filters.metricNames?.length) {
      where.metrics = {
        some: {
          metric: {
            name: { in: filters.metricNames },
          },
        },
      };
    }

    if (filters.linkTypes?.length) {
      where.links = {
        some: {
          type: { in: filters.linkTypes as never },
        },
      };
    }

    this.applyNumberRange(where, 'sizeInSamples', filters.sizeInSamples);
    this.applyNumberRange(
      where,
      'medianSampleSizeWords',
      filters.medianSampleSizeWords
    );
    this.applyNumberRange(where, 'confidenceScore', filters.confidenceScore);

    this.applyDateRange(where, 'createdAt', filters.createdAt);
    this.applyDateRange(where, 'updatedAt', filters.updatedAt);
    this.applyDateRange(where, 'generatedAt', filters.generatedAt);

    return where;
  }

  private buildOrderBy(
    dto: ExternalBenchmarkTestSearchDto
  ): Prisma.BenchmarkTestOrderByWithRelationInput {
    const column =
      dto.sort?.column ?? ExternalBenchmarkTestSortColumn.CreatedAt;

    const direction =
      dto.sort?.direction === SortDirection.Asc ? 'asc' : 'desc';

    switch (column) {
      case ExternalBenchmarkTestSortColumn.Name:
        return { name: direction };

      case ExternalBenchmarkTestSortColumn.NameEn:
        return { nameEn: direction };

      case ExternalBenchmarkTestSortColumn.SizeInSamples:
        return { sizeInSamples: direction };

      case ExternalBenchmarkTestSortColumn.Difficulty:
        return { difficulty: direction };

      case ExternalBenchmarkTestSortColumn.Language:
        return { language: direction };

      case ExternalBenchmarkTestSortColumn.UpdatedAt:
        return { updatedAt: direction };

      case ExternalBenchmarkTestSortColumn.CreatedAt:
      default:
        return { createdAt: direction };
    }
  }

  private async findDistinctValues(
    field: ExternalBenchmarkTestField
  ): Promise<Array<string | boolean>> {
    const activeTestWhere = {
      deletedAt: null,
      benchmark: {
        deletedAt: null,
      },
    } satisfies Prisma.BenchmarkTestWhereInput;

    const activeRelationWhere = {
      test: activeTestWhere,
    };

    switch (field) {
      case ExternalBenchmarkTestField.Id: {
        const rows = await this.prisma.benchmarkTest.findMany({
          where: activeTestWhere,
          distinct: ['id'],
          select: { id: true },
        });
        return this.cleanSort(rows.map((row) => row.id));
      }

      case ExternalBenchmarkTestField.BenchmarkId: {
        const rows = await this.prisma.benchmarkTest.findMany({
          where: activeTestWhere,
          distinct: ['benchmarkId'],
          select: { benchmarkId: true },
        });
        return this.cleanSort(rows.map((row) => row.benchmarkId));
      }

      case ExternalBenchmarkTestField.Name: {
        const rows = await this.prisma.benchmarkTest.findMany({
          where: activeTestWhere,
          distinct: ['name'],
          select: { name: true },
        });
        return this.cleanSort(rows.map((row) => row.name));
      }

      case ExternalBenchmarkTestField.NameEn: {
        const rows = await this.prisma.benchmarkTest.findMany({
          where: activeTestWhere,
          distinct: ['nameEn'],
          select: { nameEn: true },
        });
        return this.cleanSort(rows.map((row) => row.nameEn));
      }

      case ExternalBenchmarkTestField.MacroGroup: {
        const rows = await this.prisma.benchmarkTest.findMany({
          where: activeTestWhere,
          distinct: ['macroGroup'],
          select: { macroGroup: true },
        });
        return this.cleanSort(rows.map((row) => row.macroGroup));
      }

      case ExternalBenchmarkTestField.TaskType: {
        const rows = await this.prisma.benchmarkTest.findMany({
          where: activeTestWhere,
          distinct: ['taskType'],
          select: { taskType: true },
        });
        return this.cleanSort(rows.map((row) => row.taskType));
      }

      case ExternalBenchmarkTestField.Language: {
        const rows = await this.prisma.benchmarkTest.findMany({
          where: activeTestWhere,
          distinct: ['language'],
          select: { language: true },
        });
        return this.cleanSort(rows.map((row) => row.language));
      }

      case ExternalBenchmarkTestField.Difficulty: {
        const rows = await this.prisma.benchmarkTest.findMany({
          where: activeTestWhere,
          distinct: ['difficulty'],
          select: { difficulty: true },
        });
        return this.cleanSort(rows.map((row) => row.difficulty));
      }

      case ExternalBenchmarkTestField.KnowledgeLevel: {
        const rows = await this.prisma.benchmarkTest.findMany({
          where: activeTestWhere,
          distinct: ['knowledgeLevel'],
          select: { knowledgeLevel: true },
        });
        return this.cleanSort(rows.map((row) => row.knowledgeLevel));
      }

      case ExternalBenchmarkTestField.ConfidentialityLevel: {
        const rows = await this.prisma.benchmarkTest.findMany({
          where: activeTestWhere,
          distinct: ['confidentialityLevel'],
          select: { confidentialityLevel: true },
        });
        return this.cleanSort(rows.map((row) => row.confidentialityLevel));
      }

      case ExternalBenchmarkTestField.Importance: {
        const rows = await this.prisma.benchmarkTest.findMany({
          where: activeTestWhere,
          distinct: ['importance'],
          select: { importance: true },
        });
        return this.cleanSort(rows.map((row) => row.importance));
      }

      case ExternalBenchmarkTestField.ValidationStatus: {
        const rows = await this.prisma.benchmarkTest.findMany({
          where: activeTestWhere,
          distinct: ['validationStatus'],
          select: { validationStatus: true },
        });
        return this.cleanSort(rows.map((row) => row.validationStatus));
      }

      case ExternalBenchmarkTestField.FewShot:
        return [false, true];

      case ExternalBenchmarkTestField.Rag:
        return [false, true];

      case ExternalBenchmarkTestField.Tools:
        return [false, true];

      case ExternalBenchmarkTestField.Reasoning:
        return [false, true];

      case ExternalBenchmarkTestField.LongContext:
        return [false, true];

      case ExternalBenchmarkTestField.IsGenerated:
        return [false, true];

      case ExternalBenchmarkTestField.Skills: {
        const rows = await this.prisma.benchmarkTestSkill.findMany({
          where: activeRelationWhere,
          distinct: ['skill'],
          select: { skill: true },
        });
        return this.cleanSort(rows.map((row) => row.skill));
      }

      case ExternalBenchmarkTestField.AbilityTaxons: {
        const rows = await this.prisma.benchmarkTestAbilityTaxon.findMany({
          where: activeRelationWhere,
          distinct: ['taxon'],
          select: { taxon: true },
        });
        return this.cleanSort(rows.map((row) => row.taxon));
      }

      case ExternalBenchmarkTestField.AbilityTags: {
        const rows = await this.prisma.benchmarkTestAbilityTag.findMany({
          where: activeRelationWhere,
          distinct: ['tag'],
          select: { tag: true },
        });
        return this.cleanSort(rows.map((row) => row.tag));
      }

      case ExternalBenchmarkTestField.SubGroups: {
        const rows = await this.prisma.benchmarkTestSubGroup.findMany({
          where: activeRelationWhere,
          distinct: ['subGroup'],
          select: { subGroup: true },
        });
        return this.cleanSort(rows.map((row) => row.subGroup));
      }

      case ExternalBenchmarkTestField.Domains: {
        const rows = await this.prisma.benchmarkTestDomain.findMany({
          where: activeRelationWhere,
          distinct: ['domain'],
          select: { domain: true },
        });
        return this.cleanSort(rows.map((row) => row.domain));
      }

      case ExternalBenchmarkTestField.Subdomains: {
        const rows = await this.prisma.benchmarkTestSubdomain.findMany({
          where: activeRelationWhere,
          distinct: ['subdomain'],
          select: { subdomain: true },
        });
        return this.cleanSort(rows.map((row) => row.subdomain));
      }

      case ExternalBenchmarkTestField.Modalities: {
        const rows = await this.prisma.benchmarkTestModality.findMany({
          where: activeRelationWhere,
          distinct: ['modality'],
          select: { modality: true },
        });
        return this.cleanSort(rows.map((row) => row.modality));
      }

      case ExternalBenchmarkTestField.MetricNames: {
        const rows = await this.prisma.metricDefinition.findMany({
          where: {
            benchmarkTests: {
              some: {
                test: activeTestWhere,
              },
            },
          },
          distinct: ['name'],
          select: { name: true },
        });
        return this.cleanSort(rows.map((row) => row.name));
      }

      case ExternalBenchmarkTestField.LinkTypes: {
        const rows = await this.prisma.benchmarkLink.findMany({
          where: {
            test: activeTestWhere,
          },
          distinct: ['type'],
          select: { type: true },
        });
        return this.cleanSort(rows.map((row) => row.type));
      }

      default:
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        throw new BadRequestException(`Unsupported field "${field}"`);
    }
  }

  private applyNumberRange(
    where: Prisma.BenchmarkTestWhereInput,
    field: 'sizeInSamples' | 'medianSampleSizeWords' | 'confidenceScore',
    range?: ExternalNumberRangeDto
  ) {
    if (!range) return;

    const condition: { gte?: number; lte?: number } = {};

    if (range.gte !== undefined && range.gte !== null) {
      condition.gte = range.gte;
    }

    if (range.lte !== undefined && range.lte !== null) {
      condition.lte = range.lte;
    }

    if (Object.keys(condition).length) {
      where[field] = condition;
    }
  }

  private isUuid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value
    );
  }

  private applyDateRange(
    where: Prisma.BenchmarkTestWhereInput,
    field: 'createdAt' | 'updatedAt' | 'generatedAt',
    range?: ExternalDateRangeDto
  ) {
    if (!range) return;

    const condition: { gte?: Date; lte?: Date } = {};

    if (range.gte) {
      condition.gte = new Date(range.gte);
    }

    if (range.lte) {
      condition.lte = new Date(range.lte);
    }

    if (Object.keys(condition).length) {
      where[field] = condition;
    }
  }

  private hasText(value?: string | null): value is string {
    return 'string' === typeof value && value.trim().length > 0;
  }

  private cleanSort(values: Array<string | null>): string[] {
    return values
      .filter((value): value is string => Boolean(value))
      .sort((a, b) => a.localeCompare(b));
  }
}
