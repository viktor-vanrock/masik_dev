import { Provider } from '@nestjs/common';
import { BenchmarkGroupsRepository } from './benchmark-groups.repository';
import { IBenchmarkGroupsRepository } from './benchmark-groups.repository.interface';

export const benchmarkGroupsRepositoryProvider: Provider = {
  provide: IBenchmarkGroupsRepository,
  useClass: BenchmarkGroupsRepository,
};
