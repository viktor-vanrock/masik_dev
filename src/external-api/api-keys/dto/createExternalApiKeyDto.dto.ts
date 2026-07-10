import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class CreateExternalApiKeyDto {
  @ApiProperty({
    example: 'benchmark-agent-prod',
    description: 'Human-readable API key name.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name!: string;

  @ApiPropertyOptional({
    example: 'Key for external benchmark agent production integration',
  })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({
    example: ['benchmark-tests:read'],
    description:
      'Permissions granted to the key. Defaults to benchmark-tests:read.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(/^[a-z0-9-]+:[a-z0-9-]+$/, { each: true })
  scopes?: string[];

  @ApiPropertyOptional({
    example: '2027-01-01T00:00:00.000Z',
    description: 'Optional expiration datetime. If omitted, key does not expire.',
  })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}
