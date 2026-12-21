import { Injectable } from '@nestjs/common';
import { ConflictException } from 'src/common/bases/exceptions/templates/conflict.exception';
import { UserScopedService } from 'src/common/bases/user-scoped.service';
import {
  EntityManager,
  FindOptionsWhere,
  IsNull,
  Not,
  QueryDeepPartialEntity,
  QueryFailedError,
} from 'typeorm';
import { CategoriesRepository } from './categories.repository';
import { CreateCategoriesDto } from './dto/create-categories.dto';
import { FilteringCategoriesDto } from './dto/filtering-categories.dto';
import { UpdateCategoriesDto } from './dto/update-categories.dto';
import {
  Categories,
  CATEGORIES_USER_NAME_UNIQUE,
} from './entities/categories.entity';
import { CategoryKind, CategoryStatusFilter } from './enums/kind.enum';

/** Kategori bawaan saat registrasi (D-23), `monthlyLimit` null. */
export const DEFAULT_CATEGORIES: readonly {
  name: string;
  kind: CategoryKind;
}[] = [
  ...[
    'Makan',
    'Transport',
    'Belanja harian',
    'Hiburan',
    'Kesehatan',
    'Lainnya',
  ].map((name) => ({ name, kind: CategoryKind.FLEXIBLE })),
  ...['Sewa', 'Listrik', 'Internet', 'Cicilan', 'Langganan'].map((name) => ({
    name,
    kind: CategoryKind.FIXED,
  })),
];

const ARCHIVED_AT_FILTER: Record<
  CategoryStatusFilter,
  FindOptionsWhere<Categories>['archivedAt']
> = {
  [CategoryStatusFilter.ACTIVE]: IsNull(),
  [CategoryStatusFilter.ARCHIVED]: Not(IsNull()),
  [CategoryStatusFilter.ALL]: undefined,
};

@Injectable()
export class CategoriesService extends UserScopedService<Categories> {
  constructor(categoriesRepository: CategoriesRepository) {
    super(categoriesRepository);
  }

  findAll(
    userId: string,
    query: FilteringCategoriesDto,
  ): Promise<[Categories[], number]> {
    return this.findAllForUser(userId, query, {
      archivedAt: ARCHIVED_AT_FILTER[query.status],
      kind: query.kind,
    });
  }

  async create(userId: string, dto: CreateCategoriesDto): Promise<Categories> {
    try {
      return await this.createForUser(userId, {
        name: dto.name,
        kind: dto.kind,
        monthlyLimit: dto.monthlyLimit ?? null,
        createdBy: userId,
      });
    } catch (error) {
      throw toNameTaken(error);
    }
  }

  /**
   * Hanya field yang dikirim yang diubah. `archived: true` mempertahankan `archivedAt` yang sudah
   * ada (idempoten, atomik lewat `COALESCE`); `archived: false` mengosongkannya.
   */
  async update(
    userId: string,
    id: string,
    dto: UpdateCategoriesDto,
  ): Promise<Categories> {
    const values: QueryDeepPartialEntity<Categories> = {};
    if (dto.name !== undefined) values.name = dto.name;
    if (dto.kind !== undefined) values.kind = dto.kind;
    if (dto.monthlyLimit !== undefined) values.monthlyLimit = dto.monthlyLimit;
    if (dto.archived !== undefined) {
      values.archivedAt = dto.archived
        ? () => 'COALESCE("archivedAt", now())'
        : null;
    }
    if (Object.keys(values).length > 0) values.updatedBy = userId;

    try {
      return await this.updateForUser(userId, id, values);
    } catch (error) {
      throw toNameTaken(error);
    }
  }

  /**
   * Membuat kategori bawaan D-23 untuk pengguna baru dalam transaksi pemanggil (S1-BE-8).
   * Satu `INSERT` multi-baris; dipanggil sekali per pengguna (bentrok nama → error dari DB).
   */
  async seedDefaults(userId: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(Categories).insert(
      DEFAULT_CATEGORIES.map(({ name, kind }) => ({
        userId,
        name,
        kind,
        monthlyLimit: null,
        createdBy: userId,
      })),
    );
  }
}

/** 23505 pada indeks `(userId, lower(name))` → 409 `categoryNameTaken`; error lain diteruskan. */
function toNameTaken(error: unknown): unknown {
  const driverError: unknown =
    error instanceof QueryFailedError ? error.driverError : undefined;
  if (
    driverError instanceof Error &&
    'constraint' in driverError &&
    driverError.constraint === CATEGORIES_USER_NAME_UNIQUE
  ) {
    return new ConflictException(
      'Nama kategori sudah dipakai.',
      'name',
      'categoryNameTaken',
    );
  }
  return error;
}
