import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import { AccountsModule } from 'src/modules/accounts/accounts.module';
import { AdviceFeedback } from 'src/modules/advice/enums/advice-feedback.enum';
import { AdviceRuleCode } from 'src/modules/advice/enums/advice-rule-code.enum';
import { AuthModule } from 'src/modules/auth/auth.module';
import { CategoriesModule } from 'src/modules/categories/categories.module';
import { DEFAULT_CATEGORIES } from 'src/modules/categories/categories.service';
import { Categories } from 'src/modules/categories/entities/categories.entity';
import { GoalType } from 'src/modules/goals/enums/goal-type.enum';
import { NotificationKind } from 'src/modules/notifications/enums/notification-kind.enum';
import { RecurringRuleType } from 'src/modules/recurring/enums/recurring-rule-type.enum';
import { SyncReceipt } from 'src/modules/sync/entities/sync-receipt.entity';
import { TransactionSource } from 'src/modules/transactions/enums/transaction-source.enum';
import { TransactionType } from 'src/modules/transactions/enums/transaction-type.enum';
import { User } from 'src/modules/users/entities/user.entity';
import { UsersModule } from 'src/modules/users/users.module';
import { EnvironmentVariables } from 'src/config/env.validation';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import { createAccount, createTransaction } from './utils/factories';
import {
  createAllocation,
  createBudget,
  createFixedItem,
  createGoal,
} from './utils/planning-factories';
import {
  createDailySnapshot,
  createRecurringRule,
} from './utils/sprint3-factories';
import {
  createAdviceLog,
  createNotificationLog,
  createPushSubscription,
} from './utils/sprint4-factories';

interface ErrorBody {
  type: string;
  errors: { code: string; detail: string; attr: string | null }[];
}

interface SessionBody {
  data: { accessToken: string; user: { id: string; email: string } };
}

interface AccountBody {
  data: { id: string };
}

/**
 * Semua tabel milik pengguna (peta §7.6 TECH DOC). Tabel baru wajib ditambahkan di sini dan di
 * `SEEDED`: tes katalog di bawah gagal bila ada tabel `public` yang belum terdaftar.
 */
const OWNED_TABLES = [
  'users',
  'refresh_tokens',
  'accounts',
  'categories',
  'transactions',
  'sync_receipts',
  'budgets',
  'budget_fixed_items',
  'category_allocations',
  'goals',
  'daily_snapshots',
  'recurring_rules',
  'advice_log',
  'push_subscriptions',
  'notification_log',
] as const;

type OwnedTable = (typeof OWNED_TABLES)[number];
type Rows = Record<OwnedTable, number>;

interface Actor {
  id: string;
  email: string;
  username: string;
  password: string;
  accessToken: string;
}

/**
 * Data yang disemai `signUp` untuk setiap pengguna, per tabel (satu sesi refresh dari register;
 * `loginAgain` menambah satu). S2: akun kedua; lima transaksi (pengeluaran, pemasukan, transfer,
 * penyesuaian, satu tombstone); tiga receipt sinkron; satu anggaran dengan satu tagihan tetap dan
 * satu jatah; dua target (tabungan utama dan batas belanja yang diarsip). S3: dua snapshot harian,
 * dua aturan berulang (aktif dan dijeda), satu transaksi `recurring` hasil aturan. S4: dua saran
 * (satu berumpan balik), dua langganan push (dua perangkat), dua log notifikasi (peringatan batas
 * dan pengingat tagihan ber-`refKey` `ruleId:dueOn` aturan pengguna).
 * Akun/kategori yang dirujuk transaksi, tagihan, jatah, dan aturan berulang memakai FK `NO ACTION`
 * (D-30): `DELETE /me` tetap harus menghapus semuanya dalam satu `DELETE FROM users` (B5).
 */
const SEEDED: Rows = {
  users: 1,
  refresh_tokens: 1,
  accounts: 2,
  categories: DEFAULT_CATEGORIES.length,
  transactions: 6,
  sync_receipts: 3,
  budgets: 1,
  budget_fixed_items: 1,
  category_allocations: 1,
  goals: 2,
  daily_snapshots: 2,
  recurring_rules: 2,
  advice_log: 2,
  push_subscriptions: 2,
  notification_log: 2,
};

