import { ConflictException, Injectable, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { BenchmarkTestReadScope } from '@/catalog/benchmark-test/benchmark-test-read-scope';
import { CatalogTestProjectionQueryService } from '@/catalog/projection/catalog-test-projection-query.service';
import { Prisma } from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { ImprovementSource, improvementSource, sourceRequirements } from './improvement-source';

@Injectable()
export class ConversationImprovementService {
  constructor(private readonly prisma: PrismaService, private readonly catalog: CatalogTestProjectionQueryService) {}

  async create(userId: string, testId: string, requestId: string) {
    const existing = await this.findExisting(userId, testId, requestId);
    if (existing) return existing;
    const source = await this.loadPublishedSource(testId);
    try {
      return await this.prisma.conversation.create({ data: {
        id: requestId, userId, intent: 'create_new', title: `Улучшение ${source.name}`.slice(0, 255),
        improvementSource: source,
      } });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || 'P2002' !== error.code) throw error;
      const duplicate = await this.findExisting(userId, testId, requestId);
      if (!duplicate) throw error;
      return duplicate;
    }
  }

  async loadPublishedSource(testId: string): Promise<ImprovementSource> {
    const projection = await this.prisma.catalogTestProjection.findUnique({ where: { testId } });
    const test = await this.catalog.findById(testId, BenchmarkTestReadScope.Public);
    if (!projection || !test || projection.deletedAt) throw new NotFoundException('Source Test was not found');
    const current = await this.prisma.catalogTestProjection.findUnique({ where: { testId }, select: { aggregateVersion: true } });
    if (current?.aggregateVersion !== projection.aggregateVersion) throw new ConflictException('Source Test changed; retry opening it');
    const snapshot = projection.snapshot as Prisma.JsonObject | null;
    const source: ImprovementSource = {
      testId, revision: projection.aggregateVersion, name: test.name, description: test.description,
      specification: sourceRequirements(test),
      examples: test.examples,
      references: [...test.references, ...test.links.map(({ title, url }) => ({ title, url }))],
      taskProperties: snapshot as Prisma.InputJsonObject ?? {},
    };
    if (Buffer.byteLength(JSON.stringify(source), 'utf8') > 200_000) throw new PayloadTooLargeException('Source Test exceeds supported context size');
    return source;
  }

  private async findExisting(userId: string, testId: string, requestId: string) {
    const existing = await this.prisma.conversation.findUnique({ where: { id: requestId } });
    if (!existing) return null;
    if (existing.userId !== userId || existing.isDeleted) throw new NotFoundException('Conversation was not found');
    if (improvementSource(existing.improvementSource)?.testId !== testId) {
      throw new ConflictException('Request ID was already used for another conversation');
    }
    return existing;
  }
}
