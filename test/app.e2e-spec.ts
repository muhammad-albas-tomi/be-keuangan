import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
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

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
type Method = (typeof METHODS)[number];

/**
 * Seluruh rute terlindungi Sprint 1 + 2 (kontrak §2.3 S1, §3.3 S2). Parameter rute ditulis
 * `{nama}` (gaya OpenAPI) dan diganti `SOME_ID` saat dipanggil. Yang butuh Bearer harus 401, bukan 404.
 * Rute baru yang lupa didaftarkan di sini membuat tes dokumen OpenAPI di bawah gagal.
 */
const PROTECTED_ROUTES: [method: Method, path: string][] = [
  ['get', '/api/v1/me'],
  ['patch', '/api/v1/me'],
  ['delete', '/api/v1/me'],
  ['get', '/api/v1/accounts'],
  ['post', '/api/v1/accounts'],
  ['get', '/api/v1/accounts/{id}'],
  ['patch', '/api/v1/accounts/{id}'],
  ['delete', '/api/v1/accounts/{id}'],
  ['get', '/api/v1/categories'],
  ['post', '/api/v1/categories'],
  ['get', '/api/v1/categories/{id}'],
  ['patch', '/api/v1/categories/{id}'],
  ['get', '/api/v1/budgets/current'],
  ['put', '/api/v1/budgets/current'],
  ['put', '/api/v1/budgets/current/allocations/{categoryId}'],
  ['post', '/api/v1/budgets/current/allocations/move'],
  ['get', '/api/v1/goals'],
  ['post', '/api/v1/goals'],
  ['patch', '/api/v1/goals/{id}'],
  ['delete', '/api/v1/goals/{id}'],
  ['get', '/api/v1/sync/transactions'],
  ['post', '/api/v1/sync/transactions'],
];

