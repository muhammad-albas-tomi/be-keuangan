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
  data: { id: string; username: string; pendingTimezone: unknown };
}

interface DailyLimitBody {
  data: { source: string; flexibleFund: number };
}

const ANY_STRING: unknown = expect.any(String);
const SOME_ID = '00000000-0000-4000-8000-000000000000';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
type Method = (typeof METHODS)[number];

/**
 * Seluruh rute terlindungi Sprint 1 + 2 + 3 (kontrak §2.3 S1, §3.3 S2, §1 S3). Parameter rute ditulis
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
  // S3 #23–#28.
  ['get', '/api/v1/daily-limit'],
  ['get', '/api/v1/recurring'],
  ['post', '/api/v1/recurring'],
  ['get', '/api/v1/recurring/upcoming'],
  ['patch', '/api/v1/recurring/{id}'],
  ['delete', '/api/v1/recurring/{id}'],
  // S4 #30–#40 (kontrak S4 §1).
  ['get', '/api/v1/push/config'],
  ['get', '/api/v1/me/notification-settings'],
  ['put', '/api/v1/me/notification-settings'],
  ['post', '/api/v1/me/push-subscriptions'],
  ['delete', '/api/v1/me/push-subscriptions'],
  ['post', '/api/v1/me/notifications/test'],
  ['get', '/api/v1/advice'],
  ['post', '/api/v1/advice/{id}/feedback'],
  ['get', '/api/v1/reports/periods'],
  ['get', '/api/v1/reports/monthly'],
  ['get', '/api/v1/exports/transactions.csv'],
];

/** Kode error baru kontrak S3 §8. */
const S3_ERROR_CODES = [
  'dateInFuture',
  'snapshotNotFound',
  'startOnInPast',
  'scheduleFieldInvalid',
  'recurringLimitReached',
  'recurringTypeImmutable',
  'accountHasRecurringRules',
  'sourceNotAllowed',
  'sourceImmutable',
];

