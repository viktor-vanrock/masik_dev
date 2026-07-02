import { Injectable, Logger } from '@nestjs/common';
import { InfiniteDataResponseType } from '@/common/types/infiniteDataResponse.type';
import { Benchmark, Prisma } from '@/generated/prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { BenchmarkQueryDto } from '../dto/benchmarkQuery.dto';
import { CreateBenchmarkDto } from '../dto/createBenchmark.dto';
import { UpdateBenchmarkDto } from '../dto/updateBenchmark.dto';
import {
  BenchmarkOptionType,
  benchmarkWithCountInclude,
  BenchmarkWithCount,
} from '../types';
import { IBenchmarkRepository } from './benchmark.repository.interface';

@Injectable()
export class BenchmarkRepository implements IBenchmarkRepository {
  private readonly logger = new Logger(BenchmarkRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  async findAll(
    query: BenchmarkQueryDto
  ): Promise<InfiniteDataResponseType<BenchmarkWithCount>> {
    const where = this.buildWhere(query);
    const skip = (query.page - 1) * query.limit;

    const [data, total] = await this.prisma.$transaction([
      this.prisma.benchmark.findMany({
        where,
        include: benchmarkWithCountInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: query.limit,
      }),
      this.prisma.benchmark.count({ where }),
    ]);

    return { data, total };
  }

  async findOptions(): Promise<BenchmarkOptionType[]> {
    return this.prisma.benchmark.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, nameEn: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  async findById(id: string): Promise<Nullable<BenchmarkWithCount>> {
    return this.prisma.benchmark.findFirst({
      where: { id, deletedAt: null },
      include: benchmarkWithCountInclude,
    });
  }

  async findRawById(id: string): Promise<Nullable<Benchmark>> {
    return this.prisma.benchmark.findFirst({
      where: { id, deletedAt: null },
    });
  }

  async create(data: CreateBenchmarkDto): Promise<BenchmarkWithCount> {
    const created = await this.prisma.benchmark.create({
      data: {
        name: data.name,
        nameEn: data.nameEn,
        description: data.description,
        descriptionEn: data.descriptionEn,
      },
      include: benchmarkWithCountInclude,
    });

    this.logger.log(`Benchmark suite created: id="${created.id}"`);
    return created;
  }

  async updateById(
    id: string,
    data: UpdateBenchmarkDto
  ): Promise<BenchmarkWithCount> {
    const updated = await this.prisma.benchmark.update({
      where: { id },
      data: {
        name: data.name,
        nameEn: data.nameEn,
        description: data.description,
        descriptionEn: data.descriptionEn,
      },
      include: benchmarkWithCountInclude,
    });

    this.logger.log(`Benchmark suite updated: id="${updated.id}"`);
    return updated;
  }

  async softDeleteById(id: string): Promise<void> {
    await this.prisma.benchmark.update({
      where: { id },
      data: { deletedAt: new Date() },
    });

    this.logger.log(`Benchmark suite soft deleted: id="${id}"`);
  }

  async countActiveTests(id: string): Promise<number> {
    return this.prisma.benchmarkTest.count({
      where: { benchmarkId: id, deletedAt: null },
    });
  }

  async findDeletedByIdentity(
    name: string,
    nameEn: string
  ): Promise<Nullable<{ id: string; name: string; nameEn: string }>> {
    return this.prisma.benchmark.findFirst({
      where: {
        deletedAt: { not: null },
        OR: [{ name }, { nameEn }],
      },
      select: { id: true, name: true, nameEn: true },
    });
  }

  async findByIdIncludingDeleted(id: string): Promise<Nullable<BenchmarkWithCount>> {
    return this.prisma.benchmark.findFirst({
      where: { id },
      include: benchmarkWithCountInclude,
    });
  }

  async restoreById(id: string): Promise<BenchmarkWithCount> {
    const restored = await this.prisma.benchmark.update({
      where: { id },
      data: { deletedAt: null },
      include: benchmarkWithCountInclude,
    });
    this.logger.log(`Benchmark suite restored: id="${id}"`);
    return restored;
  }

  private buildWhere(
    query: BenchmarkQueryDto
  ): Prisma.BenchmarkWhereInput {
    const where: Prisma.BenchmarkWhereInput = {
      deletedAt: null,
    };

    if (query.search) {
      where.OR = [
        { name: { contains: query.search, mode: 'insensitive' } },
        { nameEn: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    return where;
  }
}
