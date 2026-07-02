import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { Prisma } from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { DictionaryItemType } from '../dictionary.types';
import { CreateDictionaryItemDto } from '../dto/createDictionaryItem.dto';
import { DictionaryListQueryDto } from '../dto/dictionaryListQuery.dto';
import { UpdateDictionaryItemDto } from '../dto/updateDictionaryItem.dto';
import {
  ACTIVE_TEST_FILTER,
  mapDictionaryRow,
  validateDto,
  withUniqueConflict,
} from '../settings.utils';
import { IDictionaryHandler } from './dictionary-handler.interface';

@Injectable()
export class DifficultiesHandler extends IDictionaryHandler {
  private readonly logger = new Logger(DifficultiesHandler.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async list(
    query: DictionaryListQueryDto
  ): Promise<InfiniteDataResponseType<DictionaryItemType>> {
    const where: Prisma.DictDifficultyWhereInput = { deletedAt: null };
    if (query.search) {
      where.OR = [
        { name: { contains: query.search, mode: 'insensitive' } },
        { nameEn: { contains: query.search, mode: 'insensitive' } },
      ];
    }
    const skip = (query.page - 1) * query.limit;

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.dictDifficulty.findMany({
        where,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip,
        take: query.limit,
      }),
      this.prisma.dictDifficulty.count({ where }),
    ]);

    const usageCounts = await this.batchCountUsage(rows.map((r) => r.id));
    const data = rows.map((row) =>
      mapDictionaryRow(row, null, usageCounts.get(row.id) ?? 0)
    );
    return { data, total };
  }

  async getOne(id: string): Promise<DictionaryItemType> {
    const row = await this.prisma.dictDifficulty.findFirst({
      where: { id, deletedAt: null },
    });
    if (!row) {
      throw new NotFoundException(`Difficulty "${id}" not found`);
    }
    return mapDictionaryRow(row, null, await this.countUsage(id));
  }

  async create(body: unknown): Promise<DictionaryItemType> {
    const dto = await validateDto(CreateDictionaryItemDto, body);
    const created = await withUniqueConflict(
      () =>
        this.prisma.dictDifficulty.create({
          data: {
            name: dto.name,
            nameEn: dto.nameEn,
            description: dto.description,
            descriptionEn: dto.descriptionEn,
          },
        }),
      'create difficulty'
    );
    this.logger.log(`Difficulty created: id="${created.id}"`);
    return mapDictionaryRow(created, null, 0);
  }

  async update(id: string, body: unknown): Promise<DictionaryItemType> {
    const dto = await validateDto(UpdateDictionaryItemDto, body);
    const existing = await this.prisma.dictDifficulty.findFirst({
      where: { id, deletedAt: null },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException(`Difficulty "${id}" not found`);
    }
    const updated = await withUniqueConflict(
      () =>
        this.prisma.dictDifficulty.update({
          where: { id },
          data: {
            name: dto.name,
            nameEn: dto.nameEn,
            description: dto.description,
            descriptionEn: dto.descriptionEn,
          },
        }),
      'update difficulty'
    );
    this.logger.log(`Difficulty updated: id="${updated.id}"`);
    return mapDictionaryRow(updated, null, await this.countUsage(id));
  }

  async softDelete(id: string): Promise<void> {
    const existing = await this.prisma.dictDifficulty.findFirst({
      where: { id, deletedAt: null },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException(`Difficulty "${id}" not found`);
    }
    const usageCount = await this.countUsage(id);
    if (usageCount > 0) {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        message: 'Dictionary entry is in use',
        usageCount,
      });
    }
    await this.prisma.dictDifficulty.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    this.logger.log(`Difficulty soft-deleted: id="${id}"`);
  }

  async countUsage(id: string): Promise<number> {
    return this.prisma.benchmarkTest.count({
      where: { difficultyId: id, ...ACTIVE_TEST_FILTER },
    });
  }

  private async batchCountUsage(ids: string[]): Promise<Map<string, number>> {
    const rows = await this.prisma.benchmarkTest.groupBy({
      by: ['difficultyId'],
      where: { difficultyId: { in: ids }, ...ACTIVE_TEST_FILTER },
      _count: { _all: true },
    });
    const counts = new Map<string, number>();
    for (const r of rows) {
      if (r.difficultyId) counts.set(r.difficultyId, r._count._all);
    }
    return counts;
  }
}