/** Kode error baru kontrak S4 §11, plus `isPushKeys` (validasi `keys` langganan push). */
const S4_ERROR_CODES = [
  'pushEndpointNotAllowed',
  'pushNotConfigured',
  'noPushSubscription',
  'dateRangeInvalid',
  'exportTooLarge',
  'isPushKeys',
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

  it('dokumen OpenAPI S3 sesuai kontrak §2–§5 dan §8 (rute baru, DTO, status, kode error)', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    const { paths, components } = document;
    const schemas = components?.schemas;
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    const envelope = (name: string): object => ({
      content: {
        'application/json': {
          schema: {
            allOf: [{}, { properties: { data: ref(name) } }],
          },
        },
      },
    });
    const mentions = (...codes: string[]): object => ({
      description: expect.stringMatching(
        new RegExp(codes.join('.*')),
      ) as unknown,
    });

    // Setiap kode §8 terdokumentasi di suatu tempat (deskripsi respons atau field).
    const text = JSON.stringify(document);
    for (const code of S3_ERROR_CODES) {
      expect(text).toContain(`\`${code}\``);
    }

    // #23 `GET /daily-limit`.
    const dailyLimit = paths['/api/v1/daily-limit']?.get;
    expect(dailyLimit?.responses['200']).toMatchObject(
      envelope('ResponseDailyLimitDto'),
    );
    expect(dailyLimit?.responses['400']).toMatchObject(
      mentions('dateInFuture', 'incomeRequired'),
    );
    expect(dailyLimit?.responses['404']).toMatchObject(
      mentions('budgetNotFound', 'snapshotNotFound'),
    );
    expect(dailyLimit?.parameters).toEqual([
      expect.objectContaining({ name: 'date', in: 'query', required: false }),
    ]);
    expect(schemas?.ResponseDailyLimitDto).toMatchObject({
      properties: {
        source: { enum: ['live', 'snapshot'] },
        status: { enum: ['green', 'yellow', 'red'] },
      },
    });
    expect(
      (schemas?.ResponseDailyLimitDto as { required: string[] }).required,
    ).toEqual([
      'date',
      'source',
      'periodStart',
      'periodEnd',
      'totalDays',
      'daysLeft',
      'flexibleFund',
      'spentBeforeToday',
      'spentToday',
      'limit',
      'remainingToday',
      'remainingPeriod',
      'status',
      'initialPlan',
      'carryOver',
    ]);

    // #24–#28 `/recurring`.
    const list = paths['/api/v1/recurring']?.get;
    const orderBy = (list?.parameters ?? []).filter(
      (parameter) => 'name' in parameter && parameter.name === 'orderBy',
    );
    expect(orderBy).toEqual([
      expect.objectContaining({
        description: expect.stringContaining('`nextRunOn`') as unknown,
      }),
    ]);
    expect(list?.parameters).toContainEqual(
      expect.objectContaining({
        name: 'status',
        schema: expect.objectContaining({
          enum: ['active', 'paused', 'all'],
          default: 'all',
        }) as unknown,
      }),
    );
    const create = paths['/api/v1/recurring']?.post;
    expect(create?.responses['201']).toMatchObject(
      envelope('ResponseRecurringRuleDto'),
    );
    expect(create?.responses['400']).toMatchObject(
      mentions(
        'startOnInPast',
        'scheduleFieldInvalid',
        'categoryRequired',
        'categoryNotAllowed',
        'accountNotFound',
        'categoryNotFound',
      ),
    );
    expect(create?.responses['409']).toMatchObject(
      mentions('recurringLimitReached'),
    );
    const rule = paths['/api/v1/recurring/{id}'];
    expect(rule?.patch?.responses['200']).toMatchObject(
      envelope('ResponseRecurringRuleDto'),
    );
    expect(rule?.patch?.responses['400']).toMatchObject(
      mentions('scheduleFieldInvalid', 'recurringTypeImmutable'),
    );
    expect(rule?.patch?.responses).toHaveProperty('404');
    expect(Object.keys(rule?.delete?.responses ?? {}).sort()).toEqual([
      '204',
      '401',
      '404',
    ]);
    expect(
      paths['/api/v1/recurring/upcoming']?.get?.responses['200'],
    ).toMatchObject({
      content: {
        'application/json': {
          schema: {
            properties: {
              data: {
                type: 'array',
                items: ref('ResponseRecurringUpcomingDto'),
              },
            },
          },
        },
      },
    });
    expect(
      (schemas?.ResponseRecurringRuleDto as { required: string[] }).required,
    ).toEqual([
      'id',
      'name',
      'type',
      'accountId',
      'categoryId',
      'amount',
      'note',
      'frequency',
      'dayOfWeek',
      'dayOfMonth',
      'startOn',
      'nextRunOn',
      'lastRunOn',
      'pausedAt',
      'lastError',
      'createdAt',
      'updatedAt',
    ]);
    expect(schemas?.ResponseRecurringRuleDto).toMatchObject({
      properties: {
        type: { enum: ['expense', 'income'] },
        frequency: { enum: ['daily', 'weekly', 'monthly'] },
        categoryId: { type: 'string', nullable: true },
        dayOfWeek: { type: 'number', nullable: true },
        dayOfMonth: { type: 'number', nullable: true },
        nextRunOn: { type: 'string', nullable: true },
        lastRunOn: { type: 'string', nullable: true },
        pausedAt: { type: 'string', nullable: true },
        lastError: { type: 'string', nullable: true },
      },
    });
    expect(
      (schemas?.ResponseRecurringUpcomingDto as { required: string[] })
        .required,
    ).toEqual([
      'ruleId',
      'name',
      'type',
      'amount',
      'accountId',
      'categoryId',
      'dueOn',
      'daysUntil',
      'isFixedBill',
      'remind',
    ]);

    // #20 dan #21/#22 yang berubah.
    expect(
      paths['/api/v1/accounts/{id}']?.delete?.responses['409'],
    ).toMatchObject(
      mentions('accountHasTransactions', 'accountHasRecurringRules'),
    );
    for (const name of ['ResponseTransactionDto', 'TransactionInputDto']) {
      expect(schemas?.[name]).toMatchObject({
        properties: {
          source: { enum: ['manual', 'adjustment', 'recurring'] },
        },
      });
    }
    expect(schemas?.TransactionInputDto).toMatchObject({
      properties: {
        source: mentions('sourceNotAllowed', 'sourceImmutable'),
      },
    });

    // #29 `/me`: `MeDto` = `UserDto` + `pendingTimezone` (nullable).
    for (const operation of [
      paths['/api/v1/me']?.get,
      paths['/api/v1/me']?.patch,
    ]) {
      expect(operation?.responses['200']).toMatchObject({
        content: {
          'application/json': {
            schema: { properties: { data: ref('ResponseMeDto') } },
          },
        },
      });
    }
    expect(schemas?.ResponseMeDto).toMatchObject({
      required: expect.arrayContaining(['pendingTimezone']) as unknown,
      properties: {
        pendingTimezone: {
          nullable: true,
          allOf: [ref('PendingTimezoneDto')],
        },
      },
    });
    expect(schemas?.PendingTimezoneDto).toMatchObject({
      required: ['timezone', 'effectiveOn'],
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

  it('dokumen OpenAPI S4 mendokumentasikan setiap kode error kontrak §11', () => {
    const text = JSON.stringify(
      SwaggerModule.createDocument(
        app,
        new DocumentBuilder().addBearerAuth().build(),
      ),
    );
    for (const code of S4_ERROR_CODES) {
      expect(text).toContain(`\`${code}\``);
    }
  });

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

    // Modul S3 terdaftar di AppModule: batas harian live, daftar aturan berulang kosong, `pendingTimezone`.
    const limit = await request(http)
      .get('/api/v1/daily-limit')
      .set('Authorization', auth);
    expect(limit.status).toBe(200);
    expect((limit.body as DailyLimitBody).data).toMatchObject({
      source: 'live',
      flexibleFund: 5_000_000,
    });
    const upcoming = await request(http)
      .get('/api/v1/recurring/upcoming')
      .set('Authorization', auth);
    expect(upcoming.status).toBe(200);
    expect(upcoming.body).toEqual({ data: [] });
    expect((me.body as MeBody).data.pendingTimezone).toBeNull();
  });
});