/** Tabel S4 yang barisnya dibandingkan per id untuk pengguna yang tidak menghapus akun. */
const SPRINT4_TABLES = [
  'advice_log',
  'push_subscriptions',
  'notification_log',
] as const;

const EMPTY: Rows = Object.fromEntries(
  OWNED_TABLES.map((table) => [table, 0]),
) as Rows;

const ALLOWED_ORIGIN = 'http://localhost:3000';
const ANY_STRING: unknown = expect.any(String);

describe('Hapus akun DELETE /me (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;
  let throttleLimit: number;

  beforeAll(async () => {
    app = await createTestApp({
      imports: [AuthModule, UsersModule, CategoriesModule, AccountsModule],
    });
    // `X-Forwarded-For` dipercaya (membedakan IP klien) hanya di berkas ini. `TRUST_PROXY` env
    // tidak bisa dipakai: `ConfigModule.forRoot` membacanya saat modul diimpor.
    app.set('trust proxy', true);
    http = app.getHttpServer();
    ds = app.get(DataSource);
    throttleLimit = app
      .get<ConfigService<EnvironmentVariables, true>>(ConfigService)
      .get('THROTTLE_AUTH_LIMIT', { infer: true });
  });

  // Semua request supertest berasal dari satu IP: kosongkan hitungan throttle per tes.
  beforeEach(() => {
    app.get<ThrottlerStorageService>(ThrottlerStorage).onApplicationShutdown();
  });

  afterAll(async () => {
    await app.close();
  });

  const bearer = (token: string) => `Bearer ${token}`;

  /** Pengguna nyata lewat register (user + 11 kategori bawaan + sesi refresh), plus satu akun. */
  async function signUp(label: string): Promise<Actor> {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
    const password = `sandi-${label}-${suffix}`;
    const email = `${label}_${suffix}@example.test`;
    const username = `${label}_${suffix}`;
    const res = await request(http)
      .post('/api/v1/auth/register')
      .send({ email, username, password, name: label });
    expect(res.status).toBe(201);
    const { data } = res.body as SessionBody;

    const account = await request(http)
      .post('/api/v1/accounts')
      .set('Authorization', bearer(data.accessToken))
      .send({
        name: 'Dompet',
        type: 'cash',
        icon: 'wallet',
        openingBalance: 50,
      });
    expect(account.status).toBe(201);
    const { data: created } = account.body as AccountBody;
    await seedLedger(data.user.id, created.id);
    await seedPlanning(data.user.id);
    await seedSprint3(data.user.id, created.id);
    await seedSprint4(data.user.id);

    return {
      id: data.user.id,
      email,
      username,
      password,
      accessToken: data.accessToken,
    };
  }

  /** Akun kedua + transaksi dari setiap bentuk + tombstone + receipt, semuanya merujuk akun/kategori pengguna. */
  async function seedLedger(userId: string, accountId: string): Promise<void> {
    const savings = await createAccount(ds, userId);
    const category = await ds
      .getRepository(Categories)
      .findOneByOrFail({ userId, name: 'Makan' });
    const expense = await createTransaction(ds, userId, {
      accountId,
      categoryId: category.id,
    });
    await createTransaction(ds, userId, {
      type: TransactionType.INCOME,
      accountId,
    });
    await createTransaction(ds, userId, {
      type: TransactionType.TRANSFER,
      accountId,
      toAccountId: savings.id,
    });
    await createTransaction(ds, userId, {
      type: TransactionType.EXPENSE,
      source: TransactionSource.ADJUSTMENT,
      accountId: savings.id,
    });
    const tombstone = await createTransaction(ds, userId, {
      accountId: savings.id,
      categoryId: category.id,
      deletedAt: new Date(),
    });
    const receipts = ds.getRepository(SyncReceipt);
    await receipts.save([
      receipts.create({
        userId,
        clientId: expense.clientId,
        transactionId: expense.id,
        status: 'created',
        errors: null,
      }),
      receipts.create({
        userId,
        clientId: tombstone.clientId,
        transactionId: tombstone.id,
        status: 'deleted',
        errors: null,
      }),
      receipts.create({
        userId,
        clientId: randomUUID(),
        transactionId: null,
        status: 'rejected',
        errors: [{ code: 'notFound', detail: 'tidak ada', attr: null }],
      }),
    ]);
  }

  /** Anggaran + tagihan tetap + jatah + dua target; merujuk kategori bawaan pengguna (NO ACTION). */
  async function seedPlanning(userId: string): Promise<void> {
    const categories = ds.getRepository(Categories);
    const rent = await categories.findOneByOrFail({ userId, name: 'Sewa' });
    const food = await categories.findOneByOrFail({ userId, name: 'Makan' });
    const budget = await createBudget(ds, { userId, income: 8_000_000 });
    await createFixedItem(ds, {
      userId,
      budgetId: budget.id,
      categoryId: rent.id,
      dueDay: 5,
    });
    await createAllocation(ds, {
      userId,
      budgetId: budget.id,
      categoryId: food.id,
    });
    await createGoal(ds, { userId, isPrimary: true });
    await createGoal(ds, {
      userId,
      type: GoalType.SPENDING_CAP,
      archivedAt: new Date(),
    });
  }

  /**
   * Baris S3: snapshot dua hari, aturan berulang aktif (pengeluaran, merujuk akun dan kategori
   * pengguna) dan dijeda (pemasukan), plus satu transaksi `recurring` seperti buatan worker.
   */
  async function seedSprint3(userId: string, accountId: string): Promise<void> {
    const food = await ds
      .getRepository(Categories)
      .findOneByOrFail({ userId, name: 'Makan' });
    await createDailySnapshot(ds, { userId, date: '2027-01-01' });
    await createDailySnapshot(ds, { userId, date: '2027-01-02' });
    await createRecurringRule(ds, {
      userId,
      accountId,
      categoryId: food.id,
    });
    await createRecurringRule(ds, {
      userId,
      accountId,
      type: RecurringRuleType.INCOME,
      categoryId: null,
      pausedAt: new Date(),
      nextRunOn: null,
    });
    await createTransaction(ds, userId, {
      source: TransactionSource.RECURRING,
      accountId,
      categoryId: food.id,
      occurredOn: '2027-01-01',
    });
  }

  /**
   * Baris S4 nyata (factory `sprint4-factories`): saran R02 tanpa umpan balik dan R05 dengan umpan
   * balik, langganan push dua perangkat (endpoint FCM dan Mozilla), log peringatan batas dan
   * pengingat tagihan untuk aturan berulang aktif pengguna.
   */
  async function seedSprint4(userId: string): Promise<void> {
    await createAdviceLog(ds, { userId });
    await createAdviceLog(ds, {
      userId,
      ruleCode: AdviceRuleCode.R05,
      message:
        'Amplop Makan sudah habis. Pindahkan jatah atau tahan pengeluaran kategori ini.',
      amount: 750_000,
      feedback: AdviceFeedback.HELPFUL,
      feedbackAt: new Date(),
    });
    await createPushSubscription(ds, { userId });
    await createPushSubscription(ds, {
      userId,
      endpoint: `https://updates.push.services.mozilla.com/wpush/v2/${randomUUID()}`,
      userAgent: 'Firefox',
    });
    const [rule] = await ds.query<{ id: string }[]>(
      `SELECT "id" FROM "recurring_rules" WHERE "userId" = $1 AND "pausedAt" IS NULL`,
      [userId],
    );
    await createNotificationLog(ds, { userId });
    await createNotificationLog(ds, {
      userId,
      kind: NotificationKind.BILL_REMINDER,
      refKey: `${rule.id}:2027-01-02`,
    });
  }

  /** Id baris S4 milik `userId` per tabel, untuk memastikan baris pengguna lain tidak tersentuh. */
  async function sprint4RowIds(
    userId: string,
  ): Promise<Record<(typeof SPRINT4_TABLES)[number], string[]>> {
    const ids = {} as Record<(typeof SPRINT4_TABLES)[number], string[]>;
    for (const table of SPRINT4_TABLES) {
      const rows = await ds.query<{ id: string }[]>(
        `SELECT "id" FROM "${table}" WHERE "userId" = $1 ORDER BY "id"`,
        [userId],
      );
      ids[table] = rows.map((row) => row.id);
    }
    return ids;
  }

  /** Sesi tambahan (family refresh token kedua) lewat login. */
  async function loginAgain(actor: Actor): Promise<string> {
    const res = await request(http)
      .post('/api/v1/auth/login')
      .send({ identifier: actor.username, password: actor.password });
    expect(res.status).toBe(200);
    return refreshCookieValue(res);
  }

  function refreshCookieValue(res: request.Response): string {
    const headers = (res.headers['set-cookie'] ?? []) as unknown as string[];
    const header = headers.find((h) => h.startsWith('refresh_token='));
    if (!header) throw new Error('Set-Cookie refresh_token tidak ada');
    return header.split('; ')[0].slice('refresh_token='.length);
  }

  async function rowsOf(userId: string): Promise<Rows> {
    const rows = { ...EMPTY };
    for (const table of OWNED_TABLES) {
      const column = table === 'users' ? 'id' : 'userId';
      const [row] = await ds.query<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM "${table}" WHERE "${column}" = $1`,
        [userId],
      );
      rows[table] = row.n;
    }
    return rows;
  }

  const deleteMe = (
    token: string | null,
    body: object = {},
    clientIp?: string,
  ) => {
    const req = request(http).delete('/api/v1/me');
    if (token) req.set('Authorization', bearer(token));
    if (clientIp) req.set('X-Forwarded-For', clientIp);
    return req.send(body);
  };

  const expectClientError = (
    res: request.Response,
    status: number,
    code: string,
  ) => {
    expect(res.status).toBe(status);
    expect(res.body).toMatchObject({ type: 'clientError' });
    expect((res.body as ErrorBody).errors).toEqual([
      { code, detail: ANY_STRING, attr: null },
    ]);
  };

  describe('peta tabel milik pengguna (§3.1, §7.6)', () => {
    it('semua tabel public terdaftar di OWNED_TABLES dan FK userId-nya ON DELETE CASCADE', async () => {
      const tables = await ds.query<{ table_name: string }[]>(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
           AND table_name NOT IN ('migrations', 'typeorm_metadata')`,
      );
      expect(tables.map((t) => t.table_name).sort()).toEqual(
        [...OWNED_TABLES].sort(),
      );

      // FK dari kolom `userId` ke `users`: satu per tabel selain `users`, semuanya CASCADE ('c').
      const fks = await ds.query<{ tbl: string; action: string }[]>(
        `SELECT c.conrelid::regclass::text AS tbl, c.confdeltype AS action
         FROM pg_constraint c
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
         WHERE c.contype = 'f' AND c.confrelid = 'public.users'::regclass
           AND a.attname = 'userId'`,
      );
      expect(fks.sort((a, b) => (a.tbl < b.tbl ? -1 : 1))).toEqual(
        OWNED_TABLES.filter((table) => table !== 'users')
          .sort()
          .map((tbl) => ({ tbl, action: 'c' })),
      );
    });
  });

  describe('sandi benar', () => {
    it('204, menghapus seluruh baris milik pengguna, dan data pengguna lain utuh', async () => {
      const victim = await signUp('korban');
      const bystander = await signUp('saksi');
      await loginAgain(victim);
      const bystanderBefore = await rowsOf(bystander.id);
      const bystanderSprint4 = await sprint4RowIds(bystander.id);
      const bystanderUser = await ds
        .getRepository(User)
        .findOneByOrFail({ id: bystander.id });
      expect(await rowsOf(victim.id)).toEqual({
        ...SEEDED,
        refresh_tokens: 2,
      });

      const res = await deleteMe(victim.accessToken, {
        password: victim.password,
      });

      expect(res.status).toBe(204);
      expect(res.text).toBe('');
      // Per tabel (ekspektasi `toEqual` menyebut nama tabel yang tertinggal bila gagal).
      expect(await rowsOf(victim.id)).toEqual(EMPTY);
      expect(await rowsOf(bystander.id)).toEqual(bystanderBefore);
      expect(bystanderBefore).toEqual(SEEDED);
      expect(await sprint4RowIds(bystander.id)).toEqual(bystanderSprint4);
      await expect(
        ds.getRepository(User).findOneByOrFail({ id: bystander.id }),
      ).resolves.toEqual(bystanderUser);
    });

    it('dua DELETE /me serentak dengan sandi benar → keduanya 204, semua baris tetap 0', async () => {
      const victim = await signUp('korban');
      const bystander = await signUp('saksi');
      const bystanderBefore = await rowsOf(bystander.id);

      const [first, second] = await Promise.all([
        deleteMe(victim.accessToken, { password: victim.password }),
        deleteMe(victim.accessToken, { password: victim.password }),
      ]);

      expect([first.status, second.status]).toEqual([204, 204]);
      expect(await rowsOf(victim.id)).toEqual(EMPTY);
      expect(await rowsOf(bystander.id)).toEqual(bystanderBefore);
    });

    it('akun bertransaksi tidak bisa dihapus langsung (FK NO ACTION, D-30), tetapi DELETE /me menghapus semuanya (B5)', async () => {
      const victim = await signUp('korban');
      const [accountRow] = await ds.query<{ id: string }[]>(
        `SELECT "id" FROM "accounts" WHERE "userId" = $1 ORDER BY "createdAt" LIMIT 1`,
        [victim.id],
      );
      await expect(
        ds.query('DELETE FROM "accounts" WHERE "id" = $1', [accountRow.id]),
      ).rejects.toMatchObject({ driverError: { code: '23503' } });
      await expect(
        ds.query('DELETE FROM "categories" WHERE "userId" = $1', [victim.id]),
      ).rejects.toMatchObject({ driverError: { code: '23503' } });
      expect(await rowsOf(victim.id)).toEqual(SEEDED);

      const res = await deleteMe(victim.accessToken, {
        password: victim.password,
      });

      expect(res.status).toBe(204);
      expect(await rowsOf(victim.id)).toEqual(EMPTY);
    });

    it('baris users benar-benar hilang (hard delete, bukan deletedAt)', async () => {
      const victim = await signUp('korban');

      await deleteMe(victim.accessToken, { password: victim.password });

      const rows = await ds
        .getRepository(User)
        .find({ where: { id: victim.id }, withDeleted: true });
      expect(rows).toEqual([]);
    });

    it('cookie refresh dihapus (atribut sama, Max-Age=0)', async () => {
      const victim = await signUp('korban');

      const res = await deleteMe(victim.accessToken, {
        password: victim.password,
      });

      const headers = (res.headers['set-cookie'] ?? []) as unknown as string[];
      const header = headers.find((h) => h.startsWith('refresh_token='));
      expect(header).toBeDefined();
      const [pair, ...attributes] = (header ?? '').split('; ');
      expect(pair).toBe('refresh_token=');
      expect(attributes).toEqual(
        expect.arrayContaining([
          'Path=/api/v1/auth',
          'HttpOnly',
          'Secure',
          'SameSite=Strict',
          'Max-Age=0',
        ]),
      );
    });

    it('sesi lama tidak lagi berguna: access token → 401 tokenInvalid, refresh → 401, login → 401', async () => {
      const victim = await signUp('korban');
      const cookie = await loginAgain(victim);

      await deleteMe(victim.accessToken, { password: victim.password });

      expectClientError(
        await request(http)
          .get('/api/v1/me')
          .set('Authorization', bearer(victim.accessToken)),
        401,
        'tokenInvalid',
      );
      // Mengulang DELETE dengan token yang sama: akun sudah tidak ada.
      expectClientError(
        await deleteMe(victim.accessToken, { password: victim.password }),
        401,
        'tokenInvalid',
      );
      expectClientError(
        await request(http)
          .post('/api/v1/auth/refresh')
          .set('Origin', ALLOWED_ORIGIN)
          .set('Cookie', `refresh_token=${cookie}`),
        401,
        'refreshTokenInvalid',
      );
      expectClientError(
        await request(http)
          .post('/api/v1/auth/login')
          .send({ identifier: victim.email, password: victim.password }),
        401,
        'invalidCredentials',
      );
    });

    it.each([
      [
        '/api/v1/accounts',
        { name: 'X', type: 'cash', icon: 'wallet', openingBalance: 1 },
      ],
      ['/api/v1/categories', { name: 'X', kind: 'fixed' }],
    ])(
      'token akun terhapus untuk POST %s → 401 tokenInvalid (FK userId), bukan 500',
      async (path, body) => {
        const victim = await signUp('korban');
        await deleteMe(victim.accessToken, { password: victim.password });

        const res = await request(http)
          .post(path)
          .set('Authorization', bearer(victim.accessToken))
          .send(body);

        expectClientError(res, 401, 'tokenInvalid');
      },
    );

    it('email dan username langsung bebas dipakai lagi (tidak ada sisa soft delete)', async () => {
      const victim = await signUp('korban');

      await deleteMe(victim.accessToken, { password: victim.password });

      const res = await request(http).post('/api/v1/auth/register').send({
        email: victim.email,
        username: victim.username,
        password: 'sandi-baru-sekali',
        name: 'Baru',
      });
      expect(res.status).toBe(201);
      expect((res.body as SessionBody).data.user.id).not.toBe(victim.id);
    });

    it('menghapus pengguna dari token, bukan dari sandi pengguna lain', async () => {
      const victim = await signUp('korban');
      const other = await signUp('lain');

      const res = await deleteMe(victim.accessToken, {
        password: other.password,
      });

      expectClientError(res, 401, 'reauthFailed');
      expect((await rowsOf(victim.id)).users).toBe(1);
      expect((await rowsOf(other.id)).users).toBe(1);
    });
  });

  describe('sandi salah', () => {
    it('401 reauthFailed, tidak ada yang terhapus, cookie tidak disentuh', async () => {
      const victim = await signUp('korban');
      const before = await rowsOf(victim.id);

      const res = await deleteMe(victim.accessToken, {
        password: 'salah-total',
      });

      expectClientError(res, 401, 'reauthFailed');
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(await rowsOf(victim.id)).toEqual(before);
      // Sesi tetap hidup.
      const me = await request(http)
        .get('/api/v1/me')
        .set('Authorization', bearer(victim.accessToken));
      expect(me.status).toBe(200);
    });

    it('sandi dibandingkan apa adanya (tanpa trim, peka kapitalisasi)', async () => {
      const victim = await signUp('korban');

      for (const password of [
        ` ${victim.password}`,
        `${victim.password} `,
        victim.password.toUpperCase(),
      ]) {
        expectClientError(
          await deleteMe(victim.accessToken, { password }),
          401,
          'reauthFailed',
        );
      }
      expect((await rowsOf(victim.id)).users).toBe(1);
    });
  });

  describe('autentikasi', () => {
    it('tanpa token → 401 notAuthenticated, tidak ada yang terhapus', async () => {
      const victim = await signUp('korban');
      const before = await rowsOf(victim.id);

      const res = await deleteMe(null, { password: victim.password });

      expectClientError(res, 401, 'notAuthenticated');
      expect(await rowsOf(victim.id)).toEqual(before);
    });

    it('token valid untuk pengguna yang tidak ada → 401 tokenInvalid', async () => {
      const ghost = { id: randomUUID(), email: 'ghost@example.test' };

      const res = await deleteMe(signAccessToken(ghost), { password: 'x' });

      expectClientError(res, 401, 'tokenInvalid');
    });
  });

  describe('validasi body → 400, tidak ada yang terhapus', () => {
    it.each<[string, object, { code: string; attr: string }]>([
      [
        'password kosong',
        { password: '' },
        { code: 'isNotEmpty', attr: 'password' },
      ],
      [
        'password bukan string',
        { password: 12345678 },
        { code: 'isString', attr: 'password' },
      ],
      [
        'password lebih dari 128 karakter',
        { password: 'a'.repeat(129) },
        { code: 'maxLength', attr: 'password' },
      ],
      [
        'properti di luar DTO',
        { password: 'x', userId: randomUUID() },
        { code: 'whitelistValidation', attr: 'userId' },
      ],
    ])('%s', async (_label, body, expected) => {
      const victim = await signUp('korban');
      const before = await rowsOf(victim.id);

      const res = await deleteMe(victim.accessToken, body);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        type: 'validationError',
        errors: [{ ...expected, detail: ANY_STRING }],
        timestamp: ANY_STRING,
      });
      expect(await rowsOf(victim.id)).toEqual(before);
    });

    it.each([
      ['tanpa body', undefined],
      ['body kosong', {}],
    ])('%s → 400 pada field password', async (_label, body) => {
      const victim = await signUp('korban');

      const req = request(http)
        .delete('/api/v1/me')
        .set('Authorization', bearer(victim.accessToken));
      const res = await (body ? req.send(body) : req);

      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        type: 'validationError',
        errors: [{ attr: 'password' }],
      });
      expect((await rowsOf(victim.id)).users).toBe(1);
    });
  });

  describe('throttle', () => {
    it('lebih dari THROTTLE_AUTH_LIMIT percobaan → 429 walau sandi benar, akun utuh', async () => {
      const victim = await signUp('korban');

      for (let i = 0; i < throttleLimit; i++) {
        expectClientError(
          await deleteMe(victim.accessToken, { password: 'tebakan' }),
          401,
          'reauthFailed',
        );
      }
      const blocked = await deleteMe(victim.accessToken, {
        password: victim.password,
      });

      expectClientError(blocked, 429, 'tooManyRequests');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect(await rowsOf(victim.id)).toMatchObject({ users: 1 });
    });

    it('batas per akun: IP berbeda-beda tetap kena 429 setelah limit, walau sandi benar', async () => {
      const victim = await signUp('korban');

      for (let i = 0; i < throttleLimit; i++) {
        expectClientError(
          await deleteMe(
            victim.accessToken,
            { password: 'tebakan' },
            `203.0.113.${i + 1}`,
          ),
          401,
          'reauthFailed',
        );
      }
      const blocked = await deleteMe(
        victim.accessToken,
        { password: victim.password },
        '198.51.100.77',
      );

      expectClientError(blocked, 429, 'tooManyRequests');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect((await rowsOf(victim.id)).users).toBe(1);
    });

    it('batas per akun tidak memengaruhi akun lain (walau dari IP yang sama)', async () => {
      const victim = await signUp('korban');
      const other = await signUp('lain');
      for (let i = 0; i < throttleLimit; i++) {
        await deleteMe(
          victim.accessToken,
          { password: 'tebakan' },
          `203.0.113.${i + 1}`,
        );
      }
      expectClientError(
        await deleteMe(
          victim.accessToken,
          { password: victim.password },
          '203.0.113.1',
        ),
        429,
        'tooManyRequests',
      );

      const res = await deleteMe(
        other.accessToken,
        { password: other.password },
        '198.51.100.9',
      );

      expect(res.status).toBe(204);
      expect((await rowsOf(victim.id)).users).toBe(1);
      expect((await rowsOf(other.id)).users).toBe(0);
    });

    it('batas per IP tetap berlaku lintas akun (token berbeda, IP sama)', async () => {
      const first = await signUp('satu');
      const second = await signUp('dua');
      for (let i = 0; i < throttleLimit; i++) {
        const actor = i % 2 === 0 ? first : second;
        await deleteMe(
          actor.accessToken,
          { password: 'tebakan' },
          '203.0.113.50',
        );
      }

      const res = await deleteMe(
        second.accessToken,
        { password: second.password },
        '203.0.113.50',
      );

      expectClientError(res, 429, 'tooManyRequests');
      expect((await rowsOf(second.id)).users).toBe(1);
    });

    it('hitungan DELETE /me terpisah dari login dan register', async () => {
      const victim = await signUp('korban');
      for (let i = 0; i < throttleLimit; i++) {
        await request(http)
          .post('/api/v1/auth/login')
          .send({ identifier: 'tidak_ada', password: 'x' });
      }

      const res = await deleteMe(victim.accessToken, {
        password: victim.password,
      });

      expect(res.status).toBe(204);
    });
  });
});
