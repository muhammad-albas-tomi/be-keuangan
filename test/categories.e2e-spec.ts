import { NestExpressApplication } from '@nestjs/platform-express';
import { CategoriesModule } from 'src/modules/categories/categories.module';
import { CategoriesService } from 'src/modules/categories/categories.service';
import { User } from 'src/modules/users/entities/user.entity';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import { createUser } from './utils/factories';

interface CategoryBody {
  id: string;
  name: string;
  kind: 'flexible' | 'fixed';
  monthlyLimit: number | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ErrorBody {
  type: string;
  errors: { code: string; detail: string; attr: string | null }[];
}

const ANY_STRING: unknown = expect.any(String);
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

describe('Kategori F06 (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;
  let alice: User;
  let bob: User;
  let aliceAuth: string;
  let bobAuth: string;

  const authOf = (user: User) =>
    `Bearer ${signAccessToken({ id: user.id, email: user.email })}`;

  const createCategory = async (
    auth: string,
    body: object,
  ): Promise<CategoryBody> => {
    const res = await request(http)
      .post('/api/v1/categories')
      .set('Authorization', auth)
      .send(body);
    expect(res.status).toBe(201);
    return (res.body as { data: CategoryBody }).data;
  };

  const patch = (auth: string, id: string, body: object) =>
    request(http)
      .patch(`/api/v1/categories/${id}`)
      .set('Authorization', auth)
      .send(body);

  const list = (auth: string, query: Record<string, string>) =>
    request(http)
      .get('/api/v1/categories')
      .query(query)
      .set('Authorization', auth);

  const expectError = (
    res: request.Response,
    status: number,
    type: string,
    code: string,
    attr: string | null,
  ) => {
    expect(res.status).toBe(status);
    const body = res.body as ErrorBody;
    expect(body.type).toBe(type);
    expect(body.errors).toEqual([{ code, detail: ANY_STRING, attr }]);
  };

  beforeAll(async () => {
    app = await createTestApp({ imports: [CategoriesModule] });
    http = app.getHttpServer();
    ds = app.get(DataSource);
    alice = await createUser(ds);
    bob = await createUser(ds);
    aliceAuth = authOf(alice);
    bobAuth = authOf(bob);
  });

  afterAll(async () => {
    await app.close();
  });

  it('semua rute butuh Bearer token (401) dan tidak ada DELETE', async () => {
    const res = await request(http).get('/api/v1/categories');
    expectError(res, 401, 'clientError', 'notAuthenticated', null);

    const { id } = await createCategory(aliceAuth, {
      name: 'Tanpa Hapus',
      kind: 'fixed',
    });
    const del = await request(http)
      .delete(`/api/v1/categories/${id}`)
      .set('Authorization', aliceAuth);
    expect(del.status).toBe(404);
  });

  describe('POST /categories', () => {
    it('201 dengan CategoryDto; nama di-trim, monthlyLimit default null', async () => {
      const res = await request(http)
        .post('/api/v1/categories')
        .set('Authorization', aliceAuth)
        .send({ name: '  Makan  ', kind: 'flexible' });

      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        data: {
          id: ANY_STRING,
          name: 'Makan',
          kind: 'flexible',
          monthlyLimit: null,
          archivedAt: null,
          createdAt: ANY_STRING,
          updatedAt: ANY_STRING,
        },
      });
    });

    it('monthlyLimit bigint dikembalikan sebagai number (sampai MAX_SAFE_INTEGER)', async () => {
      const created = await createCategory(aliceAuth, {
        name: 'Tabungan Besar',
        kind: 'fixed',
        monthlyLimit: Number.MAX_SAFE_INTEGER,
      });
      expect(created.monthlyLimit).toBe(Number.MAX_SAFE_INTEGER);

      const res = await request(http)
        .get(`/api/v1/categories/${created.id}`)
        .set('Authorization', aliceAuth);
      expect((res.body as { data: CategoryBody }).data.monthlyLimit).toBe(
        Number.MAX_SAFE_INTEGER,
      );
    });

    it.each<[string, object, string, string]>([
      ['name tidak ada', { kind: 'fixed' }, 'isString', 'name'],
      [
        'name kosong setelah trim',
        { name: '   ', kind: 'fixed' },
        'minLength',
        'name',
      ],
      [
        'name > 50',
        { name: 'x'.repeat(51), kind: 'fixed' },
        'maxLength',
        'name',
      ],
      ['kind tidak dikenal', { name: 'A', kind: 'monthly' }, 'isIn', 'kind'],
      [
        'monthlyLimit 0',
        { name: 'A', kind: 'fixed', monthlyLimit: 0 },
        'min',
        'monthlyLimit',
      ],
      [
        'monthlyLimit pecahan',
        { name: 'A', kind: 'fixed', monthlyLimit: 1.5 },
        'isInt',
        'monthlyLimit',
      ],
      [
        'monthlyLimit string',
        { name: 'A', kind: 'fixed', monthlyLimit: '1000' },
        'isInt',
        'monthlyLimit',
      ],
      [
        'monthlyLimit > MAX_SAFE_INTEGER',
        { name: 'A', kind: 'fixed', monthlyLimit: Number.MAX_SAFE_INTEGER + 1 },
        'max',
        'monthlyLimit',
      ],
      [
        'body berisi userId',
        { name: 'A', kind: 'fixed', userId: MISSING_ID },
        'whitelistValidation',
        'userId',
      ],
      [
        'body berisi archivedAt',
        { name: 'A', kind: 'fixed', archivedAt: null },
        'whitelistValidation',
        'archivedAt',
      ],
    ])('400 %s', async (_label, body, code, attr) => {
      const res = await request(http)
        .post('/api/v1/categories')
        .set('Authorization', aliceAuth)
        .send(body);
      expectError(res, 400, 'validationError', code, attr);
    });
  });

  describe('nama unik per pengguna, case-insensitive (A-2)', () => {
    let transport: CategoryBody;

    beforeAll(async () => {
      transport = await createCategory(aliceAuth, {
        name: 'Transport',
        kind: 'flexible',
      });
    });

    it.each(['TRANSPORT', 'transport', ' Transport '])(
      'POST %p → 409 categoryNameTaken',
      async (name) => {
        const res = await request(http)
          .post('/api/v1/categories')
          .set('Authorization', aliceAuth)
          .send({ name, kind: 'fixed' });
        expectError(res, 409, 'conflictError', 'categoryNameTaken', 'name');
      },
    );

    it('nama yang sama boleh dipakai pengguna lain', async () => {
      const created = await createCategory(bobAuth, {
        name: 'transport',
        kind: 'flexible',
      });
      expect(created.name).toBe('transport');
    });

    it('termasuk kategori yang diarsip', async () => {
      const archived = await createCategory(aliceAuth, {
        name: 'Arsip Lama',
        kind: 'fixed',
      });
      expect(
        (await patch(aliceAuth, archived.id, { archived: true })).status,
      ).toBe(200);

      const res = await request(http)
        .post('/api/v1/categories')
        .set('Authorization', aliceAuth)
        .send({ name: 'arsip lama', kind: 'fixed' });
      expectError(res, 409, 'conflictError', 'categoryNameTaken', 'name');
    });

    it('PATCH ganti nama ke nama kategori lain (beda kapitalisasi) → 409', async () => {
      const other = await createCategory(aliceAuth, {
        name: 'Bensin',
        kind: 'flexible',
      });
      const res = await patch(aliceAuth, other.id, { name: 'tRaNsPoRt' });
      expectError(res, 409, 'conflictError', 'categoryNameTaken', 'name');
    });

    it('PATCH ganti kapitalisasi nama sendiri → 200', async () => {
      const res = await patch(aliceAuth, transport.id, { name: 'TRANSPORT' });
      expect(res.status).toBe(200);
      expect((res.body as { data: CategoryBody }).data.name).toBe('TRANSPORT');
    });
  });

  describe('IDOR (D-15): kategori pengguna lain = 404', () => {
    let aliceCategory: CategoryBody;

    beforeAll(async () => {
      aliceCategory = await createCategory(aliceAuth, {
        name: 'Rahasia Alice',
        kind: 'fixed',
        monthlyLimit: 500000,
      });
    });

    it('GET kategori milik A oleh B → 404, body sama dengan ID tidak ada', async () => {
      const foreign = await request(http)
        .get(`/api/v1/categories/${aliceCategory.id}`)
        .set('Authorization', bobAuth);
      const missing = await request(http)
        .get(`/api/v1/categories/${MISSING_ID}`)
        .set('Authorization', bobAuth);

      expectError(foreign, 404, 'clientError', 'notFound', 'id');
      expect((foreign.body as ErrorBody).errors).toEqual(
        (missing.body as ErrorBody).errors,
      );
    });

    it('PATCH kategori milik A oleh B → 404 dan baris A tidak berubah', async () => {
      const res = await patch(bobAuth, aliceCategory.id, {
        name: 'Dibajak',
        monthlyLimit: null,
        archived: true,
      });
      expectError(res, 404, 'clientError', 'notFound', 'id');

      const own = await request(http)
        .get(`/api/v1/categories/${aliceCategory.id}`)
        .set('Authorization', aliceAuth);
      expect((own.body as { data: CategoryBody }).data).toEqual(aliceCategory);
    });

    it('daftar B tidak memuat kategori A', async () => {
      const res = await list(bobAuth, { status: 'all', isPaginate: 'false' });
      expect(res.status).toBe(200);
      const ids = (res.body as { data: CategoryBody[] }).data.map((c) => c.id);
      expect(ids).not.toContain(aliceCategory.id);
    });

    it('PATCH dengan userId di body → 400 whitelistValidation (tidak bisa memindahkan pemilik)', async () => {
      const res = await patch(aliceAuth, aliceCategory.id, { userId: bob.id });
      expectError(res, 400, 'validationError', 'whitelistValidation', 'userId');
    });

    it('id bukan UUID → 400 isUuid', async () => {
      const res = await request(http)
        .get('/api/v1/categories/123')
        .set('Authorization', aliceAuth);
      expectError(res, 400, 'validationError', 'isUuid', 'id');
    });
  });

  describe('PATCH /categories/:id', () => {
    let category: CategoryBody;

    beforeEach(async () => {
      category = await createCategory(aliceAuth, {
        name: `Listrik ${Math.random().toString(36).slice(2, 8)}`,
        kind: 'fixed',
        monthlyLimit: 300000,
      });
    });

    it('hanya field yang dikirim yang berubah; monthlyLimit null menghapus jatah', async () => {
      const res = await patch(aliceAuth, category.id, {
        kind: 'flexible',
        monthlyLimit: null,
      });
      expect(res.status).toBe(200);
      expect((res.body as { data: CategoryBody }).data).toEqual({
        ...category,
        kind: 'flexible',
        monthlyLimit: null,
        updatedAt: ANY_STRING,
      });
    });

    it('body kosong → 200 tanpa perubahan', async () => {
      const res = await patch(aliceAuth, category.id, {});
      expect(res.status).toBe(200);
      expect((res.body as { data: CategoryBody }).data).toEqual(category);
    });

    it('arsip lalu buka arsip, keduanya idempoten', async () => {
      const first = await patch(aliceAuth, category.id, { archived: true });
      expect(first.status).toBe(200);
      const archivedAt = (first.body as { data: CategoryBody }).data.archivedAt;
      expect(archivedAt).toEqual(ANY_STRING);

      const again = await patch(aliceAuth, category.id, { archived: true });
      expect(again.status).toBe(200);
      expect((again.body as { data: CategoryBody }).data.archivedAt).toBe(
        archivedAt,
      );

      const detail = await request(http)
        .get(`/api/v1/categories/${category.id}`)
        .set('Authorization', aliceAuth);
      expect((detail.body as { data: CategoryBody }).data.archivedAt).toBe(
        archivedAt,
      );

      for (let i = 0; i < 2; i++) {
        const unarchive = await patch(aliceAuth, category.id, {
          archived: false,
        });
        expect(unarchive.status).toBe(200);
        expect(
          (unarchive.body as { data: CategoryBody }).data.archivedAt,
        ).toBeNull();
      }
    });

    it.each<[string, object, string, string]>([
      ['name null', { name: null }, 'isString', 'name'],
      ['name kosong', { name: '' }, 'minLength', 'name'],
      ['kind null', { kind: null }, 'isIn', 'kind'],
      ['kind tidak dikenal', { kind: 'other' }, 'isIn', 'kind'],
      ['monthlyLimit negatif', { monthlyLimit: -1 }, 'min', 'monthlyLimit'],
      ['archived bukan boolean', { archived: 'true' }, 'isBoolean', 'archived'],
      ['archived null', { archived: null }, 'isBoolean', 'archived'],
      [
        'archivedAt langsung',
        { archivedAt: null },
        'whitelistValidation',
        'archivedAt',
      ],
      ['id di body', { id: MISSING_ID }, 'whitelistValidation', 'id'],
    ])('400 %s', async (_label, body, code, attr) => {
      const res = await patch(aliceAuth, category.id, body);
      expectError(res, 400, 'validationError', code, attr);
    });
  });

  describe('GET /categories: filter status & kind, seedDefaults', () => {
    let carol: User;
    let carolAuth: string;
    const names = (res: request.Response) =>
      (res.body as { data: CategoryBody[] }).data.map((c) => c.name);

    beforeAll(async () => {
      carol = await createUser(ds);
      carolAuth = authOf(carol);
      const service = app.get(CategoriesService);
      await ds.transaction((manager) =>
        service.seedDefaults(carol.id, manager),
      );

      const listed = await list(carolAuth, {
        kind: 'fixed',
        isPaginate: 'false',
      });
      const sewa = (listed.body as { data: CategoryBody[] }).data.find(
        (c) => c.name === 'Sewa',
      );
      expect(
        (await patch(carolAuth, sewa!.id, { archived: true })).status,
      ).toBe(200);
    });

    it('seedDefaults membuat 11 kategori D-23 tanpa jatah', async () => {
      const res = await list(carolAuth, {
        status: 'all',
        isPaginate: 'false',
        orderBy: 'name:ASC',
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: expect.any(Array) as unknown,
        meta: { page: 1, totalPage: 1, totalData: 11 },
      });
      const data = (res.body as { data: CategoryBody[] }).data;
      expect(data.every((c) => c.monthlyLimit === null)).toBe(true);
      expect(data.filter((c) => c.kind === 'flexible')).toHaveLength(6);
      expect(data.filter((c) => c.kind === 'fixed')).toHaveLength(5);
    });

    it('default status=active menyembunyikan arsip', async () => {
      const res = await list(carolAuth, { isPaginate: 'false' });
      expect(res.status).toBe(200);
      expect(names(res)).toHaveLength(10);
      expect(names(res)).not.toContain('Sewa');
    });

    it('status=archived hanya yang diarsip', async () => {
      const res = await list(carolAuth, { status: 'archived' });
      expect(names(res)).toEqual(['Sewa']);
    });

    it('kind=fixed & kind=flexible (dengan status)', async () => {
      const fixed = await list(carolAuth, {
        kind: 'fixed',
        orderBy: 'name:ASC',
      });
      expect(names(fixed)).toEqual([
        'Cicilan',
        'Internet',
        'Langganan',
        'Listrik',
      ]);

      const fixedAll = await list(carolAuth, { kind: 'fixed', status: 'all' });
      expect(names(fixedAll)).toHaveLength(5);

      const flexible = await list(carolAuth, {
        kind: 'flexible',
        orderBy: 'name:ASC',
      });
      expect(names(flexible)).toEqual([
        'Belanja harian',
        'Hiburan',
        'Kesehatan',
        'Lainnya',
        'Makan',
        'Transport',
      ]);
    });

    it('paginasi: meta page/totalPage/totalData', async () => {
      const res = await list(carolAuth, {
        status: 'all',
        page: '2',
        limit: '4',
        orderBy: 'name:DESC',
      });
      expect(res.status).toBe(200);
      expect((res.body as { meta: unknown }).meta).toEqual({
        page: 2,
        totalPage: 3,
        totalData: 11,
      });
      expect(names(res)).toHaveLength(4);
    });

    it.each<[Record<string, string>, string, string]>([
      [{ status: 'deleted' }, 'isIn', 'status'],
      [{ kind: 'monthly' }, 'isIn', 'kind'],
      [{ limit: '101' }, 'max', 'limit'],
      [{ search: 'x' }, 'whitelistValidation', 'search'],
      [{ withDeleted: 'true' }, 'whitelistValidation', 'withDeleted'],
      [{ onlyDeleted: 'true' }, 'whitelistValidation', 'onlyDeleted'],
    ])('400 untuk query %p', async (query, code, attr) => {
      const res = await list(carolAuth, query);
      expectError(res, 400, 'validationError', code, attr);
    });

    it('400 isIn untuk orderBy di luar whitelist (createdAt, name)', async () => {
      const res = await list(carolAuth, { orderBy: 'monthlyLimit:ASC' });
      expect(res.status).toBe(400);
      const body = res.body as { type: string; errors: unknown[] };
      expect(body.type).toBe('validationError');
      // `flat()`: bentuk sebelum/sesudah perbaikan AllExceptionFilter (array 400 bersarang).
      expect(body.errors.flat()[0]).toMatchObject({
        code: 'isIn',
        attr: 'orderBy',
      });
    });
  });
});
