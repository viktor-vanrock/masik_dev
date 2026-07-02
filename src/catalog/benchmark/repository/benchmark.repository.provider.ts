import { Provider } from '@nestjs/common';
import { BenchmarkRepository } from './benchmark.repository';
import { IBenchmarkRepository } from './benchmark.repository.interface';

export const benchmarkRepositoryProvider: Provider = {
  provide: IBenchmarkRepository,
  useClass: BenchmarkRepository,
};
