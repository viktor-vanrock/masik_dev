import { BeforeApplicationShutdown, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { BenchmarkSearchService } from './benchmark-search.service';

const SUCCESS_INTERVAL_MS = 5 * 60_000;
const FAILURE_INTERVAL_MS = 60_000;

@Injectable()
export class SearchIndexSyncService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(SearchIndexSyncService.name);
  private timer: NodeJS.Timeout | undefined;
  private activeRun: Promise<void> | undefined;
  private stopped = false;

  constructor(private readonly search: BenchmarkSearchService) {}

  onApplicationBootstrap(): void {
    this.schedule(0);
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.activeRun;
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.activeRun = this.run().finally(() => {
        this.activeRun = undefined;
      });
    }, delayMs);
    this.timer.unref();
  }

  private async run(): Promise<void> {
    let delayMs = SUCCESS_INTERVAL_MS;
    try {
      const result = await this.search.syncIndex();
      this.logger.log(`Benchmark search index sync completed: indexed=${result.indexed}, failed=${result.failed}`);
      if (result.failed > 0) delayMs = FAILURE_INTERVAL_MS;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.stack ?? error.message : String(error);
      this.logger.error(`Benchmark search index sync failed: ${message}`);
      delayMs = FAILURE_INTERVAL_MS;
    } finally {
      this.schedule(delayMs);
    }
  }
}
