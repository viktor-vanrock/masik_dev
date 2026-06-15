import { Inject, Injectable, Logger } from '@nestjs/common';
import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { CatalogMapper } from '../catalog.mapper';
import { BenchmarkGroupsQueryDto } from './dto/benchmarkGroupsQuery.dto';
import {
  IBenchmarkGroupsRepository,
  RawBenchmarkGroupType,
} from './repository/benchmark-groups.repository.interface';
import { BenchmarkGroupType } from './types';

@Injectable()
export class BenchmarkGroupsService {
  private readonly logger = new Logger(BenchmarkGroupsService.name);

  constructor(
    @Inject(IBenchmarkGroupsRepository)
    private readonly benchmarkGroupsRepository: IBenchmarkGroupsRepository,
    private readonly catalogMapper: CatalogMapper
  ) {}

  async findGrouped(
    query: BenchmarkGroupsQueryDto
  ): Promise<InfiniteDataResponseType<BenchmarkGroupType>> {
    this.logger.debug('Finding grouped catalog (benchmark groups)');

    const result = await this.benchmarkGroupsRepository.findGrouped(query);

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
      tests: this.catalogMapper.toDtoList(raw.tests),
    };
  }
}
