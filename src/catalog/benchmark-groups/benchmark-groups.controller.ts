import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { BenchmarkGroupsService } from './benchmark-groups.service';
import { BenchmarkGroupsQueryDto } from './dto/benchmarkGroupsQuery.dto';
import {
  BenchmarkGroupDto,
  BenchmarkGroupSuiteDto,
  BenchmarkGroupsPaginatedResponseDto,
} from './dto/benchmarkGroupsResponse.dto';

@ApiTags('catalog/benchmark-groups')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or invalid JWT token' })
@ApiExtraModels(
  BenchmarkGroupSuiteDto,
  BenchmarkGroupDto,
  BenchmarkGroupsPaginatedResponseDto
)
@Controller('catalog/benchmark-groups')
export class BenchmarkGroupsController {
  constructor(
    private readonly benchmarkGroupsService: BenchmarkGroupsService
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Get grouped benchmark catalog',
    description: [
      'Main catalog read-model. Returns paginated benchmark suites (groups) with their BenchmarkTest items in one request.',
      '',
      '**Pagination is by groups, not by tests.** A suite group is never split across pages.',
      '',
      '**Empty groups are hidden.** If a suite has 0 tests matching the current filters/search, it is not returned.',
      '',
      '**Search Variant A:**',
      '- If `search` matches `Benchmark.name` / `nameEn`, the entire group is returned with all tests passing non-search filters (search does not narrow tests inside the matched suite).',
      '- If `search` matches only test fields, the group is returned with just the matching tests.',
      '',
      '**Counters:**',
      '- `benchmarkTestsCount` — total active tests in the suite.',
      '- `matchedTestsCount` — tests passing current filters/search.',
      '- `tests.length` — actually returned in this response (currently equals `matchedTestsCount`).',
    ].join('\n'),
  })
  @ApiOkResponse({
    description: 'Paginated benchmark groups',
    type: BenchmarkGroupsPaginatedResponseDto,
  })
  async findGrouped(@Query() query: BenchmarkGroupsQueryDto) {
    return await this.benchmarkGroupsService.findGrouped(query);
  }
}
