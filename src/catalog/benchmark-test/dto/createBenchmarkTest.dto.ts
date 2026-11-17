import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEmpty,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { BENCHMARK_LINK_TYPES } from '@/benchmark-service/contracts/benchmark-integration.v1';
import { IsOptionalIfUndefined } from '@/common/decorators/is-optional-if-undefined.decorator';

type BenchmarkLinkKind = (typeof BENCHMARK_LINK_TYPES)[number];

export class BenchmarkCodebaseDto {
  @IsString()
  @MaxLength(255)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  name?: string;

  @IsUrl({
    protocols: ['http', 'https'],
    require_tld: false,
    require_protocol: true,
  })
  @MaxLength(2000)
  @ApiProperty({ type: String })
  url!: string;
}

export class BenchmarkLengthDistributionDto {
  @IsInt()
  @Min(0)
  @ApiProperty({ type: Number })
  min!: number;

  @IsInt()
  @Min(0)
  @ApiProperty({ type: Number })
  median!: number;

  @IsInt()
  @Min(0)
  @ApiProperty({ type: Number })
  max!: number;
}

export class BenchmarkExampleDto {
  @IsString()
  @IsNotEmpty()
  @ApiProperty({ type: String })
  input!: string;

  @IsString()
  @ApiProperty({ type: String })
  output!: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  explanation?: string;
}

export class BenchmarkReferenceDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @ApiProperty({ type: String })
  title!: string;

  @IsUrl({
    protocols: ['http', 'https'],
    require_tld: false,
    require_protocol: true,
  })
  @MaxLength(2000)
  @ApiProperty({ type: String })
  url!: string;
}

export class BenchmarkLinkDto {
  @IsIn(BENCHMARK_LINK_TYPES)
  @ApiProperty({ enum: BENCHMARK_LINK_TYPES })
  type!: BenchmarkLinkKind;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @ApiProperty({ type: String })
  title!: string;

  @IsUrl({
    protocols: ['http', 'https'],
    require_tld: false,
    require_protocol: true,
  })
  @MaxLength(2000)
  @ApiProperty({ type: String })
  url!: string;
}

export class CreateDatasetSubsampleDto {
  @ApiPropertyOptional({
    description:
      'Existing DatasetSubsample id. Send it back on Test update to preserve identity; ignored on create.',
  })
  @IsString()
  @MaxLength(160)
  @IsOptionalIfUndefined()
  id?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @ApiProperty({ type: String })
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @ApiProperty({ type: String })
  nameEn!: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  description?: string;

  @ApiPropertyOptional({
    deprecated: true,
    type: String,
    format: 'uuid',
    description: 'DatasetSubsample uses the taxonomy of its parent Test.',
  })
  @IsEmpty({
    message: 'DatasetSubsample taskTypeId must be inherited from Test',
  })
  taskTypeId?: never;

  @IsInt()
  @Min(0)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: Number })
  sizeInSamples?: number;

  @IsString()
  @MaxLength(2000)
  @IsOptional()
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000 })
  sizeDescription?: string | null;

  @IsInt()
  @Min(0)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: Number })
  medianSampleSizeWords?: number;

  @ValidateNested()
  @Type(() => BenchmarkLengthDistributionDto)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: BenchmarkLengthDistributionDto })
  requestLengthDist?: BenchmarkLengthDistributionDto;

  @ValidateNested()
  @Type(() => BenchmarkLengthDistributionDto)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: BenchmarkLengthDistributionDto })
  responseLengthDist?: BenchmarkLengthDistributionDto;

  @IsString()
  @MaxLength(120)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  split?: string;

  @ApiPropertyOptional({
    deprecated: true,
    type: [String],
    description: 'DatasetSubsample uses the domains of its parent Test.',
  })
  @IsEmpty({
    message: 'DatasetSubsample domainIds must be inherited from Test',
  })
  domainIds?: never;

  @ApiPropertyOptional({
    deprecated: true,
    type: [String],
    description: 'DatasetSubsample uses the subdomains of its parent Test.',
  })
  @IsEmpty({
    message: 'DatasetSubsample subdomainIds must be inherited from Test',
  })
  subdomainIds?: never;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BenchmarkExampleDto)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: [BenchmarkExampleDto] })
  examples?: BenchmarkExampleDto[];
}

