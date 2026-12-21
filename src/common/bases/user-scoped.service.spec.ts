import { HttpException } from '@nestjs/common';
import { EntityManager, FindOperator, Repository } from 'typeorm';
import { UserOwnedEntity } from './user-owned.entity';
import { UserScopedService } from './user-scoped.service';

class Widget extends UserOwnedEntity {
  name: string;
}

class WidgetService extends UserScopedService<Widget> {
  constructor(repository: Repository<Widget>) {
    super(repository);
  }
}

const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const ALICE_WIDGET = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOB_WIDGET = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NEW_WIDGET = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DELETED_WIDGET = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function widget(id: string, userId: string, name: string): Widget {
  return Object.assign(new Widget(), { id, userId, name, deletedAt: null });
}

/** Mencocokkan `where` seperti Postgres: kesetaraan per kolom + `IsNull()`. */
function matches(row: Widget, where: object): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const actual = (row as unknown as Record<string, unknown>)[key];
    if (expected instanceof FindOperator) {
      return expected.type === 'isNull' && actual == null;
    }
    return actual === expected;
  });
}

/** Repository palsu di memori: memfilter persis sesuai kriteria yang dikirim service. */
function fakeRepository(rows: Widget[]) {
  return {
    metadata: { name: 'Widget' },
    target: Widget,
    findAndCount: jest.fn(({ where }: { where: object }) => {
      const found = rows.filter((row) => matches(row, where));
      return Promise.resolve([found, found.length]);
    }),
    findOneBy: jest.fn((where: object) =>
      Promise.resolve(rows.find((row) => matches(row, where)) ?? null),
    ),
    findOneByOrFail: jest.fn((where: object) => {
      const found = rows.find((row) => matches(row, where));
      return found
        ? Promise.resolve(found)
        : Promise.reject(new Error('EntityNotFound'));
    }),
    create: jest.fn((plain: object) => Object.assign(new Widget(), plain)),
    insert: jest.fn((entity: Widget) => {
      entity.id ??= NEW_WIDGET;
      rows.push(entity);
      return Promise.resolve({});
    }),
    update: jest.fn((criteria: object, values: object) => {
      const targets = rows.filter((row) => matches(row, criteria));
      targets.forEach((row) => Object.assign(row, values));
      return Promise.resolve({ affected: targets.length });
    }),
  };
}

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code: string,
  attr: string,
) {
  const error = await promise.then(
    () => {
      throw new Error('expected rejection');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpException);
  const httpError = error as HttpException;
  expect(httpError.getStatus()).toBe(status);
  const body = httpError.getResponse();
  const [first] = Array.isArray(body) ? body : [body];
  expect(first).toMatchObject({ code, attr });
  return httpError;
}

describe('UserScopedService', () => {
  let rows: Widget[];
  let repository: ReturnType<typeof fakeRepository>;
  let service: WidgetService;

  beforeEach(() => {
    rows = [
      widget(ALICE_WIDGET, ALICE, 'dompet alice'),
      widget(BOB_WIDGET, BOB, 'dompet bob'),
      Object.assign(widget(DELETED_WIDGET, ALICE, 'dompet terhapus'), {
        deletedAt: new Date('2026-12-01T00:00:00.000Z'),
      }),
    ];
    repository = fakeRepository(rows);
    service = new WidgetService(repository as unknown as Repository<Widget>);
  });

  describe('findOneForUserOrFail', () => {
    it('mengembalikan baris milik pengguna', async () => {
      await expect(
        service.findOneForUserOrFail(ALICE, ALICE_WIDGET),
      ).resolves.toMatchObject({ id: ALICE_WIDGET, userId: ALICE });
    });

    it('baris milik pengguna lain → 404 notFound, identik dengan baris yang tidak ada', async () => {
      const foreign = await expectHttpError(
        service.findOneForUserOrFail(BOB, ALICE_WIDGET),
        404,
        'notFound',
        'id',
      );
      const missing = await expectHttpError(
        service.findOneForUserOrFail(BOB, NEW_WIDGET),
        404,
        'notFound',
        'id',
      );
      expect(foreign.getResponse()).toEqual(missing.getResponse());
      expect(repository.findOneBy).toHaveBeenCalledWith(
        expect.objectContaining({ id: ALICE_WIDGET, userId: BOB }),
      );
    });

    it('baris soft-deleted milik pengguna sendiri → 404 notFound', async () => {
      await expectHttpError(
        service.findOneForUserOrFail(ALICE, DELETED_WIDGET),
        404,
        'notFound',
        'id',
      );
    });
  });

  describe('findAllForUser', () => {
    it('hanya mengembalikan baris milik pengguna, walau `where` menyisipkan userId lain', async () => {
      const [data, total] = await service.findAllForUser(
        BOB,
        { page: 1, limit: 10 },
        { userId: ALICE },
      );

      expect(data.map((row) => row.id)).toEqual([BOB_WIDGET]);
      expect(total).toBe(1);
    });

    it('menerjemahkan page/limit; isPaginate=false mengambil semua', async () => {
      await service.findAllForUser(ALICE, { page: 3, limit: 20 });
      expect(repository.findAndCount).toHaveBeenLastCalledWith(
        expect.objectContaining({ take: 20, skip: 40 }),
      );

      await service.findAllForUser(ALICE, {
        page: 3,
        limit: 20,
        isPaginate: false,
      });
      expect(repository.findAndCount).toHaveBeenLastCalledWith(
        expect.objectContaining({ take: undefined, skip: undefined }),
      );
    });

    it('order default createdAt:DESC dengan pemecah seri id', async () => {
      await service.findAllForUser(ALICE, { page: 1, limit: 10 });
      expect(repository.findAndCount).toHaveBeenLastCalledWith(
        expect.objectContaining({ order: { createdAt: 'DESC', id: 'ASC' } }),
      );
    });

    it('menerima field whitelist, termasuk beberapa field', async () => {
      await service.findAllForUser(ALICE, {
        page: 1,
        limit: 10,
        orderBy: 'name:ASC,createdAt:DESC',
      });
      expect(repository.findAndCount).toHaveBeenLastCalledWith(
        expect.objectContaining({
          order: { name: 'ASC', createdAt: 'DESC', id: 'ASC' },
        }),
      );
    });

    it.each([
      'userId:ASC',
      'passwordHash:DESC',
      'id:ASC',
      'name:asc',
      'name',
      'name:ASC:x',
      'name:ASC,updatedAt:DESC',
    ])(
      'orderBy di luar whitelist (%s) ditolak 400 isIn tanpa query',
      async (orderBy) => {
        await expectHttpError(
          service.findAllForUser(ALICE, { page: 1, limit: 10, orderBy }),
          400,
          'isIn',
          'orderBy',
        );
        expect(repository.findAndCount).not.toHaveBeenCalled();
      },
    );
  });

  describe('createForUser', () => {
    it('memakai userId dari argumen; userId dan relasi user di data diabaikan', async () => {
      const created = await service.createForUser(BOB, {
        name: 'baru',
        userId: ALICE,
        user: { id: ALICE },
      });

      const inserted = repository.insert.mock.calls[0][0];
      expect(inserted.userId).toBe(BOB);
      expect(inserted.user).toBeUndefined();
      expect(created).toMatchObject({
        id: NEW_WIDGET,
        userId: BOB,
        name: 'baru',
      });
    });

    it('memakai INSERT, bukan save, sehingga id yang sudah ada tidak bisa menimpa baris lain', async () => {
      await service.createForUser(BOB, { id: ALICE_WIDGET, name: 'curang' });

      expect(repository.insert).toHaveBeenCalledTimes(1);
      expect(repository.update).not.toHaveBeenCalled();
      expect(rows[0]).toMatchObject({ userId: ALICE, name: 'dompet alice' });
    });

    it('memakai repository dari EntityManager bila diberikan (transaksi)', async () => {
      const txRepository = fakeRepository(rows);
      const getRepository = jest.fn(() => txRepository);
      const manager = { getRepository } as unknown as EntityManager;

      await service.createForUser(ALICE, { name: 'tx' }, manager);

      expect(getRepository).toHaveBeenCalledWith(Widget);
      expect(txRepository.insert).toHaveBeenCalledTimes(1);
      expect(repository.insert).not.toHaveBeenCalled();
    });
  });

  describe('updateForUser', () => {
    it('memperbarui baris milik pengguna; id/userId/user di data diabaikan', async () => {
      const updated = await service.updateForUser(ALICE, ALICE_WIDGET, {
        name: 'ganti',
        id: BOB_WIDGET,
        userId: BOB,
        user: { id: BOB },
      });

      expect(repository.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: ALICE_WIDGET, userId: ALICE }),
        { name: 'ganti' },
      );
      expect(updated).toMatchObject({
        id: ALICE_WIDGET,
        userId: ALICE,
        name: 'ganti',
      });
      expect(rows[1]).toMatchObject({ userId: BOB, name: 'dompet bob' });
    });

    it('baris milik pengguna lain → 404 notFound dan tidak berubah', async () => {
      await expectHttpError(
        service.updateForUser(BOB, ALICE_WIDGET, { name: 'diretas' }),
        404,
        'notFound',
        'id',
      );
      expect(rows[0].name).toBe('dompet alice');
    });

    it('data kosong tidak menjalankan UPDATE tetapi tetap memeriksa kepemilikan', async () => {
      await expect(
        service.updateForUser(ALICE, ALICE_WIDGET, {}),
      ).resolves.toMatchObject({ id: ALICE_WIDGET });
      await expectHttpError(
        service.updateForUser(BOB, ALICE_WIDGET, { userId: BOB }),
        404,
        'notFound',
        'id',
      );
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('baris soft-deleted → 404 notFound, baik dengan data maupun data kosong', async () => {
      await expectHttpError(
        service.updateForUser(ALICE, DELETED_WIDGET, { name: 'hidup lagi' }),
        404,
        'notFound',
        'id',
      );
      await expectHttpError(
        service.updateForUser(ALICE, DELETED_WIDGET, {}),
        404,
        'notFound',
        'id',
      );
      expect(rows[2].name).toBe('dompet terhapus');
    });
  });
});
