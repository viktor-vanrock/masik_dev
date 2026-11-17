import { ApiProperty } from '@nestjs/swagger';
import { BenchmarkCommandReceiptDto } from '@/benchmark-service/integration/benchmark-command-receipt.dto';

export class DeleteMetricResultsResponseDto {
  @ApiProperty({ description: 'Number of deleted MetricResult rows' })
  deletedCount!: number;

  @ApiProperty({ description: 'All remaining results for this Test' })
  remainingResults!: number;

  @ApiProperty({
    type: BenchmarkCommandReceiptDto,
    nullable: true,
    description: 'When non-null, wait for statusUrl to become applied before deleting the Test. Retry per-Test cleanup if the operation is rejected.',
  })
  unlockOperation!: BenchmarkCommandReceiptDto | null;
}
