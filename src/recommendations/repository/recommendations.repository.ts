import { Injectable, Logger } from '@nestjs/common';
import {
  Recommendation,
  RecommendationStatus,
} from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import {
  CreateRecommendationsInput,
  IRecommendationsRepository,
} from './recommendations.repository.interface';

@Injectable()
export class RecommendationsRepository implements IRecommendationsRepository {
  private readonly logger = new Logger(RecommendationsRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  async createMany(
    data: CreateRecommendationsInput
  ): Promise<Recommendation[]> {
    const { conversationId, benchmarkIds } = data;

    this.logger.debug(
      `Creating recommendations: conversationId="${conversationId}", count=${benchmarkIds.length}`
    );

    await this.prisma.recommendation.createMany({
      data: benchmarkIds.map((benchmarkId) => ({ conversationId, benchmarkId })),
      skipDuplicates: true,
    });

    const recommendations = await this.prisma.recommendation.findMany({
      where: { conversationId, benchmarkId: { in: benchmarkIds } },
    });

    this.logger.log(
      `Recommendations created: conversationId="${conversationId}", count=${recommendations.length}`
    );

    return recommendations;
  }

  async findByConversationId(
    conversationId: string
  ): Promise<Recommendation[]> {
    this.logger.debug(
      `Fetching recommendations: conversationId="${conversationId}"`
    );

    return this.prisma.recommendation.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
    });
  }

  async findById(id: string): Promise<Nullable<Recommendation>> {
    return this.prisma.recommendation.findUnique({
      where: { id },
    });
  }

  async findByIdForUser(
    id: string,
    userId: string
  ): Promise<Nullable<Recommendation>> {
    return this.prisma.recommendation.findFirst({
      where: {
        id,
        conversation: { userId },
      },
    });
  }

  async findByConversationAndBenchmark(
    conversationId: string,
    benchmarkId: string
  ): Promise<Nullable<Recommendation>> {
    return this.prisma.recommendation.findUnique({
      where: { conversationId_benchmarkId: { conversationId, benchmarkId } },
    });
  }

  async updateStatus(
    id: string,
    status: RecommendationStatus
  ): Promise<Recommendation> {
    return this.prisma.recommendation.update({
      where: { id },
      data: { status },
    });
  }
}
