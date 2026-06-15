import { DocumentBuilder } from '@nestjs/swagger';

export const swaggerConfig = new DocumentBuilder()
  .setTitle('Benchmark Catalog')
  .setDescription(
    [
      'Benchmark Catalog API.',
      '',
      'Domain terms:',
      '- **Benchmark** — suite / category (parent entity).',
      '- **BenchmarkTest** — card inside a suite (the frontend `BenchmarkType`).',
      '',
      'Main endpoints groups:',
      '- `catalog` — flat BenchmarkTest CRUD + list with filters.',
      '- `catalog/benchmarks` — Benchmark (suite) CRUD.',
      '- `catalog/benchmark-groups` — grouped catalog read-model for the main UI page.',
    ].join('\n')
  )
  .setVersion('1.0')
  .addBearerAuth(
    { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    'bearer'
  )
  .addTag('catalog', 'BenchmarkTest CRUD + filters')
  .addTag('catalog/benchmarks', 'Benchmark suite CRUD')
  .addTag('catalog/benchmark-groups', 'Grouped catalog read-model')
  .build();
