import { PrismaService } from '@/prisma/prisma.service';
import { HealthService } from './health.service';

describe('Readiness with text fallback', () => {
  it('requires only the database, not an embedding index', async () => {
    const query = jest.fn().mockResolvedValue([{ '?column?': 1 }]);
    const service = new HealthService({ $queryRaw: query } as unknown as PrismaService);
    expect((await service.readiness()).status).toBe('up');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('remains unready when the database is down', async () => {
    const query = jest.fn().mockRejectedValue(new Error('offline'));
    const service = new HealthService({ $queryRaw: query } as unknown as PrismaService);
    expect((await service.readiness()).status).toBe('down');
  });
});
