import { Prisma } from '@/generated/prisma/client';

export type BenchmarkResponseType = {
  id: string;
  name: string;
  nameEn: string;
  description: string | null;
  descriptionEn: string | null;
  benchmarkTestsCount: number;
  createdAt: string;
  updatedAt: string;
};

export type BenchmarkOptionType = {
  id: string;
  name: string;
  nameEn: string;
};

export const benchmarkWithCountInclude = {
  _count: {
    select: {
      tests: {
        where: {
          deletedAt: null,
        },
      },
    },
  },
} satisfies Prisma.BenchmarkInclude;

export type BenchmarkWithCount = Prisma.BenchmarkGetPayload<{
  include: typeof benchmarkWithCountInclude;
}>;
