import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { BenchmarkTestMapper } from './benchmark-test.mapper';
import { BenchmarkTestQueryDto } from './dto/benchmarkTestQuery.dto';
import {
  CreateBenchmarkTestDto,
  CreateSubDatasetDto,
} from './dto/createBenchmarkTest.dto';
import { UpdateBenchmarkTestDto } from './dto/updateBenchmarkTest.dto';
import { IBenchmarkTestRepository } from './repository/benchmark-test.repository.interface';
import { BenchmarkTestFilterOptionsType, BenchmarkType } from './types';

@Injectable()
export class BenchmarkTestService {
  private readonly logger = new Logger(BenchmarkTestService.name);

  constructor(
    @Inject(IBenchmarkTestRepository)
    private readonly benchmarkTestRepository: IBenchmarkTestRepository,
    private readonly benchmarkTestMapper: BenchmarkTestMapper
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

    const normalized = this.normalizeCreate(dto);
    const benchmark = await this.benchmarkTestRepository.createBenchmark(normalized);

    this.logger.log(`Benchmark created successfully: id="${benchmark.id}"`);

    return this.benchmarkTestMapper.toDto(benchmark);
  }

  async updateBenchmarkById(
    id: string,
    dto: UpdateBenchmarkTestDto
  ): Promise<BenchmarkType> {
    this.logger.debug(`Updating benchmark id="${id}"`);

    const existingBenchmark =
      await this.benchmarkTestRepository.findBenchmarkById(id);

    if (!existingBenchmark) {
      this.logger.warn(`Benchmark with id="${id}" was not found`);
      throw new NotFoundException(`Benchmark with id "${id}" was not found`);
    }

    const normalized = this.normalizeUpdate(dto);
    const benchmark = await this.benchmarkTestRepository.updateBenchmarkById(
      id,
      normalized
    );

    this.logger.log(`Benchmark updated successfully: id="${benchmark.id}"`);

    return this.benchmarkTestMapper.toDto(benchmark);
  }

  async softDeleteBenchmarkById(id: string): Promise<void> {
    this.logger.debug(`Deleting benchmark id="${id}"`);

    const existingBenchmark =
      await this.benchmarkTestRepository.findBenchmarkById(id);

    if (!existingBenchmark) {
      this.logger.warn(`Benchmark with id="${id}" was not found`);
      throw new NotFoundException(`Benchmark with id "${id}" was not found`);
    }

    await this.benchmarkTestRepository.softDeleteBenchmarkById(id);

    this.logger.log(`Benchmark deleted successfully: id="${id}"`);
  }

  async getFilterOptions(): Promise<BenchmarkTestFilterOptionsType> {
    this.logger.debug('Getting catalog filter options');
    return this.benchmarkTestRepository.getFilterOptions();
  }

  // ─────────────────────────────────────────────────────────────────────
  // Normalization
  //
  // Deduplicate every m2m id array (and the nested subDataset arrays) so
  // accidental client duplicates don't violate the composite PK on the
  // join tables. Validator and repository both rely on already-unique
  // arrays — keeping the dedup in a single service-level pass is the
  // cleanest place per ticket §4.11.
  // ─────────────────────────────────────────────────────────────────────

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
}
