import { Module } from '@nestjs/common';
import { PrismaModule } from '@/prisma/prisma.module';
import { VaultModule } from '@/vault/vault.module';
import { ExternalApiKeysController } from './api-keys/external-api-keys.controller';
import { ExternalApiKeysService } from './api-keys/external-api-keys.service';
import { ExternalApiKeyGuard } from './api-keys/guards/external-api-key.guard';
import { ExternalBenchmarkTestsController } from './benchmark-tests/external-benchmark-tests.controller';
import { ExternalBenchmarkTestsMapper } from './benchmark-tests/external-benchmark-tests.mapper';
import { ExternalBenchmarkTestsService } from './benchmark-tests/external-benchmark-tests.service';

@Module({
  imports: [PrismaModule, VaultModule],
  controllers: [
    ExternalApiKeysController,
    ExternalBenchmarkTestsController,
  ],
  providers: [
    ExternalApiKeysService,
    ExternalBenchmarkTestsService,
    ExternalBenchmarkTestsMapper,
    ExternalApiKeyGuard,
  ],
  exports: [
    ExternalApiKeysService,
    ExternalBenchmarkTestsService,
  ],
})
export class ExternalApiModule {}
