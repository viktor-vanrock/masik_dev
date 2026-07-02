import { DocumentBuilder } from '@nestjs/swagger';

export const swaggerConfig = new DocumentBuilder()
  .setTitle('Benchmark Catalog API')
  .setDescription(
    [
      'Benchmark Catalog API.',
      '',
      'Domain terms:',
      '- **Benchmark** — suite / category (parent entity).',
      '- **BenchmarkTest** — card inside a suite (the frontend `BenchmarkType`).',
      '',
      'Main endpoints groups:',
      '- `catalog` — grouped catalog read-model for the main UI page.',
      '- `benchmarks` — Benchmark (suite) CRUD.',
      '- `benchmark-tests` — flat BenchmarkTest CRUD + list with filters.',
    ].join('\n')
  )
  .setVersion('1.0')
  .addApiKey(
    {
      type: 'apiKey',
      name: 'x-api-key',
      in: 'header',
      description: 'External API key for external services',
    },
    'x-api-key'
  )
  .addBearerAuth(
    { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    'bearer'
  )
  .addTag('catalog', 'Grouped catalog read-model (main UI page)')
  .addTag('benchmarks', 'Benchmark suite CRUD')
  .addTag('benchmark-tests', 'BenchmarkTest CRUD + filters')
  .build();
