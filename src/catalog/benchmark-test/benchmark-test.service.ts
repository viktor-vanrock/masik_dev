import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { BenchmarkTestMapper } from './benchmark-test.mapper';
import { BenchmarkTestQueryDto } from './dto/benchmarkTestQuery.dto';
import { CreateBenchmarkTestDto } from './dto/createBenchmarkTest.dto';
import { UpdateBenchmarkTestDto } from './dto/updateBenchmarkTest.dto';
import { IBenchmarkTestRepository } from './repository/benchmark-test.repository.interface';
import { BenchmarkType, BenchmarkTestFilterOptionsType } from './types';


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

  async createBenchmark(
    dto: CreateBenchmarkTestDto
  ): Promise<BenchmarkType> {
    this.logger.debug('Creating benchmark');

    const benchmark = await this.benchmarkTestRepository.createBenchmark(dto);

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

    const benchmark = await this.benchmarkTestRepository.updateBenchmarkById(
      id,
      dto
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
}
