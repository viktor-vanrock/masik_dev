import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches } from 'class-validator';

const actions = [
  'category_select',
  'scenario_select',
  'next_scenario',
  'criteria_open',
  'catalog_open',
  'benchmark_create',
] as const;
const categories = ['ml', 'sci', 'biz', 'industry'] as const;
const destinations = ['search', 'benchmark'] as const;

export class TrackOracleEventDto {
  @ApiProperty({ enum: [...actions] })
  @IsIn(actions)
  action!: (typeof actions)[number];

  @ApiProperty({ enum: [...categories] })
  @IsIn(categories)
  categoryId!: (typeof categories)[number];

  @ApiPropertyOptional({ example: 'scenario-final-ml-1' })
  @IsOptional()
  @IsString()
  @Matches(/^scenario-final-(ml|sci|biz|industry)-[1-9]\d?$/)
  scenarioId?: string;

  @ApiPropertyOptional({ enum: [...destinations] })
  @IsOptional()
  @IsIn(destinations)
  destination?: (typeof destinations)[number];

  @ApiPropertyOptional({ description: 'Anonymous browser-generated session ID' })
  @IsOptional()
  @IsString()
  @Matches(/^(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|\d{10,15}-[a-z0-9]{1,16})$/i)
  sessionId?: string;
}
