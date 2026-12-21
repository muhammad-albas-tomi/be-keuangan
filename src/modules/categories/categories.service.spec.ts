import { HttpException } from '@nestjs/common';
import { EntityManager, QueryFailedError } from 'typeorm';
import { CategoriesRepository } from './categories.repository';
import { CategoriesService } from './categories.service';
import {
  Categories,
  CATEGORIES_USER_NAME_UNIQUE,
} from './entities/categories.entity';
import { CategoryKind } from './enums/kind.enum';

const USER_ID = '11111111-1111-4111-8111-111111111111';

function uniqueViolation(constraint: string): QueryFailedError {
  const driverError = Object.assign(new Error('duplicate key'), {
    code: '23505',
    constraint,
  });
  return new QueryFailedError('INSERT ...', [], driverError);
}

function serviceWithInsertError(error: Error): CategoriesService {
  const repository = {
    metadata: { name: 'Categories' },
    target: Categories,
    create: jest.fn((plain: object) => Object.assign(new Categories(), plain)),
    insert: jest.fn(() => Promise.reject(error)),
  };
  return new CategoriesService(repository as unknown as CategoriesRepository);
}

describe('CategoriesService', () => {
  describe('seedDefaults', () => {
    it('menyisipkan kategori bawaan D-23 (6 fleksibel + 5 tetap) milik pengguna lewat manager transaksi', async () => {
      const insert = jest.fn((rows: Partial<Categories>[]) =>
        Promise.resolve(rows),
      );
      const getRepository = jest.fn(() => ({ insert }));
      const manager = { getRepository } as unknown as EntityManager;
      const service = new CategoriesService({} as CategoriesRepository);

      await service.seedDefaults(USER_ID, manager);

      expect(getRepository).toHaveBeenCalledWith(Categories);
      expect(insert).toHaveBeenCalledTimes(1);
      const [rows] = insert.mock.calls[0];

      const namesOf = (kind: CategoryKind) =>
        rows.filter((row) => row.kind === kind).map((row) => row.name);
      expect(namesOf(CategoryKind.FLEXIBLE)).toEqual([
        'Makan',
        'Transport',
        'Belanja harian',
        'Hiburan',
        'Kesehatan',
        'Lainnya',
      ]);
      expect(namesOf(CategoryKind.FIXED)).toEqual([
        'Sewa',
        'Listrik',
        'Internet',
        'Cicilan',
        'Langganan',
      ]);
      expect(rows).toHaveLength(11);
      for (const row of rows) {
        expect(row).toMatchObject({ userId: USER_ID, monthlyLimit: null });
      }
    });
  });

  describe('pemetaan bentrok nama', () => {
    it('23505 pada indeks nama → 409 categoryNameTaken', async () => {
      const service = serviceWithInsertError(
        uniqueViolation(CATEGORIES_USER_NAME_UNIQUE),
      );

      const error = await service
        .create(USER_ID, { name: 'Makan', kind: CategoryKind.FLEXIBLE })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(409);
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'categoryNameTaken',
        attr: 'name',
      });
    });

    it('23505 pada constraint lain diteruskan apa adanya', async () => {
      const original = uniqueViolation('PK_categories');
      const service = serviceWithInsertError(original);

      await expect(
        service.create(USER_ID, { name: 'Makan', kind: CategoryKind.FIXED }),
      ).rejects.toBe(original);
    });
  });
});
