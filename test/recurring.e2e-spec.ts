import { NestExpressApplication } from '@nestjs/platform-express';
import { Account } from 'src/modules/accounts/entities/account.entity';
import { Categories } from 'src/modules/categories/entities/categories.entity';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { RecurringRule } from 'src/modules/recurring/entities/recurring-rule.entity';
import { RecurringFrequency } from 'src/modules/recurring/enums/recurring-frequency.enum';
import { RecurringRuleType } from 'src/modules/recurring/enums/recurring-rule-type.enum';
import { RecurringModule } from 'src/modules/recurring/recurring.module';
import { RecurringService } from 'src/modules/recurring/recurring.service';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
import { User } from 'src/modules/users/entities/user.entity';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import { createAccount, createCategory, createUser } from './utils/factories';
import { createRecurringRule } from './utils/sprint3-factories';

interface RuleBody {
  id: string;
  name: string;
  type: string;
  accountId: string;
  categoryId: string | null;
  amount: number;
  note: string | null;
  frequency: string;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  startOn: string;
  nextRunOn: string | null;
  lastRunOn: string | null;
  pausedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

interface UpcomingBody {
  ruleId: string;
  name: string;
  type: string;
  amount: number;
  accountId: string;
  categoryId: string | null;
  dueOn: string;
  daysUntil: number;
  isFixedBill: boolean;
  remind: boolean;
}

const ANY_STRING: unknown = expect.any(String);

interface Ctx {
  user: User;
  auth: string;
  account: Account;
  fixed: Categories;
  flexible: Categories;
}

interface ErrorBody {
  type: string;
  errors: { code: string; detail: string; attr: string | null }[];
}

/**
 * Jam dibekukan: 2027-03-15 12:00 WIB (Senin). Hanya `Date` yang dipalsukan, supaya timer driver
 * DB tetap nyata. Zona pengguna default Asia/Jakarta.
 */
const NOW = new Date('2027-03-15T05:00:00Z');
const TODAY = '2027-03-15';
const YESTERDAY = '2027-03-14';

jest.setTimeout(30_000);

describe('Transaksi berulang F08 — /recurring (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;

  const authOf = (user: User) =>
    `Bearer ${signAccessToken({ id: user.id, email: user.email })}`;

  const list = (auth: string, query = '') =>
    request(http).get(`/api/v1/recurring${query}`).set('Authorization', auth);

  const post = (auth: string, body: object) =>
    request(http)
      .post('/api/v1/recurring')
      .set('Authorization', auth)
      .send(body);

  const patch = (auth: string, id: string, body: object) =>
    request(http)
      .patch(`/api/v1/recurring/${id}`)
      .set('Authorization', auth)
      .send(body);

  const del = (auth: string, id: string) =>
    request(http).delete(`/api/v1/recurring/${id}`).set('Authorization', auth);

  const upcoming = (auth: string, query = '') =>
    request(http)
      .get(`/api/v1/recurring/upcoming${query}`)
      .set('Authorization', auth);

  const ruleOf = (res: request.Response, status = 200): RuleBody => {
    expect(res.status).toBe(status);
    return (res.body as { data: RuleBody }).data;
  };

  const rulesOf = (res: request.Response): RuleBody[] => {
    expect(res.status).toBe(200);
    return (res.body as { data: RuleBody[] }).data;
  };

  const upcomingOf = (res: request.Response): UpcomingBody[] => {
    expect(res.status).toBe(200);
    return (res.body as { data: UpcomingBody[] }).data;
  };

  /** Error 400 sebagai daftar `[code, attr]`. */
  const badRequest = (res: request.Response) => {
    expect(res.status).toBe(400);
    const body = res.body as ErrorBody;
    expect(body.type).toBe('validationError');
    return body.errors.map(({ code, attr }) => [code, attr]);
  };

  const rowOf = (id: string) =>
    ds.getRepository(RecurringRule).findOneByOrFail({ id });

  /** Pengguna baru dengan akun, kategori tetap, dan kategori fleksibel. */
  const newUser = async (): Promise<Ctx> => {
    const user = await createUser(ds);
    const account = await createAccount(ds, user.id);
    const fixed = await createCategory(ds, user.id, {
      kind: CategoryKind.FIXED,
    });
    const flexible = await createCategory(ds, user.id, {
      kind: CategoryKind.FLEXIBLE,
    });
    return { user, auth: authOf(user), account, fixed, flexible };
  };

  /** Tagihan listrik bulanan tanggal 20 mulai hari ini. */
  const bill = (ctx: Ctx, over: object = {}) => ({
    name: 'Listrik',
    type: 'expense',
    accountId: ctx.account.id,
    categoryId: ctx.fixed.id,
    amount: 350_000,
    note: null,
    frequency: 'monthly',
    dayOfWeek: null,
    dayOfMonth: 20,
    startOn: TODAY,
    ...over,
  });

  const seed = (ctx: Ctx, over: Partial<RecurringRule> = {}) =>
    createRecurringRule(ds, {
      userId: ctx.user.id,
      accountId: ctx.account.id,
      categoryId: ctx.flexible.id,
      startOn: '2027-03-01',
      nextRunOn: TODAY,
      ...over,
    });

  beforeAll(async () => {
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    app = await createTestApp({ imports: [RecurringModule] });
    http = app.getHttpServer();
    ds = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
    jest.useRealTimers();
  });

  it('tanpa token → 401 di semua rute', async () => {
    await request(http).get('/api/v1/recurring').expect(401);
    await request(http).get('/api/v1/recurring/upcoming').expect(401);
    await request(http).post('/api/v1/recurring').send({}).expect(401);
  });

  describe('POST /recurring', () => {
    it('membuat aturan; nextRunOn = kemunculan pertama ≥ startOn; name di-trim, note kosong → null', async () => {
      const ctx = await newUser();
      const monthly = ruleOf(
        await post(ctx.auth, bill(ctx, { name: '  Listrik  ', note: '   ' })),
        201,
      );
      expect(monthly).toEqual({
        id: ANY_STRING,
        name: 'Listrik',
        type: 'expense',
        accountId: ctx.account.id,
        categoryId: ctx.fixed.id,
        amount: 350_000,
        note: null,
        frequency: 'monthly',
        dayOfWeek: null,
        dayOfMonth: 20,
        startOn: TODAY,
        nextRunOn: '2027-03-20',
        lastRunOn: null,
        pausedAt: null,
        lastError: null,
        createdAt: ANY_STRING,
        updatedAt: ANY_STRING,
      });

      // Tanggal 31 dari 15 Maret → 31 Maret; dari 1 April (startOn) → 30 April.
      expect(
        ruleOf(await post(ctx.auth, bill(ctx, { dayOfMonth: 31 })), 201)
          .nextRunOn,
      ).toBe('2027-03-31');
      expect(
        ruleOf(
          await post(
            ctx.auth,
            bill(ctx, { dayOfMonth: 31, startOn: '2027-04-01' }),
          ),
          201,
        ).nextRunOn,
      ).toBe('2027-04-30');

      // Mingguan Rabu dari Senin → 17 Maret; harian mulai hari ini → hari ini.
      expect(
        ruleOf(
          await post(
            ctx.auth,
            bill(ctx, {
              frequency: 'weekly',
              dayOfWeek: 3,
              dayOfMonth: null,
            }),
          ),
          201,
        ).nextRunOn,
      ).toBe('2027-03-17');
      expect(
        ruleOf(
          await post(
            ctx.auth,
            bill(ctx, { frequency: 'daily', dayOfMonth: null }),
          ),
          201,
        ).nextRunOn,
      ).toBe(TODAY);
    });

    it('income tanpa kategori; field nullable boleh tidak dikirim (= null)', async () => {
      const ctx = await newUser();
      const salary = ruleOf(
        await post(ctx.auth, {
          name: 'Gaji',
          type: 'income',
          accountId: ctx.account.id,
          amount: 8_000_000,
          frequency: 'monthly',
          dayOfMonth: 25,
          startOn: TODAY,
        }),
        201,
      );
      expect(salary).toMatchObject({
        type: 'income',
        categoryId: null,
        note: null,
        dayOfWeek: null,
        dayOfMonth: 25,
        nextRunOn: '2027-03-25',
      });
    });

    it('akun dan kategori yang diarsip diterima (A-16)', async () => {
      const ctx = await newUser();
      const archivedAt = new Date('2027-03-01T00:00:00Z');
      await ds.getRepository(Account).update(ctx.account.id, { archivedAt });
      await ds.getRepository(Categories).update(ctx.fixed.id, { archivedAt });
      expect((await post(ctx.auth, bill(ctx))).status).toBe(201);
    });

    it('validasi field §3.6: 400 validationError per field, tidak ada baris tertulis', async () => {
      const ctx = await newUser();
      const cases: [object, string, string][] = [
        [{ name: '   ' }, 'isNotEmpty', 'name'],
        [{ name: 'x'.repeat(51) }, 'maxLength', 'name'],
        [{ type: 'transfer' }, 'isIn', 'type'],
        [{ accountId: 'bukan-uuid' }, 'isUuid', 'accountId'],
        [{ amount: 0 }, 'min', 'amount'],
        [{ amount: 1.5 }, 'isInt', 'amount'],
        [{ amount: Number.MAX_SAFE_INTEGER + 2 }, 'max', 'amount'],
        [{ note: 'x'.repeat(201) }, 'maxLength', 'note'],
        [{ frequency: 'yearly' }, 'isIn', 'frequency'],
        [{ dayOfMonth: 32 }, 'max', 'dayOfMonth'],
        [{ dayOfMonth: 0 }, 'min', 'dayOfMonth'],
        [
          { frequency: 'weekly', dayOfWeek: 8, dayOfMonth: null },
          'max',
          'dayOfWeek',
        ],
        [{ startOn: '2027-02-30' }, 'isDateString', 'startOn'],
        [{ startOn: null }, 'isNotEmpty', 'startOn'],
        [{ userId: ctx.user.id }, 'whitelistValidation', 'userId'],
        [{ nextRunOn: TODAY }, 'whitelistValidation', 'nextRunOn'],
      ];
      for (const [over, code, attr] of cases) {
        expect(badRequest(await post(ctx.auth, bill(ctx, over)))).toEqual([
          [code, attr],
        ]);
      }
      expect(
        await ds.getRepository(RecurringRule).countBy({ userId: ctx.user.id }),
      ).toBe(0);
    });

    it('startOnInPast, scheduleFieldInvalid (attr = field), categoryRequired, categoryNotAllowed', async () => {
      const ctx = await newUser();
      expect(
        badRequest(await post(ctx.auth, bill(ctx, { startOn: YESTERDAY }))),
      ).toEqual([['startOnInPast', 'startOn']]);

      expect(
        badRequest(
          await post(
            ctx.auth,
            bill(ctx, { frequency: 'weekly', dayOfMonth: null }),
          ),
        ),
      ).toEqual([['scheduleFieldInvalid', 'dayOfWeek']]);
      expect(
        badRequest(
          await post(
            ctx.auth,
            bill(ctx, { frequency: 'daily', dayOfMonth: 5 }),
          ),
        ),
      ).toEqual([['scheduleFieldInvalid', 'dayOfMonth']]);
      expect(
        badRequest(
          await post(ctx.auth, bill(ctx, { dayOfWeek: 2, dayOfMonth: null })),
        ),
      ).toEqual([
        ['scheduleFieldInvalid', 'dayOfWeek'],
        ['scheduleFieldInvalid', 'dayOfMonth'],
      ]);

      expect(
        badRequest(await post(ctx.auth, bill(ctx, { categoryId: null }))),
      ).toEqual([['categoryRequired', 'categoryId']]);
      expect(
        badRequest(
          await post(
            ctx.auth,
            bill(ctx, { type: 'income', categoryId: ctx.flexible.id }),
          ),
        ),
      ).toEqual([['categoryNotAllowed', 'categoryId']]);
      expect(
        await ds.getRepository(RecurringRule).countBy({ userId: ctx.user.id }),
      ).toBe(0);
    });

    it('akun/kategori pengguna lain → 400 accountNotFound/categoryNotFound (anti-IDOR)', async () => {
      const ctx = await newUser();
      const other = await newUser();
      expect(
        badRequest(
          await post(
            ctx.auth,
            bill(ctx, {
              accountId: other.account.id,
              categoryId: other.fixed.id,
            }),
          ),
        ),
      ).toEqual([
        ['accountNotFound', 'accountId'],
        ['categoryNotFound', 'categoryId'],
      ]);
      expect(
        await ds.getRepository(RecurringRule).countBy({ userId: ctx.user.id }),
      ).toBe(0);
    });

    it('maks 50 aturan (aktif maupun dijeda): 409 recurringLimitReached, termasuk saat balapan', async () => {
      const ctx = await newUser();
      for (let i = 0; i < 49; i++) {
        await seed(ctx, i % 2 === 0 ? {} : { pausedAt: NOW, nextRunOn: null });
      }

      // Tiga POST serentak untuk satu slot tersisa: tepat satu lolos.
      const responses = await Promise.all(
        [1, 2, 3].map((n) => post(ctx.auth, bill(ctx, { name: `Balap ${n}` }))),
      );
      expect(responses.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      for (const res of responses.filter((r) => r.status === 409)) {
        expect(res.body).toMatchObject({
          type: 'conflictError',
          errors: [{ code: 'recurringLimitReached' }],
        });
      }
      expect(
        await ds.getRepository(RecurringRule).countBy({ userId: ctx.user.id }),
      ).toBe(50);

      expect((await post(ctx.auth, bill(ctx))).status).toBe(409);
      // Pengguna lain tidak terpengaruh batas pengguna ini.
      const other = await newUser();
      expect((await post(other.auth, bill(other))).status).toBe(201);
    });
  });

  describe('GET /recurring', () => {
    it('status active|paused|all (default all), paginasi, orderBy whitelist, hanya milik sendiri', async () => {
      const ctx = await newUser();
      const other = await newUser();
      const a = await seed(ctx, { name: 'A', nextRunOn: '2027-03-20' });
      const b = await seed(ctx, { name: 'B', nextRunOn: '2027-03-16' });
      const paused = await seed(ctx, {
        name: 'C',
        pausedAt: NOW,
        nextRunOn: null,
      });
      await seed(other, { name: 'Z' });

      const all = await list(ctx.auth, '?orderBy=name:ASC');
      expect(rulesOf(all).map(({ id }) => id)).toEqual([a.id, b.id, paused.id]);
      expect((all.body as { meta: object }).meta).toEqual({
        page: 1,
        totalPage: 1,
        totalData: 3,
      });

      expect(
        rulesOf(
          await list(ctx.auth, '?status=active&orderBy=nextRunOn:ASC'),
        ).map(({ id }) => id),
      ).toEqual([b.id, a.id]);
      expect(
        rulesOf(await list(ctx.auth, '?status=paused')).map(({ id }) => id),
      ).toEqual([paused.id]);

      const page2 = await list(ctx.auth, '?limit=2&page=2&orderBy=name:ASC');
      expect(rulesOf(page2).map(({ id }) => id)).toEqual([paused.id]);
      expect((page2.body as { meta: object }).meta).toEqual({
        page: 2,
        totalPage: 2,
        totalData: 3,
      });

      expect(badRequest(await list(ctx.auth, '?orderBy=amount:ASC'))).toEqual([
        ['isIn', 'orderBy'],
      ]);
      expect(badRequest(await list(ctx.auth, '?status=deleted'))).toEqual([
        ['isIn', 'status'],
      ]);
      expect(badRequest(await list(ctx.auth, '?search=x'))).toEqual([
        ['whitelistValidation', 'search'],
      ]);
    });
  });

  describe('PATCH /recurring/:id', () => {
    it('aturan pengguna lain → 404 dan tidak berubah; id bukan UUID → 400', async () => {
      const ctx = await newUser();
      const other = await newUser();
      const rule = await seed(other, { amount: 50_000 });

      const res = await patch(ctx.auth, rule.id, { amount: 1 });
      expect(res.status).toBe(404);
      expect((res.body as ErrorBody).errors[0].code).toBe('notFound');
      expect((await del(ctx.auth, rule.id)).status).toBe(404);
      expect((await rowOf(rule.id)).amount).toBe(50_000);
      expect(badRequest(await patch(ctx.auth, 'abc', { amount: 1 }))).toEqual([
        ['isUuid', 'id'],
      ]);
    });

    it('nominal/nama/catatan/akun/kategori hanya ke depan: nextRunOn dan lastRunOn tidak berubah', async () => {
      const ctx = await newUser();
      const account2 = await createAccount(ds, ctx.user.id);
      // Worker tertinggal: kemunculan 10 Maret belum dibuat; tidak boleh hilang karena patch nominal.
      const rule = await seed(ctx, {
        nextRunOn: '2027-03-10',
        lastRunOn: '2027-03-09',
      });

      const updated = ruleOf(
        await patch(ctx.auth, rule.id, {
          name: ' Makan siang ',
          amount: 75_000,
          note: 'kantor',
          accountId: account2.id,
          categoryId: ctx.fixed.id,
        }),
      );
      expect(updated).toMatchObject({
        name: 'Makan siang',
        amount: 75_000,
        note: 'kantor',
        accountId: account2.id,
        categoryId: ctx.fixed.id,
        nextRunOn: '2027-03-10',
        lastRunOn: '2027-03-09',
      });
      expect(
        ruleOf(await patch(ctx.auth, rule.id, { note: '' })).note,
      ).toBeNull();
    });

    it('perubahan jadwal menghitung ulang nextRunOn dari max(hari ini, startOn), melewati lastRunOn', async () => {
      const ctx = await newUser();
      const monthly = await seed(ctx, {
        frequency: RecurringFrequency.MONTHLY,
        dayOfMonth: 20,
        nextRunOn: '2027-03-20',
      });
      // Tanggal 10 sudah lewat bulan ini → 10 April.
      expect(
        ruleOf(await patch(ctx.auth, monthly.id, { dayOfMonth: 10 })).nextRunOn,
      ).toBe('2027-04-10');
      // Ganti ke mingguan wajib mengosongkan dayOfMonth; Jumat terdekat = 19 Maret.
      expect(
        ruleOf(
          await patch(ctx.auth, monthly.id, {
            frequency: 'weekly',
            dayOfWeek: 5,
            dayOfMonth: null,
          }),
        ).nextRunOn,
      ).toBe('2027-03-19');
      // startOn ke depan → kemunculan pertama ≥ startOn.
      expect(
        ruleOf(await patch(ctx.auth, monthly.id, { startOn: '2027-04-01' }))
          .nextRunOn,
      ).toBe('2027-04-02');

      // Kemunculan hari ini sudah diproses (lastRunOn = hari ini): tidak dijadwalkan ulang.
      const daily = await seed(ctx, {
        lastRunOn: TODAY,
        nextRunOn: '2027-03-16',
      });
      expect(
        ruleOf(
          await patch(ctx.auth, daily.id, {
            frequency: 'weekly',
            dayOfWeek: 1,
          }),
        ).nextRunOn,
      ).toBe('2027-03-22');
    });

    it('error PATCH: recurringTypeImmutable, startOnInPast, scheduleFieldInvalid pada nilai akhir, kategori', async () => {
      const ctx = await newUser();
      const other = await newUser();
      const rule = await seed(ctx, { startOn: '2027-03-01' });

      expect(
        badRequest(await patch(ctx.auth, rule.id, { type: 'income' })),
      ).toEqual([['recurringTypeImmutable', 'type']]);
      // `type` sama dengan aturan (form penuh) diterima.
      expect((await patch(ctx.auth, rule.id, { type: 'expense' })).status).toBe(
        200,
      );
      expect(
        badRequest(await patch(ctx.auth, rule.id, { type: 'transfer' })),
      ).toEqual([['isIn', 'type']]);

      // startOn lama (sudah lampau) dikirim ulang tanpa diubah → diterima; diubah ke lampau → ditolak.
      expect(
        (await patch(ctx.auth, rule.id, { startOn: '2027-03-01' })).status,
      ).toBe(200);
      expect(
        badRequest(await patch(ctx.auth, rule.id, { startOn: YESTERDAY })),
      ).toEqual([['startOnInPast', 'startOn']]);

      expect(
        badRequest(await patch(ctx.auth, rule.id, { frequency: 'monthly' })),
      ).toEqual([['scheduleFieldInvalid', 'dayOfMonth']]);
      expect(
        badRequest(await patch(ctx.auth, rule.id, { dayOfWeek: 1 })),
      ).toEqual([['scheduleFieldInvalid', 'dayOfWeek']]);

      expect(
        badRequest(await patch(ctx.auth, rule.id, { categoryId: null })),
      ).toEqual([['categoryRequired', 'categoryId']]);
      expect(
        badRequest(
          await patch(ctx.auth, rule.id, {
            categoryId: other.fixed.id,
            accountId: other.account.id,
          }),
        ),
      ).toEqual([
        ['accountNotFound', 'accountId'],
        ['categoryNotFound', 'categoryId'],
      ]);
      expect(
        badRequest(await patch(ctx.auth, rule.id, { amount: null })),
      ).toEqual([['isNotEmpty', 'amount']]);

      const income = await seed(ctx, {
        type: RecurringRuleType.INCOME,
        categoryId: null,
      });
      expect(
        badRequest(
          await patch(ctx.auth, income.id, { categoryId: ctx.flexible.id }),
        ),
      ).toEqual([['categoryNotAllowed', 'categoryId']]);

      // Tidak ada yang tertulis oleh PATCH yang gagal.
      expect(await rowOf(rule.id)).toMatchObject({
        type: RecurringRuleType.EXPENSE,
        startOn: '2027-03-01',
        frequency: RecurringFrequency.DAILY,
        categoryId: ctx.flexible.id,
      });
    });

    it('jeda → nextRunOn null; lanjut → mulai hari ini tanpa backfill; perubahan jadwal saat dijeda tetap null', async () => {
      const ctx = await newUser();
      const rule = await seed(ctx, {
        nextRunOn: '2027-03-01',
        lastRunOn: '2027-02-28',
      });

      const paused = ruleOf(await patch(ctx.auth, rule.id, { paused: true }));
      expect(paused.pausedAt).toBe(NOW.toISOString());
      expect(paused.nextRunOn).toBeNull();
      // Idempoten: pausedAt tidak bergeser.
      jest.setSystemTime(new Date(NOW.getTime() + 60_000));
      expect(
        ruleOf(await patch(ctx.auth, rule.id, { paused: true })).pausedAt,
      ).toBe(NOW.toISOString());
      jest.setSystemTime(NOW);

      expect(
        ruleOf(
          await patch(ctx.auth, rule.id, {
            frequency: 'weekly',
            dayOfWeek: 3,
          }),
        ).nextRunOn,
      ).toBeNull();

      const resumed = ruleOf(await patch(ctx.auth, rule.id, { paused: false }));
      expect(resumed).toMatchObject({
        pausedAt: null,
        nextRunOn: '2027-03-17',
        lastRunOn: '2027-02-28',
      });
      // Kemunculan 1–15 Maret yang terlewat saat dijeda tidak dibuat.
      expect(
        await ds.getRepository(Transaction).countBy({ userId: ctx.user.id }),
      ).toBe(0);
      // Lanjut pada aturan aktif: tanpa efek.
      expect(
        ruleOf(await patch(ctx.auth, rule.id, { paused: false })).nextRunOn,
      ).toBe('2027-03-17');

      // Lanjut sebelum startOn → kemunculan pertama ≥ startOn.
      const future = await seed(ctx, {
        startOn: '2027-04-05',
        nextRunOn: null,
        pausedAt: NOW,
      });
      expect(
        ruleOf(await patch(ctx.auth, future.id, { paused: false })).nextRunOn,
      ).toBe('2027-04-05');
    });
  });

  describe('DELETE /recurring/:id', () => {
    it('204 hard delete; transaksi yang sudah dibuat worker tetap ada', async () => {
      const ctx = await newUser();
      const rule = await seed(ctx, { nextRunOn: TODAY });
      const result = await app.get(RecurringService).generateDue(NOW);
      expect(result.created).toBeGreaterThanOrEqual(1);
      const created = await ds
        .getRepository(Transaction)
        .findBy({ userId: ctx.user.id });
      expect(created).toHaveLength(1);

      await del(ctx.auth, rule.id).expect(204);
      expect(
        await ds
          .getRepository(RecurringRule)
          .findOne({ where: { id: rule.id }, withDeleted: true }),
      ).toBeNull();
      expect(
        await ds.getRepository(Transaction).findBy({ userId: ctx.user.id }),
      ).toEqual(created);
      expect((await del(ctx.auth, rule.id)).status).toBe(404);
    });
  });

  describe('GET /recurring/upcoming', () => {
    it('satu butir per aturan aktif dalam `days` hari (default 7), isFixedBill/remind, urut dueOn lalu name', async () => {
      const ctx = await newUser();
      const other = await newUser();
      const monthly = (day: number, name: string, categoryId: string) =>
        seed(ctx, {
          name,
          categoryId,
          frequency: RecurringFrequency.MONTHLY,
          dayOfMonth: day,
          nextRunOn: `2027-03-${day}`,
        });
      const in2 = await monthly(17, 'Internet', ctx.fixed.id);
      const in3 = await monthly(18, 'Listrik', ctx.fixed.id);
      const in2Flexible = await monthly(17, 'Arisan', ctx.flexible.id);
      const in7 = await monthly(22, 'Air', ctx.fixed.id);
      // Harian tertinggal (nextRunOn lampau) → kemunculan berikutnya hari ini.
      const lagging = await seed(ctx, {
        name: 'Jajan',
        nextRunOn: '2027-03-10',
      });
      const salary = await seed(ctx, {
        name: 'Gaji mingguan',
        type: RecurringRuleType.INCOME,
        categoryId: null,
        frequency: RecurringFrequency.WEEKLY,
        dayOfWeek: 1,
        nextRunOn: TODAY,
      });
      const fixedToday = await seed(ctx, {
        name: 'Parkir',
        categoryId: ctx.fixed.id,
        nextRunOn: TODAY,
      });
      await seed(ctx, { name: 'Dijeda', pausedAt: NOW, nextRunOn: null });
      // startOn ke depan: dueOn = nextRunOn, di luar jendela.
      await seed(ctx, {
        name: 'Nanti',
        startOn: '2027-04-01',
        nextRunOn: '2027-04-01',
      });
      await seed(other, { name: 'Orang lain' });

      const items = upcomingOf(await upcoming(ctx.auth));
      expect(
        items.map(({ ruleId, dueOn, daysUntil, isFixedBill, remind }) => [
          ruleId,
          dueOn,
          daysUntil,
          isFixedBill,
          remind,
        ]),
      ).toEqual([
        [salary.id, TODAY, 0, false, false],
        [lagging.id, TODAY, 0, false, false],
        [fixedToday.id, TODAY, 0, true, true],
        [in2Flexible.id, '2027-03-17', 2, false, false],
        [in2.id, '2027-03-17', 2, true, true],
        [in3.id, '2027-03-18', 3, true, false],
      ]);
      expect(items[4]).toEqual({
        ruleId: in2.id,
        name: 'Internet',
        type: 'expense',
        amount: 50_000,
        accountId: ctx.account.id,
        categoryId: ctx.fixed.id,
        dueOn: '2027-03-17',
        daysUntil: 2,
        isFixedBill: true,
        remind: true,
      });

      // Jendela: days=8 memuat 22 Maret (daysUntil 7); days=1 hanya hari ini.
      expect(
        upcomingOf(await upcoming(ctx.auth, '?days=8')).map(
          ({ ruleId }) => ruleId,
        ),
      ).toContain(in7.id);
      expect(
        upcomingOf(await upcoming(ctx.auth, '?days=1')).map(
          ({ daysUntil }) => daysUntil,
        ),
      ).toEqual([0, 0, 0]);
      expect(
        upcomingOf(await upcoming(ctx.auth, '?days=31')).map(
          ({ name }) => name,
        ),
      ).toContain('Nanti');

      expect(badRequest(await upcoming(ctx.auth, '?days=0'))).toEqual([
        ['min', 'days'],
      ]);
      expect(badRequest(await upcoming(ctx.auth, '?days=32'))).toEqual([
        ['max', 'days'],
      ]);
      expect(badRequest(await upcoming(ctx.auth, '?days=abc'))[0][1]).toBe(
        'days',
      );
    });
  });
});
