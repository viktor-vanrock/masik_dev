import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Logger, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DictionaryValidator } from '@/catalog/benchmark-test/dictionary-validator';
import { BenchmarkTestRepository } from '@/catalog/benchmark-test/repository/benchmark-test.repository';
import { CatalogSeedService } from '@/catalog-seed/catalog-seed.service';
import { readSeedBundle } from '@/catalog-seed/seed-bundle';
import dbConfig from '@/configs/database.config';
import { PrismaModule } from '@/prisma/prisma.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [dbConfig], cache: true }),
    PrismaModule,
  ],
  providers: [DictionaryValidator, BenchmarkTestRepository, CatalogSeedService],
})
class CatalogSeedApplicationModule {}

async function main(): Promise<void> {
  const path = resolve(process.env.CATALOG_SEED_PATH || 'data/catalog-seed.json');
  const bundle = await readSeedBundle(JSON.parse(await readFile(path, 'utf8')));
  if (process.argv.includes('--check')) {
    Logger.log(`Catalogue seed valid: benchmarks=${bundle.benchmarks.length}, tests=${bundle.benchmarkTests.length}`, 'CatalogSeed');
    return;
  }
  const app = await NestFactory.createApplicationContext(CatalogSeedApplicationModule);
  try {
    const result = await app.get(CatalogSeedService).sync(bundle);
    Logger.log(`Catalogue import committed: ${JSON.stringify(result)}; source=${bundle.source.sha256}`, 'CatalogSeed');
  } finally {
    await app.close();
  }
}

void main().catch((error: unknown) => {
  Logger.error(error instanceof Error ? error.stack ?? error.message : String(error), 'CatalogSeed');
  process.exitCode = 1;
});
