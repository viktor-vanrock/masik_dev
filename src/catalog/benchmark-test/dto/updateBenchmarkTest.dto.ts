import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { CreateBenchmarkTestDto } from './createBenchmarkTest.dto';

export class UpdateBenchmarkTestDto extends PartialType(
  OmitType(CreateBenchmarkTestDto, ['isBanking'] as const),
  { skipNullProperties: false }
) {
  @ApiPropertyOptional({ type: Boolean, readOnly: true, description: 'Update this editorial flag via PATCH /catalog/entries/{testId}/classification.' })
  @IsIn([undefined], { message: 'Update isBanking via PATCH /catalog/entries/{testId}/classification' })
  isBanking?: never;
}
