import {
  DeepPartial,
  EntityManager,
  FindOptionsOrder,
  FindOptionsWhere,
  IsNull,
  QueryDeepPartialEntity,
  Repository,
} from 'typeorm';
import { QueryParameterDto } from '../dto/query-parameter.dto';
import { BaseExceptionResponse } from './base.response';
import { BadRequestException } from './exceptions/templates/bad-request.exception';
import { NotFoundException } from './exceptions/templates/not-found.exception';
import { UserOwnedEntity } from './user-owned.entity';

type OrderDirection = 'ASC' | 'DESC';

/** Kunci yang tidak boleh diatur pemanggil: kepemilikan dan identitas baris. */
const PROTECTED_KEYS = ['id', 'userId', 'user'] as const;

/**
 * Service dasar untuk entitas milik pengguna (D-15, anti-IDOR).
 *
 * - Setiap query memfilter `userId` dari argumen (berasal dari token, bukan body).
 * - Baris milik pengguna lain diperlakukan sama dengan baris yang tidak ada: 404 `notFound`.
 * - `orderBy` di luar `orderableFields` ditolak: 400 `isIn` (`attr: 'orderBy'`).
 *
 * Tidak memakai `BaseService` LazyNest, yang mencari berdasarkan `id` saja.
 */
export abstract class UserScopedService<T extends UserOwnedEntity> {
  /** Field yang boleh dipakai `orderBy` (§2.1). Override di subclass bila perlu. */
  protected readonly orderableFields: readonly string[] = ['createdAt', 'name'];

  protected constructor(protected readonly repository: Repository<T>) {}

  async findAllForUser(
    userId: string,
    query: QueryParameterDto,
    where?: FindOptionsWhere<T>,
  ): Promise<[T[], number]> {
    const { page = 1, limit = 10, isPaginate = true, orderBy } = query;

    return this.repository.findAndCount({
      where: { ...where, userId } as FindOptionsWhere<T>,
      order: this.buildOrder(orderBy),
      take: isPaginate ? limit : undefined,
      skip: isPaginate ? (page - 1) * limit : undefined,
    });
  }

  async findOneForUserOrFail(userId: string, id: string): Promise<T> {
    const entity = await this.repository.findOneBy({
      id,
      userId,
      deletedAt: IsNull(),
    } as FindOptionsWhere<T>);

    if (!entity) {
      throw new NotFoundException(
        `${this.repository.metadata.name} tidak ditemukan`,
        'id',
      );
    }
    return entity;
  }

  /**
   * Membuat baris milik `userId`. `userId`/`user` di `data` diabaikan. Memakai INSERT
   * (bukan `save`) agar `id` yang sudah ada tidak pernah menimpa baris lain; bentrok PK → 409.
   * Baris dibaca ulang supaya nilai default DB ikut melewati transformer kolom.
   */
  async createForUser(
    userId: string,
    data: DeepPartial<T>,
    manager?: EntityManager,
  ): Promise<T> {
    const repository = manager
      ? manager.getRepository<T>(this.repository.target)
      : this.repository;

    const entity = repository.create({
      ...data,
      userId,
      user: undefined,
    } as DeepPartial<T>);
    await repository.insert(entity as QueryDeepPartialEntity<T>);

    return repository.findOneByOrFail({
      id: entity.id,
      userId,
    } as FindOptionsWhere<T>);
  }

  /**
   * Memperbarui baris milik `userId`. `id`, `userId`, dan `user` di `data` diabaikan.
   * Kriteria UPDATE memuat `userId`, jadi baris pengguna lain tidak pernah tersentuh (404).
   */
  async updateForUser(
    userId: string,
    id: string,
    data: QueryDeepPartialEntity<T>,
  ): Promise<T> {
    const values: Record<string, unknown> = { ...data };
    for (const key of PROTECTED_KEYS) delete values[key];

    if (Object.keys(values).length > 0) {
      const result = await this.repository.update(
        { id, userId, deletedAt: IsNull() } as FindOptionsWhere<T>,
        values as QueryDeepPartialEntity<T>,
      );
      if (!result.affected) {
        throw new NotFoundException(
          `${this.repository.metadata.name} tidak ditemukan`,
          'id',
        );
      }
    }

    return this.findOneForUserOrFail(userId, id);
  }

  /**
   * `orderBy=field:ASC|DESC[,field:ASC|DESC]`. Default `createdAt:DESC`.
   * `id` ditambahkan sebagai pemecah seri agar paginasi stabil.
   */
  private buildOrder(orderBy = 'createdAt:DESC'): FindOptionsOrder<T> {
    const order: Record<string, OrderDirection> = {};

    for (const item of orderBy.split(',')) {
      const [field, direction, ...rest] = item.trim().split(':');
      if (
        !this.orderableFields.includes(field) ||
        (direction !== 'ASC' && direction !== 'DESC') ||
        rest.length > 0
      ) {
        throw new BadRequestException([
          new BaseExceptionResponse(
            'isIn',
            `orderBy harus berbentuk field:ASC|DESC dengan field salah satu dari: ${this.orderableFields.join(', ')}`,
            'orderBy',
          ),
        ]);
      }
      order[field] = direction;
    }

    order.id ??= 'ASC';
    return order as FindOptionsOrder<T>;
  }
}
