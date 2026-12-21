import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule } from 'src/app.module';
import { configureApp } from 'src/bootstrap/configure-app';
import { DEFAULT_CATEGORIES } from 'src/modules/categories/categories.service';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { testTypeOrmOptions, truncateAllTables } from './utils/app';

/**
 * `AppModule` sungguhan memakai `typeOrmConfig()` yang memuat entitas/migrasi dari `dist` dan DB dev.
 * Hanya konfigurasi koneksi itu yang diganti dengan konfigurasi harness (DB uji, entitas/migrasi dari
 * `src`; menolak DB tanpa "test" di namanya); daftar modul, provider global, dan `configureApp` asli.
 * Pabrik mock baru dipanggil saat `AppModule` membangun koneksi, setelah semua import statis selesai.
 */
jest.mock('src/database/database', () => ({
  typeOrmConfig: () => testTypeOrmOptions(new ConfigService()),
}));

interface ErrorBody {
  type: string;
  errors: { code: string; detail: string; attr: string | null }[];
}

interface SessionBody {
  data: { accessToken: string; user: { id: string } };
}

interface ListBody {
  data: { name: string }[];
}

interface BudgetBody {
  data: { income: number | null } | null;
}

interface MeBody {
  data: { id: string; username: string };
}

const ANY_STRING: unknown = expect.any(String);
const SOME_ID = '00000000-0000-4000-8000-000000000000';

/** Seluruh rute G2 (§2.3 breakdown). Yang butuh Bearer harus 401, bukan 404. */
const PROTECTED_ROUTES: [
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  path: string,
][] = [
  ['get', '/api/v1/me'],
  ['patch', '/api/v1/me'],
  ['delete', '/api/v1/me'],
  ['get', '/api/v1/accounts'],
  ['post', '/api/v1/accounts'],
  ['get', `/api/v1/accounts/${SOME_ID}`],
  ['patch', `/api/v1/accounts/${SOME_ID}`],
  ['delete', `/api/v1/accounts/${SOME_ID}`],
  ['get', '/api/v1/categories'],
  ['post', '/api/v1/categories'],
  ['get', `/api/v1/categories/${SOME_ID}`],
  ['patch', `/api/v1/categories/${SOME_ID}`],
  ['get', '/api/v1/budgets/current'],
  ['put', '/api/v1/budgets/current'],
];

describe('AppModule (smoke e2e)', () => {
  let app: NestExpressApplication;
  let http: App;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      logger: ['error', 'warn'],
    });
    configureApp(app);
    await app.init();
    await truncateAllTables(app.get(DataSource));
    http = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each(PROTECTED_ROUTES)(
    '%s %s aktif dan dilindungi (401, bukan 404)',
    async (method, path) => {
      const res = await request(http)[method](path);

      expect(res.status).toBe(401);
      expect((res.body as ErrorBody).errors).toEqual([
        { code: 'notAuthenticated', detail: ANY_STRING, attr: null },
      ]);
    },
  );

  it.each([
    ['/api/v1/auth/register', 400],
    ['/api/v1/auth/login', 400],
    ['/api/v1/auth/refresh', 403],
    ['/api/v1/auth/logout', 403],
  ])(
    'POST %s aktif (%i untuk permintaan kosong, bukan 404)',
    async (path, status) => {
      const res = await request(http).post(path).send({});

      expect(res.status).toBe(status);
    },
  );

  it('rute tak dikenal tetap 404 (pembeda dari rute aktif di atas)', async () => {
    const res = await request(http).get('/api/v1/tidak-ada');

    expect(res.status).toBe(404);
  });

  it('alur lengkap lewat AppModule: register → /me → 11 kategori bawaan', async () => {
    const registered = await request(http).post('/api/v1/auth/register').send({
      email: 'smoke@example.com',
      username: 'smoke_user',
      password: 'rahasia-sekali',
      name: 'Smoke',
    });
    expect(registered.status).toBe(201);
    const { data } = registered.body as SessionBody;
    const auth = `Bearer ${data.accessToken}`;

    const me = await request(http).get('/api/v1/me').set('Authorization', auth);
    expect(me.status).toBe(200);
    expect((me.body as MeBody).data).toMatchObject({
      id: data.user.id,
      username: 'smoke_user',
    });

    const categories = await request(http)
      .get('/api/v1/categories?isPaginate=false')
      .set('Authorization', auth);
    expect(categories.status).toBe(200);
    expect((categories.body as ListBody).data.map(({ name }) => name)).toEqual(
      expect.arrayContaining(DEFAULT_CATEGORIES.map(({ name }) => name)),
    );
    expect((categories.body as ListBody).data).toHaveLength(11);

    const accounts = await request(http)
      .get('/api/v1/accounts')
      .set('Authorization', auth);
    expect(accounts.status).toBe(200);

    // Anggaran G2: belum pernah ada → null; PUT membuat periode berjalan dan mengisi P.
    const empty = await request(http)
      .get('/api/v1/budgets/current')
      .set('Authorization', auth);
    expect(empty.status).toBe(200);
    expect((empty.body as BudgetBody).data).toBeNull();

    const filled = await request(http)
      .put('/api/v1/budgets/current')
      .set('Authorization', auth)
      .send({ income: 5_000_000 });
    expect(filled.status).toBe(200);
    expect((filled.body as BudgetBody).data).toMatchObject({
      income: 5_000_000,
    });
  });
});
