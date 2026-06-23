import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  BenchmarkLinkType,
  BenchmarkValidationStatus,
} from '@/generated/prisma/client';

export class BenchmarkCodebaseDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsUrl({ require_tld: false, require_protocol: true })
  url!: string;
}

export class BenchmarkLengthDistributionDto {
  @IsInt()
  @Min(0)
  min!: number;

  @IsInt()
  @Min(0)
  median!: number;

  @IsInt()
  @Min(0)
  max!: number;
}

export class BenchmarkExampleDto {
  @IsString()
  @IsNotEmpty()
  input!: string;

  @IsString()
  @IsNotEmpty()
  output!: string;

  @IsString()
  @IsOptional()
  explanation?: string;
}

export class BenchmarkReferenceDto {
  @IsString()
  @IsNotEmpty()
  title!: string;

  @IsUrl({ require_tld: false, require_protocol: true })
  url!: string;
}

export class BenchmarkLinkDto {
  @IsEnum(BenchmarkLinkType)
  type!: BenchmarkLinkType;

  @IsString()
  @IsNotEmpty()
  title!: string;

  @IsUrl({ require_tld: false, require_protocol: true })
  url!: string;
}

export class CreateSubDatasetDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsString()
  @IsNotEmpty()
  nameEn!: string;

  @IsString()
  @IsOptional()
  description?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'DictTaskType id' })
  @IsUUID()
  @IsOptional()
  taskTypeId?: string;

  @IsInt()
  @Min(0)
  @IsOptional()
  sizeInSamples?: number;

  @IsInt()
  @Min(0)
  @IsOptional()
  medianSampleSizeWords?: number;

  @ValidateNested()
  @Type(() => BenchmarkLengthDistributionDto)
  @IsOptional()
  requestLengthDist?: BenchmarkLengthDistributionDto;

  @ValidateNested()
  @Type(() => BenchmarkLengthDistributionDto)
  @IsOptional()
  responseLengthDist?: BenchmarkLengthDistributionDto;

  @IsString()
  @IsOptional()
  split?: string;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'DictDomain ids',
  })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptional()
  domainIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'DictSubdomain ids; each subdomain.domainId must be in domainIds',
  })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptional()
  subdomainIds?: string[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BenchmarkExampleDto)
  @IsOptional()
  examples?: BenchmarkExampleDto[];
}

export class CreateBenchmarkTestDto {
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
  name!: string;

  @IsString()
  @IsNotEmpty()
  nameEn!: string;

  @IsString()
  @IsNotEmpty()
  description!: string;

  @IsString()
  @IsOptional()
  descriptionEn?: string;

  @IsString()
  @IsOptional()
  shortDescription?: string;

  @IsString()
  @IsOptional()
  taskDescription?: string;

  @IsString()
  @IsOptional()
  instructions?: string;

  @IsString()
  @IsOptional()
  instructionsEn?: string;

  @ValidateNested()
  @Type(() => BenchmarkCodebaseDto)
  @IsOptional()
  codebase?: BenchmarkCodebaseDto;

  @ApiPropertyOptional({ format: 'uuid', description: 'DictMacroGroup id' })
  @IsUUID()
  @IsOptional()
  macroGroupId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'DictTaskType id' })
  @IsUUID()
  @IsOptional()
  taskTypeId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'DictLanguage id' })
  @IsUUID()
  @IsOptional()
  languageId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'DictDifficulty id' })
  @IsUUID()
  @IsOptional()
  difficultyId?: string;

  @IsNumber()
  @IsOptional()
  confidenceScore?: number;

  @IsString()
  @IsOptional()
  confidentialityLevel?: string;

  @IsString()
  @IsOptional()
  knowledgeLevel?: string;

  @IsString()
  @IsOptional()
  importance?: string;

  @IsString()
  @IsOptional()
  importanceComment?: string;

  @IsString()
  @IsOptional()
  contextFieldFormat?: string;

  @IsString()
  @IsOptional()
  answerFieldFormat?: string;

  @IsString()
  @IsOptional()
  evaluationLogic?: string;

  @IsNumber()
  @IsOptional()
  humanBaseline?: number;

  @IsString()
  @IsOptional()
  humanBaselineNotes?: string;

  @IsString()
  @IsOptional()
  recommendedMetricsDescription?: string;

  @IsString()
  @IsOptional()
  requiredGigaChatQualityLevel?: string;

  @IsInt()
  @Min(0)
  @IsOptional()
  sizeInSamples?: number;

  @IsInt()
  @Min(0)
  @IsOptional()
  medianSampleSizeWords?: number;

  @ValidateNested()
  @Type(() => BenchmarkLengthDistributionDto)
  @IsOptional()
  requestLengthDist?: BenchmarkLengthDistributionDto;

  @ValidateNested()
  @Type(() => BenchmarkLengthDistributionDto)
  @IsOptional()
  responseLengthDist?: BenchmarkLengthDistributionDto;

  @IsBoolean()
  @IsOptional()
  isDifficultyAutoCalculated?: boolean;

  @IsString()
  @IsOptional()
  difficultyCalculationComment?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  skills?: string[];

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  abilityTags?: string[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'DictSubGroup ids; each subGroup.macroGroupId must equal macroGroupId',
  })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptional()
  subGroupIds?: string[];

  @ApiPropertyOptional({ type: [String], format: 'uuid', description: 'DictAbilityTaxon ids' })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptional()
  abilityTaxonIds?: string[];

  @ApiPropertyOptional({ type: [String], format: 'uuid', description: 'DictDomain ids' })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptional()
  domainIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'DictSubdomain ids; each subdomain.domainId must be in domainIds',
  })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptional()
  subdomainIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'DictModality ids (no direction — input/output split removed)',
  })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptional()
  modalityIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'DictCapability ids (replace removed fewShot/rag/tools/reasoning/longContext booleans)',
  })
  @IsArray()
  @IsUUID('all', { each: true })
  @IsOptional()
  capabilityIds?: string[];

  // ── Untouched repeated fields ──

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  metrics?: string[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BenchmarkExampleDto)
  @IsOptional()
  examples?: BenchmarkExampleDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BenchmarkReferenceDto)
  @IsOptional()
  references?: BenchmarkReferenceDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BenchmarkLinkDto)
  @IsOptional()
  links?: BenchmarkLinkDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateSubDatasetDto)
  @IsOptional()
  subDatasets?: CreateSubDatasetDto[];

  @IsString()
  @IsOptional()
  gigaMetricsCodebaseUrl?: string;

  @IsString()
  @IsOptional()
  gigaMetricAdapterName?: string;

  @IsString()
  @IsOptional()
  gigaMetricSetUrl?: string;

  @IsString()
  @IsOptional()
  gigaMetricLaunchCommand?: string;

  @IsEnum(BenchmarkValidationStatus)
  @IsOptional()
  validationStatus?: BenchmarkValidationStatus;

  @IsBoolean()
  @IsOptional()
  isGenerated?: boolean;

  @IsString()
  @IsOptional()
  jiraTicketId?: string;
}
