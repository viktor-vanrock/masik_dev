import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Roles } from '@/common/decorators/role.decorator';
import { Role } from '@/common/enums/role.enum';
import { BenchmarkTestService } from './benchmark-test.service';
import { BenchmarkTestQueryDto } from './dto/benchmarkTestQuery.dto';
import { CreateBenchmarkTestDto } from './dto/createBenchmarkTest.dto';
import { UpdateBenchmarkTestDto } from './dto/updateBenchmarkTest.dto';

@ApiTags('benchmark-tests')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or invalid JWT token' })
@Controller('benchmark-tests')
export class BenchmarkTestController {
  constructor(private readonly benchmarkTestService: BenchmarkTestService) {}

  @Get()
  @ApiOperation({
    summary: 'Get benchmark catalog (flat)',
    description:
      'Returns paginated BenchmarkTest cards mapped to frontend BenchmarkType. Supports search, taxonomy filters, sorting and pagination. New optional `suiteIds[]` query param filters tests by parent Benchmark suite ids.',
  })
  @ApiOkResponse({ description: 'Paginated catalog response' })
  async findAllBenchmark(@Query() query: BenchmarkTestQueryDto) {
    return await this.benchmarkTestService.findAllBenchmark(query);
  }

  @Get('filters/options')
  @ApiOperation({
    summary: 'Get catalog filter options',
    description:
      'Returns available filter values from active BenchmarkTest records: domains, skills, ability tags, task types, modalities and others.',
  })
  @ApiOkResponse({ description: 'Filter options' })
  async getFilterOptions() {
    return await this.benchmarkTestService.getFilterOptions();
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get benchmark test by id',
    description:
      'Returns one BenchmarkTest mapped to frontend BenchmarkType, including taxonomy, links, instructions and metric scores.',
  })
  @ApiOkResponse({ description: 'BenchmarkTest' })
  @ApiBadRequestResponse({ description: 'Invalid UUID' })
  @ApiNotFoundResponse({ description: 'BenchmarkTest not found' })
  async findBenchmarkById(@Param('id', new ParseUUIDPipe()) id: string) {
    return await this.benchmarkTestService.findBenchmarkById(id);
  }

  @Roles(Role.Admin, Role.SuperUser)
  @Post()
  @ApiOperation({
    summary: 'Create benchmark test',
    description:
      'Creates BenchmarkTest card with taxonomy, links, examples, subsets and metric definitions. `suiteId` (Benchmark uuid) is required — must reference an existing non-deleted Benchmark suite.',
  })
  @ApiCreatedResponse({ description: 'BenchmarkTest created' })
  @ApiBadRequestResponse({
    description:
      'Validation failed, or Benchmark suite with given suiteId was not found',
  })
  @ApiForbiddenResponse({ description: 'Insufficient role' })
  async createBenchmark(@Body() body: CreateBenchmarkTestDto) {
    return await this.benchmarkTestService.createBenchmark(body);
  }

  @Roles(Role.Admin, Role.SuperUser)
  @Patch(':id')
  @ApiOperation({
    summary: 'Update benchmark test',
    description:
      'Updates BenchmarkTest and replaces array-like relations: skills, domains, metrics, examples, links, subsets. Optional `suiteId` can be sent to move the test to a different Benchmark suite (must exist and not be soft-deleted).',
  })
  @ApiOkResponse({ description: 'BenchmarkTest updated' })
  @ApiBadRequestResponse({
    description:
      'Invalid UUID, validation failed, or target Benchmark suite not found',
  })
  @ApiForbiddenResponse({ description: 'Insufficient role' })
  @ApiNotFoundResponse({ description: 'BenchmarkTest not found' })
  async updateBenchmarkById(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateBenchmarkTestDto
  ) {
    return await this.benchmarkTestService.updateBenchmarkById(id, body);
  }

  @Roles(Role.SuperUser)
  @HttpCode(204)
  @ApiOperation({
    summary: 'Soft delete benchmark test',
    description: 'Marks BenchmarkTest as deleted via deletedAt.',
  })
  @ApiNoContentResponse({ description: 'BenchmarkTest soft deleted' })
  @ApiBadRequestResponse({ description: 'Invalid UUID' })
  @ApiForbiddenResponse({ description: 'Insufficient role' })
  @ApiNotFoundResponse({ description: 'BenchmarkTest not found' })
  @Delete(':id')
  async softDeleteBenchmarkById(@Param('id', new ParseUUIDPipe()) id: string) {
    return await this.benchmarkTestService.softDeleteBenchmarkById(id);
  }
}
