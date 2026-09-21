import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { Prisma } from '@/generated/prisma/client';
import { BenchmarkSearchService } from '../search/benchmark-search.service';
import { BenchmarkMapper } from './benchmark.mapper';
import { BenchmarkQueryDto } from './dto/benchmarkQuery.dto';
import { CreateBenchmarkDto } from './dto/createBenchmark.dto';
import { UpdateBenchmarkDto } from './dto/updateBenchmark.dto';
import { IBenchmarkRepository } from './repository/benchmark.repository.interface';
import { BenchmarkOptionType, BenchmarkResponseType } from './types';

@Injectable()
export class BenchmarkService {
  private readonly logger = new Logger(BenchmarkService.name);

  constructor(
    @Inject(IBenchmarkRepository)
    private readonly benchmarkRepository: IBenchmarkRepository,
    private readonly benchmarkMapper: BenchmarkMapper,
    private readonly benchmarkSearchService: BenchmarkSearchService
  ) {}

  async findAll(
    query: BenchmarkQueryDto
  ): Promise<InfiniteDataResponseType<BenchmarkResponseType>> {
    this.logger.debug('Finding all benchmark suites');

    const result = await this.benchmarkRepository.findAll(query);

    return {
      data: this.benchmarkMapper.toDtoList(result.data),
      total: result.total,
    };
  }

  async findOptions(): Promise<BenchmarkOptionType[]> {
    this.logger.debug('Finding benchmark suite options');
    return this.benchmarkRepository.findOptions();
  }

  async findById(id: string): Promise<BenchmarkResponseType> {
    this.logger.debug(`Finding benchmark suite by id="${id}"`);

    const benchmark = await this.benchmarkRepository.findById(id);

    if (!benchmark) {
      this.logger.warn(`Benchmark suite with id="${id}" was not found`);
      throw new NotFoundException(
        `Benchmark suite with id "${id}" was not found`
      );
    }

    return this.benchmarkMapper.toDto(benchmark);
  }

  async create(dto: CreateBenchmarkDto): Promise<BenchmarkResponseType> {
    this.logger.debug('Creating benchmark suite');

    const deleted = await this.benchmarkRepository.findDeletedByIdentity(dto.name, dto.nameEn);
    if (deleted) {
      this.logger.warn(`Soft-deleted benchmark found on create: id="${deleted.id}"`);
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: 'SOFT_DELETED_ENTITY_EXISTS',
        message: 'Benchmark with this name was previously deleted and can be restored',
        deletedId: deleted.id,
      });
    }

    try {
      const benchmark = await this.benchmarkRepository.create(dto);
      this.logger.log(`Benchmark suite created successfully: id="${benchmark.id}"`);
      return this.benchmarkMapper.toDto(benchmark);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && 'P2002' === err.code) {
        throw new ConflictException('Benchmark with this name or nameEn already exists');
      }
      throw err;
    }
  }

  async updateById(
    id: string,
    dto: UpdateBenchmarkDto
  ): Promise<BenchmarkResponseType> {
    this.logger.debug(`Updating benchmark suite id="${id}"`);

    const existing = await this.benchmarkRepository.findRawById(id);

    if (!existing) {
      this.logger.warn(`Benchmark suite with id="${id}" was not found`);
      throw new NotFoundException(
        `Benchmark suite with id "${id}" was not found`
      );
    }

    try {
      const benchmark = await this.benchmarkRepository.updateById(id, dto);
      await this.reindexSuiteBestEffort(id);
      this.logger.log(`Benchmark suite updated successfully: id="${benchmark.id}"`);
      return this.benchmarkMapper.toDto(benchmark);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && 'P2002' === err.code) {
        throw new ConflictException('Benchmark with this name or nameEn already exists');
      }
      throw err;
    }
  }

  async restoreById(id: string): Promise<BenchmarkResponseType> {
    this.logger.debug(`Restoring benchmark suite id="${id}"`);

    const existing = await this.benchmarkRepository.findByIdIncludingDeleted(id);

    if (!existing) {
      this.logger.warn(`Benchmark suite with id="${id}" was not found`);
      throw new NotFoundException(`Benchmark suite with id "${id}" was not found`);
    }

    if (!existing.deletedAt) {
      this.logger.debug(`Benchmark suite id="${id}" is already active`);
      return this.benchmarkMapper.toDto(existing);
    }

    const restored = await this.benchmarkRepository.restoreById(id);
    await this.reindexSuiteBestEffort(id);
    this.logger.log(`Benchmark suite restored successfully: id="${id}"`);
    return this.benchmarkMapper.toDto(restored);
  }

  async softDeleteById(id: string): Promise<void> {
    this.logger.debug(`Soft deleting benchmark suite id="${id}"`);

    const existing = await this.benchmarkRepository.findRawById(id);

    if (!existing) {
      this.logger.warn(`Benchmark suite with id="${id}" was not found`);
      throw new NotFoundException(
        `Benchmark suite with id "${id}" was not found`
      );
    }

    const activeTestsCount =
      await this.benchmarkRepository.countActiveTests(id);

    if (activeTestsCount > 0) {
      this.logger.warn(
        `Cannot delete benchmark suite id="${id}": ${activeTestsCount} active tests`
      );
      throw new ConflictException(
        `Benchmark suite "${id}" has ${activeTestsCount} active benchmark tests. Reassign or delete them first.`
      );
    }

    await this.benchmarkRepository.softDeleteById(id);

    this.logger.log(`Benchmark suite deleted successfully: id="${id}"`);
  }

  private async reindexSuiteBestEffort(id: string): Promise<void> {
    try {
      await this.benchmarkSearchService.reindexSuite(id);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        'Benchmark suite was saved, but search documents could not be reindexed: ' +
        `id="${id}", error="${message}"`
      );
    }
  }
}