export class CreateBenchmarkTestDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Editorial Catalog banking flag. Stored outside the owner specification. Admin creation only; update via /catalog/entries/{testId}/classification.' })
  @IsBoolean()
  @IsOptionalIfUndefined()
  isBanking?: boolean;

  @ApiProperty({
    description:
      'UUID of the parent Benchmark suite. Must reference an existing non-deleted Benchmark.',
    example: '4442ee17-dd60-43f0-9421-ccceba3b1d13',
    format: 'uuid',
  })
  @IsUUID()
  @IsNotEmpty()
  suiteId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @ApiProperty({ type: String })
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @ApiProperty({ type: String })
  nameEn!: string;

  @IsString()
  @IsNotEmpty()
  @ApiProperty({ type: String })
  description!: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  descriptionEn?: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  shortDescription?: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  taskDescription?: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  instructions?: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  instructionsEn?: string;

  @ValidateNested()
  @Type(() => BenchmarkCodebaseDto)
  @IsOptional()
  @ApiPropertyOptional({ type: BenchmarkCodebaseDto, nullable: true })
  codebase?: BenchmarkCodebaseDto | null;

  @ApiPropertyOptional({ format: 'uuid', description: 'DictMacroGroup id' })
  @IsUUID()
  @IsOptional()
  macroGroupId?: string | null;

  @ApiPropertyOptional({ description: 'Macro group name in Russian or English; alternative to macroGroupId.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @IsOptional()
  macroGroup?: string | null;

  @ApiPropertyOptional({ format: 'uuid', description: 'DictTaskType id' })
  @IsUUID()
  @IsOptional()
  taskTypeId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', description: 'DictLanguage id' })
  @IsUUID()
  @IsOptional()
  languageId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', description: 'DictDifficulty id' })
  @IsUUID()
  @IsOptional()
  difficultyId?: string | null;

  @IsNumber()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: Number })
  confidenceScore?: number;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  confidentialityLevel?: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  knowledgeLevel?: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  importance?: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  importanceComment?: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  contextFieldFormat?: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  answerFieldFormat?: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  evaluationLogic?: string;

  @IsNumber()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: Number })
  humanBaseline?: number;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  humanBaselineNotes?: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  recommendedMetricsDescription?: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  requiredGigaChatQualityLevel?: string;

  @IsInt()
  @Min(0)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: Number })
  sizeInSamples?: number;

  @IsString()
  @MaxLength(2000)
  @IsOptional()
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000 })
  sizeDescription?: string | null;

  @IsInt()
  @Min(0)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: Number })
  medianSampleSizeWords?: number;

  @ValidateNested()
  @Type(() => BenchmarkLengthDistributionDto)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: BenchmarkLengthDistributionDto })
  requestLengthDist?: BenchmarkLengthDistributionDto;

  @ValidateNested()
  @Type(() => BenchmarkLengthDistributionDto)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: BenchmarkLengthDistributionDto })
  responseLengthDist?: BenchmarkLengthDistributionDto;

  @IsBoolean()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: Boolean })
  isDifficultyAutoCalculated?: boolean;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  difficultyCalculationComment?: string;

  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(255, { each: true })
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: [String] })
  skills?: string[];

  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(255, { each: true })
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: [String] })
  abilityTags?: string[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'DictSubGroup ids; each subGroup.macroGroupId must equal macroGroupId',
  })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptionalIfUndefined()
  subGroupIds?: string[];

  @ApiPropertyOptional({ type: [String], description: 'Subgroup names in Russian or English, scoped to the selected macro group; alternative to subGroupIds.' })
  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(500, { each: true })
  @IsOptionalIfUndefined()
  subGroups?: string[];

  @ApiPropertyOptional({ type: [String], format: 'uuid', description: 'DictAbilityTaxon ids' })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptionalIfUndefined()
  abilityTaxonIds?: string[];

  @ApiPropertyOptional({ type: [String], description: 'Ability taxon names in Russian or English; alternative to abilityTaxonIds.' })
  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(500, { each: true })
  @IsOptionalIfUndefined()
  abilityTaxons?: string[];

  @ApiPropertyOptional({ type: [String], format: 'uuid', description: 'DictDomain ids' })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptionalIfUndefined()
  domainIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'DictSubdomain ids; each subdomain.domainId must be in domainIds',
  })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptionalIfUndefined()
  subdomainIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'DictModality ids (no direction — input/output split removed)',
  })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptionalIfUndefined()
  modalityIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description:
      'DictCapability ids (replace removed fewShot/rag/tools/reasoning/longContext booleans)',
  })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptionalIfUndefined()
  capabilityIds?: string[];

  // ── Untouched repeated fields ──

  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(255, { each: true })
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: [String] })
  metrics?: string[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BenchmarkExampleDto)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: [BenchmarkExampleDto] })
  examples?: BenchmarkExampleDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BenchmarkReferenceDto)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: [BenchmarkReferenceDto] })
  references?: BenchmarkReferenceDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BenchmarkLinkDto)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: [BenchmarkLinkDto] })
  links?: BenchmarkLinkDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateDatasetSubsampleDto)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: [CreateDatasetSubsampleDto] })
  datasetSubsamples?: CreateDatasetSubsampleDto[];

  @IsString()
  @MaxLength(2000)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  gigaMetricsCodebaseUrl?: string;

  @IsString()
  @MaxLength(255)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  gigaMetricAdapterName?: string;

  @IsString()
  @MaxLength(2000)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  gigaMetricSetUrl?: string;

  @IsString()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  gigaMetricLaunchCommand?: string;

  @ApiPropertyOptional({
    type: String,
    readOnly: true,
    description:
      'Catalog moderation state is not part of the Test specification. Use the catalog moderation endpoint.',
  })
  @IsEmpty({
    message: 'validationStatus belongs to CatalogEntry and cannot be changed through the Test API',
  })
  validationStatus?: never;

  @IsBoolean()
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: Boolean })
  isGenerated?: boolean;

  @IsString()
  @MaxLength(255)
  @IsOptionalIfUndefined()
  @ApiPropertyOptional({ type: String })
  jiraTicketId?: string;
}
