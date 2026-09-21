import { Injectable } from '@nestjs/common';

import { PrismaService } from '@/prisma/prisma.service';

type DependencyHealth = Readonly<{
  status: 'up' | 'down';
  latencyMs: number;
  details?: Readonly<Record<string, unknown>>;
}>;

export type ReadinessReport = Readonly<{
  status: 'up' | 'down';
  timestamp: string;
  checks: Readonly<{
    database: DependencyHealth;
  }>;
}>;

@Injectable()
export class HealthService {
  constructor(private readonly prisma: PrismaService) {}

  liveness() {
    return {
      status: 'up' as const,
      timestamp: new Date().toISOString(),
    };
  }

  async readiness(): Promise<ReadinessReport> {
    const database = await this.checkDatabase();

    return {
      status: database.status,
      timestamp: new Date().toISOString(),
      checks: {
        database,
      },
    };
  }

  private async checkDatabase(): Promise<DependencyHealth> {
    const startedAt = Date.now();

    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return {
        status: 'up', latencyMs: Date.now() - startedAt,
        details: { retrieval: 'text-fallback-available' },
      };
    } catch {
      return {
        status: 'down',
        latencyMs: Date.now() - startedAt,
        details: {
          reason:
            'PostgreSQL is unavailable',
        },
      };
    }
  }
}
