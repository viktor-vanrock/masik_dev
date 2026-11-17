import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

export class UpdateCatalogClassificationDto {
  @ApiProperty({ type: Boolean, description: 'Editorial banking-set classification, independent of the Test specification and suite.' })
  @IsBoolean()
  isBanking!: boolean;
}
