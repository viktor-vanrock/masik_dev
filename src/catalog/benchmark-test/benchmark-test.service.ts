import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { Prisma } from '@/generated/prisma/client';
import { BenchmarkSearchService } from '../search/benchmark-search.service';
import { BenchmarkTestMapper } from './benchmark-test.mapper';
import { BenchmarkTestQueryDto } from './dto/benchmarkTestQuery.dto';
import { CreateBenchmarkTestDto, CreateSubDatasetDto } from './dto/createBenchmarkTest.dto';
import { UpdateBenchmarkTestDto } from './dto/updateBenchmarkTest.dto';
import { IBenchmarkTestRepository } from './repository/benchmark-test.repository.interface';
import { BenchmarkTestFilterOptionsType, BenchmarkType } from './types';

@Injectable()
export class BenchmarkTestService {
  private readonly logger = new Logger(BenchmarkTestService.name);

  constructor(
    @Inject(IBenchmarkTestRepository)
    private readonly benchmarkTestRepository: IBenchmarkTestRepository,
    private readonly benchmarkTestMapper: BenchmarkTestMapper,
    private readonly benchmarkSearchService: BenchmarkSearchService
  ) {}

  async findAllBenchmark(
    query: BenchmarkTestQueryDto
  ): Promise<InfiniteDataResponseType<BenchmarkType>> {
    this.logger.debug('Finding all benchmarks');

    const result = await this.benchmarkTestRepository.findAllBenchmark(query);

    return {
      data: this.benchmarkTestMapper.toDtoList(result.data),
      total: result.total,
    };
  }

  async findBenchmarkById(id: string): Promise<BenchmarkType> {
    this.logger.debug(`Finding benchmark by id="${id}"`);

    const benchmark = await this.benchmarkTestRepository.findBenchmarkById(id);

    if (!benchmark) {
      this.logger.warn(`Benchmark with id="${id}" was not found`);
      throw new NotFoundException(`Benchmark with id "${id}" was not found`);
    }

    return this.benchmarkTestMapper.toDto(benchmark);
  }

  async createBenchmark(dto: CreateBenchmarkTestDto): Promise<BenchmarkType> {
    this.logger.debug('Creating benchmark');

    const deleted = await this.benchmarkTestRepository.findDeletedByIdentity(
      dto.suiteId,
      dto.name,
      dto.nameEn
    );
    if (deleted) {
      this.logger.warn(`Soft-deleted benchmark test found on create: id="${deleted.id}"`);
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: 'SOFT_DELETED_ENTITY_EXISTS',
        message: 'BenchmarkTest with this name was previously deleted and can be restored',
        deletedId: deleted.id,
      });
    }

    try {
      const normalized = this.normalizeCreate(dto);
      const benchmark = await this.benchmarkTestRepository.createBenchmark(normalized);
      await this.syncSearchDocument(benchmark.id);
      this.logger.log(`Benchmark created successfully: id="${benchmark.id}"`);
      return this.benchmarkTestMapper.toDto(benchmark);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && 'P2002' === err.code) {
        throw new ConflictException(
          'BenchmarkTest with this name or nameEn already exists in this benchmark suite'
        );
      }
      throw err;
    }
  }

  async updateBenchmarkById(id: string, dto: UpdateBenchmarkTestDto): Promise<BenchmarkType> {
    this.logger.debug(`Updating benchmark id="${id}"`);

    const existingBenchmark = await this.benchmarkTestRepository.findBenchmarkById(id);

    if (!existingBenchmark) {
      this.logger.warn(`Benchmark with id="${id}" was not found`);
      throw new NotFoundException(`Benchmark with id "${id}" was not found`);
    }

    try {
      const normalized = this.normalizeUpdate(dto);
      const benchmark = await this.benchmarkTestRepository.updateBenchmarkById(id, normalized);
      await this.syncSearchDocument(benchmark.id);
      this.logger.log(`Benchmark updated successfully: id="${benchmark.id}"`);
      return this.benchmarkTestMapper.toDto(benchmark);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && 'P2002' === err.code) {
        throw new ConflictException(
          'BenchmarkTest with this name or nameEn already exists in this benchmark suite'
        );
      }
      throw err;
    }
  }

  async restoreBenchmarkById(id: string): Promise<BenchmarkType> {
    this.logger.debug(`Restoring benchmark test id="${id}"`);

    const existing = await this.benchmarkTestRepository.findByIdIncludingDeleted(id);

    if (!existing) {
      this.logger.warn(`Benchmark test with id="${id}" was not found`);
      throw new NotFoundException(`Benchmark with id "${id}" was not found`);
    }

    if (!existing.deletedAt) {
      this.logger.debug(`Benchmark test id="${id}" is already active`);
      return this.benchmarkTestMapper.toDto(existing);
    }

    const restored = await this.benchmarkTestRepository.restoreBenchmarkById(id);
    await this.syncSearchDocument(restored.id);
    this.logger.log(`Benchmark test restored successfully: id="${id}"`);
    return this.benchmarkTestMapper.toDto(restored);
  }

  async softDeleteBenchmarkById(id: string): Promise<void> {
    this.logger.debug(`Deleting benchmark id="${id}"`);

    const existingBenchmark = await this.benchmarkTestRepository.findBenchmarkById(id);

    if (!existingBenchmark) {
      this.logger.warn(`Benchmark with id="${id}" was not found`);
      throw new NotFoundException(`Benchmark with id "${id}" was not found`);
    }

    await this.benchmarkTestRepository.softDeleteBenchmarkById(id);
    await this.benchmarkSearchService.removeBenchmark(id);

    this.logger.log(`Benchmark deleted successfully: id="${id}"`);
  }

  async getFilterOptions(): Promise<BenchmarkTestFilterOptionsType> {
    this.logger.debug('Getting catalog filter options');
    return this.benchmarkTestRepository.getFilterOptions();
  }

  private normalizeCreate(dto: CreateBenchmarkTestDto): CreateBenchmarkTestDto {
    return {
      ...dto,
      ...this.dedupTopLevelIds(dto),
      subDatasets: dto.subDatasets?.map((s) => this.dedupSubsetIds(s)),
    };
  }

  private normalizeUpdate(dto: UpdateBenchmarkTestDto): UpdateBenchmarkTestDto {
    return {
      ...dto,
      ...this.dedupTopLevelIds(dto),
      subDatasets: dto.subDatasets?.map((s) => this.dedupSubsetIds(s)),
    };
  }

  private dedupTopLevelIds(
    dto: CreateBenchmarkTestDto | UpdateBenchmarkTestDto
  ): Partial<CreateBenchmarkTestDto> {
    return {
      subGroupIds: this.unique(dto.subGroupIds),
      abilityTaxonIds: this.unique(dto.abilityTaxonIds),
      domainIds: this.unique(dto.domainIds),
      subdomainIds: this.unique(dto.subdomainIds),
      modalityIds: this.unique(dto.modalityIds),
      capabilityIds: this.unique(dto.capabilityIds),
    };
  }

  private dedupSubsetIds(subset: CreateSubDatasetDto): CreateSubDatasetDto {
    return {
      ...subset,
      domainIds: this.unique(subset.domainIds),
      subdomainIds: this.unique(subset.subdomainIds),
    };
  }

  private unique(ids: string[] | undefined): string[] | undefined {
    if (ids === undefined) return undefined;
    return [...new Set(ids)];
  }

  private async syncSearchDocument(id: string): Promise<void> {
    try {
      await this.benchmarkSearchService.indexBenchmark(id);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        'Benchmark was saved, but its search document could not be indexed: ' +
        `id="${id}", error="${message}"`
      );
    }
  }
}
