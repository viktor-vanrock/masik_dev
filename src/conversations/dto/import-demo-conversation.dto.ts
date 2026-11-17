import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDefined, IsIn, IsObject, IsOptional, IsString, IsBoolean, IsInt, Min, Max, IsUUID, Matches, MaxLength, ValidateNested } from 'class-validator';
import { BenchmarkExampleDto } from '@/catalog/benchmark-test/dto/createBenchmarkTest.dto';
import { IsOptionalIfUndefined } from '@/common/decorators/is-optional-if-undefined.decorator';

export class DemoChatSpecificationDto {
  @ApiProperty({ example: 'Поддержка пользователей' })
  @IsString() @Matches(/\S/) @MaxLength(255)
  name: string;

  @ApiProperty({ example: 'Проверить ответы на обращения в службу поддержки' })
  @IsString() @Matches(/\S/) @MaxLength(4000)
  goal: string;

  @ApiProperty({ example: 'Почта и доступ к корпоративным сервисам' })
  @IsString() @Matches(/\S/) @MaxLength(4000)
  domain: string;

  @ApiProperty({ example: 'Русский' })
  @IsString() @Matches(/\S/) @MaxLength(4000)
  language: string;

  @ApiProperty({ example: 'Соответствие эталонному ответу' })
  @IsString() @Matches(/\S/) @MaxLength(4000)
  metric: string;

  @ApiProperty({ example: 'Короткая инструкция' })
  @IsString() @Matches(/\S/) @MaxLength(4000)
  taskFormat: string;

  @ApiPropertyOptional({ example: 'Текст обращения' })
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(4000)
  inputFormat?: string;

  @ApiPropertyOptional({ example: 'Базовая' })
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(4000)
  difficulty?: string;
}

export class DemoChatInterviewStateDto extends PartialType(DemoChatSpecificationDto) {}

export class DemoChatOptionDto {
  @ApiProperty({ example: 'ru' })
  @IsString() @Matches(/\S/) @MaxLength(128)
  id: string;

  @ApiProperty({ example: 'Русский' })
  @IsString() @Matches(/\S/) @MaxLength(500)
  label: string;
}

export class DemoChatPresentationDto {
  @ApiProperty({ enum: ['generation_progress', 'inventor_examples', 'production_count', 'production_result', 'generation_confirm'],
    description: 'Display an existing generation UI component at this history position. Does not run any generation.' })
  @IsIn(['generation_progress', 'inventor_examples', 'production_count', 'production_result', 'generation_confirm'])
  type: 'generation_progress' | 'inventor_examples' | 'production_count' | 'production_result' | 'generation_confirm';

  @ApiPropertyOptional({ enum: ['running', 'completed'], default: 'completed', description: 'Only for generation_progress. Omitted means completed.' })
  @IsOptionalIfUndefined() @IsIn(['running', 'completed'])
  status?: 'running' | 'completed';
}

export class DemoChatMessageDto {
  @ApiProperty({ enum: ['user', 'agent'], description: 'Model replies use agent, not assistant.' })
  @IsIn(['user', 'agent'])
  role: 'user' | 'agent';

  @ApiProperty({ enum: ['text', 'question', 'option', 'result'], description: 'user: text/option; agent: text/question/result. End with an agent result.' })
  @IsIn(['text', 'question', 'option', 'result'])
  kind: 'text' | 'question' | 'option' | 'result';

  @ApiProperty({ example: 'На каком языке нужны задания?' })
  @IsString() @Matches(/\S/) @MaxLength(16000)
  content: string;

  @ApiPropertyOptional({ type: DemoChatPresentationDto, description: 'Only agent text/result messages may contain a presentation component.' })
  @IsOptionalIfUndefined() @IsObject() @ValidateNested() @Type(() => DemoChatPresentationDto)
  presentation?: DemoChatPresentationDto;

  @ApiPropertyOptional({ type: [DemoChatOptionDto], maxItems: 8, description: 'Choices for an agent question. IDs must be unique.' })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(8)
  @ValidateNested({ each: true }) @Type(() => DemoChatOptionDto)
  options?: DemoChatOptionDto[];

  @ApiPropertyOptional({ description: 'Required for a user option; must match the latest question option ID and its label.' })
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(128)
  optionId?: string;

  @ApiPropertyOptional({ example: 'language', description: 'Optional identifier of an agent question.' })
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(128)
  questionKey?: string;

  @ApiPropertyOptional({ type: DemoChatInterviewStateDto, description: 'Specification known at this question; uses the same field names as specification.' })
  @IsOptional() @IsObject() @ValidateNested() @Type(() => DemoChatInterviewStateDto)
  interviewState?: DemoChatInterviewStateDto;
}

export class ImportDemoConversationDto {
  @ApiProperty({ format: 'uuid', description: 'Existing DEMO account or the current SUPERUSER for preview before transfer.' })
  @IsUUID('4')
  targetUserId: string;

  @ApiProperty({ example: 'Поддержка пользователей — готовый пример', maxLength: 255 })
  @IsString() @Matches(/\S/) @MaxLength(255)
  title: string;

  @ApiPropertyOptional({ description: 'Pin the completed demonstration chat.' })
  @IsOptionalIfUndefined() @IsBoolean()
  isPinned?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: 1000, description: 'Requested Producer count. Defaults to the imported count; cannot be less than productionExamples.length.' })
  @IsOptionalIfUndefined() @IsInt() @Min(1) @Max(1000)
  productionRequestedCount?: number;

  @ApiProperty({ type: DemoChatSpecificationDto })
  @IsDefined() @IsObject() @ValidateNested() @Type(() => DemoChatSpecificationDto)
  specification: DemoChatSpecificationDto;

  @ApiProperty({ type: [DemoChatMessageDto], minItems: 2, maxItems: 200, description: 'Chronological history; include a user message and finish with an agent result. IDs/timestamps are assigned by the server.' })
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(200)
  @ValidateNested({ each: true }) @Type(() => DemoChatMessageDto)
  messages: DemoChatMessageDto[];

  @ApiProperty({ type: [BenchmarkExampleDto], minItems: 1, maxItems: 100, description: 'Prepared Inventor examples. No Inventor job is dispatched.' })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100)
  @ValidateNested({ each: true }) @Type(() => BenchmarkExampleDto)
  inventorExamples: BenchmarkExampleDto[];

  @ApiProperty({ type: [BenchmarkExampleDto], minItems: 1, maxItems: 1000, description: 'Finished Producer dataset, available for preview and JSONL download. No Producer job is dispatched.' })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000)
  @ValidateNested({ each: true }) @Type(() => BenchmarkExampleDto)
  productionExamples: BenchmarkExampleDto[];
}

export class ImportedDemoConversationDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) userId: string;
  @ApiProperty() title: string;
  @ApiProperty({ enum: ['completed'] }) status: 'completed';
  @ApiProperty() messageCount: number;
  @ApiProperty({ format: 'uuid' }) inventorJobId: string;
  @ApiProperty({ format: 'uuid' }) producerJobId: string;
  @ApiProperty({ example: '/create?session=11111111-1111-4111-8111-111111111111' }) path: string;
}
