import { randomBytes } from 'crypto';
import {
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { compare, hash } from 'bcrypt';
import { PrismaService } from '@/prisma/prisma.service';
import { CreateExternalApiKeyDto } from './dto/createExternalApiKeyDto.dto';
import { ExternalApiKeyResponseDto, ExternalApiKeyPublicDto } from './dto/externalApiKeyResponseDto.dto';

@Injectable()
export class ExternalApiKeysService {
  private readonly API_KEY_PREFIX = 'bcb_';
  private readonly BCRYPT_ROUNDS = 10;

  constructor(private readonly prisma: PrismaService) {}

  async createApiKey(
    dto: CreateExternalApiKeyDto
  ): Promise<ExternalApiKeyResponseDto> {
    const apiKey = this.generateRawApiKey();
    const keyPrefix = this.getKeyPrefix(apiKey);
    const keyHash = await hash(apiKey, this.BCRYPT_ROUNDS);

    const created = await this.prisma.externalApiKey.create({
      data: {
        name: dto.name,
        description: dto.description,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        keyPrefix,
        keyHash,
      },
    });

    return {
      id: created.id,
      name: created.name,
      apiKey,
      keyPrefix: created.keyPrefix,
      description: created.description ?? undefined,
      expiresAt: created.expiresAt?.toISOString(),
      createdAt: created.createdAt.toISOString(),
    };
  }

  async findAllApiKeys(): Promise<ExternalApiKeyPublicDto[]> {
    const keys = await this.prisma.externalApiKey.findMany({
      orderBy: {
        createdAt: 'desc',
      },
    });

    return keys.map((key) => ({
      id: key.id,
      name: key.name,
      keyPrefix: key.keyPrefix,
      description: key.description ?? undefined,
      expiresAt: key.expiresAt?.toISOString(),
      revokedAt: key.revokedAt?.toISOString(),
      lastUsedAt: key.lastUsedAt?.toISOString(),
      createdAt: key.createdAt.toISOString(),
    }));
  }

  async revokeApiKey(id: string): Promise<void> {
    const existing = await this.prisma.externalApiKey.findUnique({
      where: { id },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException(`External API key with id "${id}" was not found`);
    }

    await this.prisma.externalApiKey.update({
      where: { id },
      data: {
        revokedAt: new Date(),
      },
    });
  }

  async validateApiKey(rawApiKey: string): Promise<boolean> {
    if (!rawApiKey?.startsWith(this.API_KEY_PREFIX)) {
      throw new UnauthorizedException('Invalid external API key');
    }

    const keyPrefix = this.getKeyPrefix(rawApiKey);

    const candidates = await this.prisma.externalApiKey.findMany({
      where: {
        keyPrefix,
        revokedAt: null,
        OR: [
          { expiresAt: null },
          { expiresAt: { gt: new Date() } },
        ],
      },
    });

    for (const candidate of candidates) {
      const isValid = await compare(rawApiKey, candidate.keyHash);

      if (isValid) {
        void this.prisma.externalApiKey.update({
          where: { id: candidate.id },
          data: { lastUsedAt: new Date() },
        });

        return true;
      }
    }

    throw new UnauthorizedException('Invalid external API key');
  }

  private generateRawApiKey(): string {
    return `${this.API_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
  }

  private getKeyPrefix(rawApiKey: string): string {
    return rawApiKey.slice(0, 12);
  }
}
