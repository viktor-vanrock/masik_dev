import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsNotEmpty,
  IsOptional,
  IsString,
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
    example: '2027-01-01T00:00:00.000Z',
    description: 'Optional expiration datetime. If omitted, key does not expire.',
  })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}