const withSomeId = (path: string): string => path.replace(/\{\w+\}/g, SOME_ID);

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
      const res = await request(http)[method](withSomeId(path));

      expect(res.status).toBe(401);
      expect((res.body as ErrorBody).errors).toEqual([
        { code: 'notAuthenticated', detail: ANY_STRING, attr: null },
      ]);
    },
  );

  it('dokumen OpenAPI (Scalar /api/iqro) memuat tepat rute terlindungi di atas, semuanya bertanda Bearer', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );

    const bearerOperations: string[] = [];
    const openOperations: string[] = [];
    for (const [path, item] of Object.entries(document.paths)) {
      for (const method of METHODS) {
        const operation = item[method];
        if (!operation) continue;
        const secured = (operation.security ?? []).some(
          (requirement) => 'bearer' in requirement,
        );
        (secured ? bearerOperations : openOperations).push(`${method} ${path}`);
      }
    }

    expect(bearerOperations.sort()).toEqual(
      PROTECTED_ROUTES.map(([method, path]) => `${method} ${path}`).sort(),
    );
    // Sisanya hanya rute `/auth/*` (refresh/logout memakai cookie, bukan Bearer).
    expect(openOperations.every((key) => key.includes(' /api/v1/auth/'))).toBe(
      true,
    );
  });

  it('dokumen OpenAPI S2 bertipe sesuai kontrak §3 (envelope sinkron, id nullable, operasi, 401, kode error)', () => {
    const { paths, components } = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    const schemas = components?.schemas;
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

    // Sync 200 = envelope `{ data: SyncResultDto[] }`, bukan array telanjang (kontrak #21).
    const sync = paths['/api/v1/sync/transactions'];
    expect(sync?.post?.responses['200']).toMatchObject({
      content: { 'application/json': { schema: ref('ResponseSyncPushDto') } },
    });
    expect(schemas?.ResponseSyncPushDto).toMatchObject({
      required: ['data'],
      properties: {
        data: { type: 'array', items: ref('ResponseSyncResultDto') },
      },
    });
    expect(schemas?.ResponseSyncResultDto).toMatchObject({
      properties: {
        transaction: { nullable: true, allOf: [ref('ResponseTransactionDto')] },
      },
    });
    // Id nullable bertipe string (bukan `object` dari refleksi `string | null`), juga di input.
    for (const name of ['ResponseTransactionDto', 'TransactionInputDto']) {
      expect(schemas?.[name]).toMatchObject({
        properties: {
          toAccountId: { type: 'string', format: 'uuid', nullable: true },
          categoryId: { type: 'string', format: 'uuid', nullable: true },
        },
      });
    }
    // Operasi push = salah satu dari dua bentuk `SyncOperation` (kontrak §3.2).
    expect(schemas?.PushSyncDto).toMatchObject({
      properties: {
        operations: {
          items: {
            oneOf: [
              ref('SyncUpsertOperationDto'),
              ref('SyncDeleteOperationDto'),
            ],
          },
        },
      },
    });
    expect(schemas?.SyncUpsertOperationDto).toMatchObject({
      required: ['clientId', 'id', 'baseVersion', 'data'],
      properties: {
        baseVersion: { type: 'number', nullable: true },
        data: { allOf: [ref('TransactionInputDto')] },
      },
    });
    expect(schemas?.SyncDeleteOperationDto).toMatchObject({
      properties: { deleted: { enum: [true] } },
    });
    // `GET /budgets/current`: `data` null sebelum anggaran pertama (kontrak #13).
    expect(
      paths['/api/v1/budgets/current']?.get?.responses['200'],
    ).toMatchObject({
      content: {
        'application/json': {
          schema: {
            allOf: [
              {},
              {
                properties: {
                  data: { nullable: true, allOf: [ref('ResponseBudgetDto')] },
                },
              },
            ],
          },
        },
      },
    });

    // 401 terdokumentasi di rute sinkron dan DELETE (guard mengirimnya).
    for (const operation of [
      sync?.post,
      sync?.get,
      paths['/api/v1/goals/{id}']?.delete,
      paths['/api/v1/accounts/{id}']?.delete,
    ]) {
      expect(operation?.responses).toHaveProperty('401');
    }

    // Kode error §3.7 disebut di deskripsi rute anggaran, amplop, dan target.
    const mentions = (...codes: string[]): unknown => {
      const pattern: unknown = expect.stringMatching(
        new RegExp(codes.join('.*')),
      );
      return { description: pattern };
    };
    const allocation =
      paths['/api/v1/budgets/current/allocations/{categoryId}']?.put;
    expect(allocation?.responses['400']).toMatchObject(
      mentions(
        'categoryNotFlexible',
        'incomeRequired',
        'allocationExceedsFund',
      ),
    );
    expect(allocation?.responses['404']).toMatchObject(
      mentions('budgetNotFound'),
    );
    expect(
      paths['/api/v1/budgets/current/allocations/move']?.post?.responses['400'],
    ).toMatchObject(mentions('allocationInsufficient'));
    expect(
      paths['/api/v1/budgets/current']?.put?.responses['400'],
    ).toMatchObject(mentions('fixedItemCategoryInvalid'));
    expect(paths['/api/v1/goals/{id}']?.patch?.responses['409']).toMatchObject(
      mentions('goalLimitReached', 'goalPrimaryConflict'),
    );
    expect(paths['/api/v1/goals']?.post?.responses['400']).toMatchObject(
      mentions('goalUnrealistic', 'meta', 'maxRealistic'),
    );
    // `meta` item error opsional (aditif); `occurredAt` string ber-offset zona pengguna.
    const syncError = schemas?.ResponseSyncErrorDto as {
      properties: Record<string, unknown>;
      required?: string[];
    };
    expect(syncError.properties.meta).toMatchObject({ type: 'object' });
    expect(syncError.required ?? []).not.toContain('meta');
    expect(schemas?.ResponseTransactionDto).toMatchObject({
      properties: {
        occurredAt: {
          type: 'string',
          format: 'date-time',
          description: expect.stringContaining('users.timezone') as unknown,
        },
      },
    });
  });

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
