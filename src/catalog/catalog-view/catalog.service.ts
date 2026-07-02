import { Inject, Injectable, Logger } from '@nestjs/common';
import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { BenchmarkTestMapper } from '../benchmark-test/benchmark-test.mapper';
import { CatalogQueryDto } from './dto/catalogQuery.dto';
import {
  ICatalogRepository,
  RawBenchmarkGroupType,
} from './repository/catalog.repository.interface';
import { BenchmarkGroupType } from './types';

@Injectable()
export class CatalogService {
  private readonly logger = new Logger(CatalogService.name);

  constructor(
    @Inject(ICatalogRepository)
    private readonly catalogRepository: ICatalogRepository,
    private readonly benchmarkTestMapper: BenchmarkTestMapper
  ) {}

  async findGrouped(
    query: CatalogQueryDto
  ): Promise<InfiniteDataResponseType<BenchmarkGroupType>> {
    this.logger.debug('Finding grouped catalog (benchmark groups)');

    const result = await this.catalogRepository.findGrouped(query);

    return {
      data: result.data.map((group) => this.toDto(group)),
      total: result.total,
    };
  }

  private toDto(raw: RawBenchmarkGroupType): BenchmarkGroupType {
    return {
      benchmark: {
        id: raw.suite.id,
        name: raw.suite.name,
        nameEn: raw.suite.nameEn,
        description: raw.suite.description,
        descriptionEn: raw.suite.descriptionEn,
        benchmarkTestsCount: raw.suite._count.tests,
        matchedTestsCount: raw.matchedTestsCount,
      },
      tests: this.benchmarkTestMapper.toDtoList(raw.tests),
    };
  }
}
