import { Provider } from '@nestjs/common';
import { BenchmarkTestRepository } from './benchmark-test.repository';
import { IBenchmarkTestRepository } from './benchmark-test.repository.interface';

export const benchmarkTestRepositoryProvider: Provider = {
  provide: IBenchmarkTestRepository,
  useExisting: BenchmarkTestRepository,
};
