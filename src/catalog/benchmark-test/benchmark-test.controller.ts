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
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { AUTH_COOKIE_NAME } from '@/auth/cookie/authCookie';
import { Public } from '@/common/decorators/public.decorator';
import { Roles } from '@/common/decorators/role.decorator';
import { Role } from '@/common/enums/role.enum';
import { BenchmarkTestService } from './benchmark-test.service';
import { BenchmarkTestQueryDto } from './dto/benchmarkTestQuery.dto';
import { CreateBenchmarkTestDto } from './dto/createBenchmarkTest.dto';
import { UpdateBenchmarkTestDto } from './dto/updateBenchmarkTest.dto';

@ApiTags('benchmark-tests')
@ApiUnauthorizedResponse({ description: 'Missing or invalid JWT token' })
@Controller('benchmark-tests')
export class BenchmarkTestController {
  constructor(private readonly benchmarkTestService: BenchmarkTestService) {}

  @Public()
  @Get()
  @ApiOperation({
    summary: 'Get benchmark catalog (flat)',
    description:
      'Returns paginated BenchmarkTest cards mapped to frontend BenchmarkType. Supports search, id-based taxonomy filters, sorting and pagination. Optional `suiteIds[]` query param filters tests by parent Benchmark suite ids. Public — no JWT required.',
  })
  @ApiOkResponse({ description: 'Paginated catalog response' })
  async findAllBenchmark(@Query() query: BenchmarkTestQueryDto) {
    return await this.benchmarkTestService.findAllBenchmark(query);
  }

  @Public()
  @Get('filters/options')
  @ApiOperation({
    summary: 'Get catalog filter options',
    description:
      'Returns available filter values: FK-backed dimensions as { id, name, nameEn }[] (sub-groups carry macroGroupId, subdomains carry domainId); skills and abilityTags stay string[]. Public — no JWT required.',
  })
  @ApiOkResponse({ description: 'Filter options' })
  async getFilterOptions() {
    return await this.benchmarkTestService.getFilterOptions();
  }

  @Public()
  @Get(':id')
  @ApiOperation({
    summary: 'Get benchmark test by id',
    description:
      'Returns one BenchmarkTest mapped to frontend BenchmarkType, including taxonomy, links, instructions and metric scores. Public — no JWT required.',
  })
  @ApiOkResponse({ description: 'BenchmarkTest' })
  @ApiBadRequestResponse({ description: 'Invalid UUID' })
  @ApiNotFoundResponse({ description: 'BenchmarkTest not found' })
  async findBenchmarkById(@Param('id', new ParseUUIDPipe()) id: string) {
    return await this.benchmarkTestService.findBenchmarkById(id);
  }

  @Roles(Role.Admin, Role.SuperUser)
  @ApiCookieAuth(AUTH_COOKIE_NAME)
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
  @ApiCookieAuth(AUTH_COOKIE_NAME)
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

  @Roles(Role.Admin, Role.SuperUser)
  @ApiCookieAuth(AUTH_COOKIE_NAME)
  @Post(':id/restore')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Restore soft-deleted benchmark test',
    description:
      'Restores a soft-deleted BenchmarkTest by clearing deletedAt. Requires Admin or SuperUser role. Idempotent: if the entity is already active, returns 200 with the current DTO.',
  })
  @ApiOkResponse({ description: 'BenchmarkTest restored' })
  @ApiBadRequestResponse({ description: 'Invalid UUID' })
  @ApiForbiddenResponse({ description: 'Insufficient role' })
  @ApiNotFoundResponse({ description: 'BenchmarkTest not found' })
  async restoreBenchmarkById(@Param('id', new ParseUUIDPipe()) id: string) {
    return await this.benchmarkTestService.restoreBenchmarkById(id);
  }

  @Roles(Role.SuperUser)
  @ApiCookieAuth(AUTH_COOKIE_NAME)
  @HttpCode(204)
  @ApiOperation({
    summary: 'Soft delete benchmark test',
    description: 'Marks BenchmarkTest as deleted via deletedAt.',
  })
  @ApiNoContentResponse({ description: 'BenchmarkTest soft deleted' })
  @ApiBadRequestResponse({ description: 'Invalid UUID' })
  @ApiForbiddenResponse({ description: 'Insufficient role' })
  @ApiNotFoundResponse({ description: 'BenchmarkTest not found' })
  @ApiConflictResponse({ description: 'Active duplicate exists with the same name' })
  @Delete(':id')
  async softDeleteBenchmarkById(@Param('id', new ParseUUIDPipe()) id: string) {
    return await this.benchmarkTestService.softDeleteBenchmarkById(id);
  }
}
