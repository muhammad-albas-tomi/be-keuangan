import { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { Budget } from 'src/modules/budgets/entities/budget.entity';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { DailyLimitModule } from 'src/modules/daily-limit/daily-limit.module';
import { DailySnapshot } from 'src/modules/daily-limit/entities/daily-snapshot.entity';
import { SnapshotService } from 'src/modules/daily-limit/snapshot.service';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
import { TransactionSource } from 'src/modules/transactions/enums/transaction-source.enum';
import { TransactionType } from 'src/modules/transactions/enums/transaction-type.enum';
import { User } from 'src/modules/users/entities/user.entity';
import { dailyLimit } from 'src/shared/budget-engine/budget-engine';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, DeepPartial } from 'typeorm';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import {
  createAccount,
  createCategory,
  createTransaction,
  createUser,
} from './utils/factories';
import { createBudget } from './utils/planning-factories';

interface DailyLimitBody {
  date: string;
  source: 'live' | 'snapshot';
  periodStart: string;
  periodEnd: string;
  totalDays: number;
  daysLeft: number;
  flexibleFund: number;
  spentBeforeToday: number;
  spentToday: number;
  limit: number;
  remainingToday: number;
  remainingPeriod: number;
  status: 'green' | 'yellow' | 'red';
  initialPlan: number;
  carryOver: number;
}

interface ErrorBody {
  type: string;
  errors: { code: string; detail: string; attr: string | null }[];
}

/**
 * Jam dibekukan: 2027-03-15 12:00 WIB (Asia/Jakarta, zona default pengguna). Hanya `Date` yang
 * dipalsukan (endpoint tidak menerima `now`), supaya timer driver DB tetap nyata.
 */
const NOW = new Date('2027-03-15T05:00:00Z');
const TODAY = '2027-03-15';
/** Contoh PRD: periode 30 hari yang berakhir 2027-04-03 → N = 20 pada 2027-03-15. */
const PERIOD_N20 = { periodStart: '2027-03-05', periodEnd: '2027-04-03' };

describe('Batas harian F07 (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;
  let snapshots: SnapshotService;

  const authOf = (user: User) =>
    `Bearer ${signAccessToken({ id: user.id, email: user.email })}`;

  const getLimit = (auth: string, query: Record<string, string> = {}) =>
    request(http)
      .get('/api/v1/daily-limit')
      .query(query)
      .set('Authorization', auth);

  const okLimit = (res: request.Response): DailyLimitBody => {
    expect(res.status).toBe(200);
    return (res.body as { data: DailyLimitBody }).data;
  };

  const errorsOf = (res: request.Response) => (res.body as ErrorBody).errors;

  const expectError = (
    res: request.Response,
    status: number,
    code: string,
    attr: string | null = null,
  ) => {
    expect(res.status).toBe(status);
    expect(errorsOf(res)).toEqual([
      { code, detail: expect.any(String) as unknown, attr },
    ]);
  };

  /**
   * Pengguna baru dengan anggaran (default: P 5.000.000, T 1.500.000 → F 3.500.000), dilacak sejak
   * awal anggarannya (`trackingStartOn`, kontrak S4 §7) kecuali `user` menimpanya.
   */
  const setup = async (
    budget: DeepPartial<Budget> = {},
    user: DeepPartial<User> = {},
  ) => {
    const owner = await createUser(ds, {
      trackingStartOn: budget.periodStart ?? PERIOD_N20.periodStart,
      ...user,
    });
    const created = await createBudget(ds, {
      userId: owner.id,
      ...PERIOD_N20,
      income: 5_000_000,
      fixedTotal: 1_500_000,
      ...budget,
    });
    const account = await createAccount(ds, owner.id);
    const flexible = await createCategory(ds, owner.id, {
      kind: CategoryKind.FLEXIBLE,
    });
    const spend = (
      amount: number,
      occurredOn: string,
      overrides: DeepPartial<Transaction> = {},
    ) =>
      createTransaction(ds, owner.id, {
        amount,
        occurredOn,
        accountId: account.id,
        categoryId: flexible.id,
        ...overrides,
      });
    return {
      user: owner,
      auth: authOf(owner),
      budget: created,
      account,
      spend,
    };
  };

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
    app = await createTestApp({ imports: [DailyLimitModule] });
    http = app.getHttpServer();
    ds = app.get(DataSource);
    snapshots = app.get(SnapshotService);
  });

  afterAll(async () => {
    await app.close();
    jest.useRealTimers();
  });

  describe('live (hari ini)', () => {
    it('contoh PRD: awal periode 30 hari dengan F 3.500.000 → B_h 116.666', async () => {
      const { auth } = await setup({
        periodStart: TODAY,
        periodEnd: '2027-04-13',
      });

      expect(okLimit(await getLimit(auth))).toEqual({
        date: TODAY,
        source: 'live',
        periodStart: TODAY,
        periodEnd: '2027-04-13',
        totalDays: 30,
        daysLeft: 30,
        flexibleFund: 3_500_000,
        spentBeforeToday: 0,
        spentToday: 0,
        limit: 116_666,
        remainingToday: 116_666,
        remainingPeriod: 3_500_000,
        status: 'green',
        initialPlan: 116_666,
        carryOver: 116_666,
      });
    });

    it('contoh PRD: U_prev 1.400.000 dan N = 20 → B_h 105.000, sama persis dengan engine', async () => {
      const { auth, spend } = await setup();
      await spend(600_000, '2027-03-05');
      await spend(800_000, '2027-03-14');
      await spend(50_000, TODAY);

      const engine = dailyLimit({
        F: 3_500_000,
        spentBeforeToday: 1_400_000,
        spentToday: 50_000,
        daysLeft: 20,
        totalDays: 30,
      });
      expect(engine.limit).toBe(105_000);

      // `?date=` hari ini sama dengan tanpa `date`.
      const queries: Record<string, string>[] = [{}, { date: TODAY }];
      for (const query of queries) {
        expect(okLimit(await getLimit(auth, query))).toEqual({
          date: TODAY,
          source: 'live',
          ...PERIOD_N20,
          totalDays: 30,
          daysLeft: 20,
          flexibleFund: 3_500_000,
          spentBeforeToday: 1_400_000,
          spentToday: 50_000,
          ...engine,
          carryOver: engine.limit - 50_000,
        });
      }
    });

    it('transaksi hari ini mengubah sisa dan status, bukan batas (D-01)', async () => {
      const { auth, spend } = await setup();
      await spend(1_400_000, '2027-03-10');

      const before = okLimit(await getLimit(auth));
      expect(before).toMatchObject({
        limit: 105_000,
        remainingToday: 105_000,
        status: 'green',
      });

      await spend(90_000, TODAY); // ≥ 80% B_h → kuning
      const yellow = okLimit(await getLimit(auth));
      expect(yellow).toMatchObject({
        limit: 105_000,
        spentToday: 90_000,
        remainingToday: 15_000,
        remainingPeriod: 2_100_000 - 90_000,
        status: 'yellow',
        carryOver: 15_000,
      });

      await spend(40_000, TODAY); // melewati B_h → merah, sisa negatif
      expect(okLimit(await getLimit(auth))).toMatchObject({
        limit: 105_000,
        spentBeforeToday: 1_400_000,
        spentToday: 130_000,
        remainingToday: -25_000,
        remainingPeriod: 2_100_000 - 130_000,
        status: 'red',
        initialPlan: 116_666,
      });
    });

    it('hanya pengeluaran fleksibel (manual dan recurring) masuk U; penyesuaian, kategori tetap, transfer, pemasukan, terhapus, besok, dan sebelum periode tidak', async () => {
      const { user, auth, spend } = await setup();
      const fixed = await createCategory(ds, user.id, {
        kind: CategoryKind.FIXED,
      });
      const other = await createAccount(ds, user.id);

      await spend(100_000, '2027-03-06');
      await spend(30_000, TODAY, { source: TransactionSource.RECURRING });
      await spend(500_000, '2027-03-07', {
        source: TransactionSource.ADJUSTMENT,
        categoryId: null,
      });
      await spend(700_000, TODAY, { categoryId: fixed.id });
      await spend(200_000, '2027-03-08', {
        type: TransactionType.TRANSFER,
        categoryId: null,
        toAccountId: other.id,
      });
      await spend(900_000, '2027-03-09', {
        type: TransactionType.INCOME,
        categoryId: null,
      });
      await spend(300_000, '2027-03-10', { deletedAt: new Date() });
      await spend(400_000, '2027-03-16'); // besok (toleransi A-22) belum dihitung
      await spend(800_000, '2027-03-04'); // sebelum periodStart

      expect(okLimit(await getLimit(auth))).toMatchObject({
        spentBeforeToday: 100_000,
        spentToday: 30_000,
      });
    });

    it('membuat periode berjalan secara lazy dari periode lalu (A-25)', async () => {
      const { user, auth } = await setup({
        periodStart: '2027-02-01',
        periodEnd: '2027-02-28',
        income: 3_100_000,
        fixedTotal: 0,
      });

      expect(okLimit(await getLimit(auth))).toMatchObject({
        source: 'live',
        periodStart: '2027-03-01',
        periodEnd: '2027-03-31',
        totalDays: 31,
        daysLeft: 17,
        flexibleFund: 3_100_000,
        limit: Math.floor(3_100_000 / 17),
      });
      expect(await ds.getRepository(Budget).countBy({ userId: user.id })).toBe(
        2,
      );
    });

    it('hari ini menurut zona pengguna: Pacific/Pago_Pago (UTC−11) masih 2027-03-14', async () => {
      const { auth } = await setup({}, { timezone: 'Pacific/Pago_Pago' });

      const body = okLimit(await getLimit(auth));
      expect(body).toMatchObject({ date: '2027-03-14', daysLeft: 21 });
      expectError(
        await getLimit(auth, { date: TODAY }),
        400,
        'dateInFuture',
        'date',
      );
    });
  });

  describe('tanggal lampau (snapshot)', () => {
    it('mengembalikan baris snapshot persis, termasuk setelah income dan transaksi lampau diubah', async () => {
      const { user, auth, spend } = await setup();
      await spend(250_000, '2027-03-14');
      await spend(100_000, '2027-03-13');

      await snapshots.generateMissing(NOW);
      const row = await ds
        .getRepository(DailySnapshot)
        .findOneByOrFail({ userId: user.id, date: '2027-03-14' });

      const expected: DailyLimitBody = {
        date: '2027-03-14',
        source: 'snapshot',
        ...PERIOD_N20,
        totalDays: 30,
        daysLeft: 21,
        flexibleFund: row.flexibleFund,
        spentBeforeToday: row.spentBeforeToday,
        spentToday: row.spent,
        limit: row.plannedLimit,
        remainingToday: row.plannedLimit - row.spent,
        remainingPeriod: row.flexibleFund - row.spentBeforeToday - row.spent,
        status: row.status,
        initialPlan: row.initialPlan,
        carryOver: row.carryOver,
      };
      const engine = dailyLimit({
        F: 3_500_000,
        spentBeforeToday: 100_000,
        spentToday: 250_000,
        daysLeft: 21,
        totalDays: 30,
      });
      expect(expected).toMatchObject({ ...engine, flexibleFund: 3_500_000 });

      const first = await getLimit(auth, { date: '2027-03-14' });
      expect(okLimit(first)).toEqual(expected);

      const put = await request(http)
        .put('/api/v1/budgets/current')
        .set('Authorization', auth)
        .send({ income: 9_000_000 });
      expect(put.status).toBe(200);
      await spend(1_000_000, '2027-03-14');

      expect(okLimit(await getLimit(auth, { date: '2027-03-14' }))).toEqual(
        expected,
      );
      // Hari ini memakai data baru.
      expect(okLimit(await getLimit(auth))).toMatchObject({
        source: 'live',
        flexibleFund: 7_500_000,
        spentBeforeToday: 1_350_000,
      });
    });
  });

  describe('error', () => {
    it('tanpa token → 401; token akun terhapus → tokenInvalid', async () => {
      expect((await request(http).get('/api/v1/daily-limit')).status).toBe(401);

      const ghost = `Bearer ${signAccessToken({ id: randomUUID(), email: 'ghost@example.test' })}`;
      const res = await getLimit(ghost);
      expect(res.status).toBe(401);
      expect(errorsOf(res)[0].code).toBe('tokenInvalid');
    });

    it('date setelah hari ini → 400 dateInFuture', async () => {
      const { auth } = await setup();
      expectError(
        await getLimit(auth, { date: '2027-03-16' }),
        400,
        'dateInFuture',
        'date',
      );
    });

    it.each(['2027-3-15', '2027-02-30', '15-03-2027', 'kemarin', ''])(
      'date %p bukan YYYY-MM-DD kalender valid → 400 validationError',
      async (date) => {
        const { auth } = await setup();
        const res = await getLimit(auth, { date });
        expect(res.status).toBe(400);
        expect((res.body as ErrorBody).type).toBe('validationError');
        expect(errorsOf(res)).toHaveLength(1);
        expect(errorsOf(res)[0].attr).toBe('date');
      },
    );

    it('date sebelum 2000-01-01 → 400 minDate; 2000-01-01 sendiri lolos validasi', async () => {
      const { auth } = await setup();
      expectError(
        await getLimit(auth, { date: '1999-12-31' }),
        400,
        'minDate',
        'date',
      );
      expectError(
        await getLimit(auth, { date: '2000-01-01' }),
        404,
        'snapshotNotFound',
        'date',
      );
    });

    it('query tak dikenal → 400 whitelistValidation', async () => {
      const { auth } = await setup();
      const res = await getLimit(auth, { userId: randomUUID() });
      expect(res.status).toBe(400);
      expect(errorsOf(res)[0].code).toBe('whitelistValidation');
    });

    it('belum pernah ada anggaran → 404 budgetNotFound tanpa membuat anggaran', async () => {
      const user = await createUser(ds);
      expectError(await getLimit(authOf(user)), 404, 'budgetNotFound');
      expect(await ds.getRepository(Budget).countBy({ userId: user.id })).toBe(
        0,
      );
    });

    it('anggaran tanpa income → 400 incomeRequired', async () => {
      const { auth } = await setup({ income: null });
      expectError(await getLimit(auth), 400, 'incomeRequired');
    });

    it('tanggal lampau tanpa snapshot → 404 snapshotNotFound', async () => {
      const { auth } = await setup();
      expectError(
        await getLimit(auth, { date: '2027-03-14' }),
        404,
        'snapshotNotFound',
        'date',
      );
    });
  });

  it('IDOR: anggaran, transaksi, dan snapshot pengguna lain tidak bocor', async () => {
    const alice = await setup();
    await alice.spend(200_000, '2027-03-10');
    await snapshots.generateMissing(NOW);

    const bob = await createUser(ds);
    const bobAuth = authOf(bob);
    expectError(await getLimit(bobAuth), 404, 'budgetNotFound');
    expectError(
      await getLimit(bobAuth, { date: '2027-03-10' }),
      404,
      'snapshotNotFound',
      'date',
    );

    // Carol punya anggaran dan belanja sendiri: angka masing-masing terpisah.
    const carol = await setup({ income: 2_000_000, fixedTotal: 0 });
    await carol.spend(70_000, TODAY);
    expect(okLimit(await getLimit(carol.auth))).toMatchObject({
      flexibleFund: 2_000_000,
      spentBeforeToday: 0,
      spentToday: 70_000,
    });
    expect(okLimit(await getLimit(alice.auth))).toMatchObject({
      flexibleFund: 3_500_000,
      spentBeforeToday: 200_000,
      spentToday: 0,
    });
    expectError(
      await getLimit(carol.auth, { date: '2027-03-10' }),
      404,
      'snapshotNotFound',
      'date',
    );
  });

  describe('hari dilacak (trackingStartOn, kontrak S4 §7)', () => {
    const trackingOf = async (userId: string) =>
      (await ds.getRepository(User).findOneByOrFail({ id: userId }))
        .trackingStartOn;

    const putIncome = (auth: string, body: object) =>
      request(http)
        .put('/api/v1/budgets/current')
        .set('Authorization', auth)
        .send(body);

    it('income diisi di tengah periode → batas = hari ini lokal (UTC−11), snapshot dan GET lampau hanya sejak itu', async () => {
      // Pago Pago: 2027-03-14 18:00 lokal, tanggal UTC sudah 2027-03-15.
      const { user, auth } = await setup(
        { income: null },
        { timezone: 'Pacific/Pago_Pago', trackingStartOn: null },
      );
      expect(
        (await putIncome(auth, { fixedItems: [{ name: 'Sewa', amount: 1 }] }))
          .status,
      ).toBe(200);
      expect((await putIncome(auth, { income: null })).status).toBe(200);
      expect(await trackingOf(user.id)).toBeNull();

      expect((await putIncome(auth, { income: 5_000_000 })).status).toBe(200);
      expect(await trackingOf(user.id)).toBe('2027-03-14');

      // 2027-03-17 01:00 Pago Pago → kandidat 03-05..03-16, dilacak hanya 03-14..03-16.
      await snapshots.generateMissing(new Date('2027-03-17T12:00:00Z'));
      const dates = (
        await ds.getRepository(DailySnapshot).find({
          where: { userId: user.id },
          order: { date: 'ASC' },
        })
      ).map(({ date }) => date);
      expect(dates).toEqual(['2027-03-14', '2027-03-15', '2027-03-16']);

      jest.setSystemTime(new Date('2027-03-17T12:00:00Z'));
      try {
        // Token baru: token lama sudah kedaluwarsa pada jam ini.
        const later = authOf(user);
        expect(okLimit(await getLimit(later, { date: '2027-03-14' }))).toEqual(
          expect.objectContaining({ date: '2027-03-14', source: 'snapshot' }),
        );
        expectError(
          await getLimit(later, { date: '2027-03-13' }),
          404,
          'snapshotNotFound',
          'date',
        );

        // Dikosongkan lalu diisi lagi, juga setelah zona berubah: batas tidak bergeser.
        expect((await putIncome(later, { income: null })).status).toBe(200);
        await ds
          .getRepository(User)
          .update({ id: user.id }, { timezone: 'Asia/Jakarta' });
        expect((await putIncome(later, { income: 0 })).status).toBe(200);
        expect(await trackingOf(user.id)).toBe('2027-03-14');
      } finally {
        jest.setSystemTime(NOW);
      }
    });

    it('snapshot di bawah batas tetap di tabel tetapi 404; trackingStartOn null → semua tanggal lampau 404, hari ini tetap live', async () => {
      const { user, auth } = await setup();
      await snapshots.generateMissing(NOW);
      const repository = ds.getRepository(DailySnapshot);
      const stored = await repository.countBy({ userId: user.id });
      expect(stored).toBe(10); // 03-05..03-14
      expect(okLimit(await getLimit(auth, { date: '2027-03-11' }))).toEqual(
        expect.objectContaining({ source: 'snapshot' }),
      );

      // Batas seperti hasil migrasi S4 setelah pengisian mundur D-47.
      await ds
        .getRepository(User)
        .update({ id: user.id }, { trackingStartOn: '2027-03-12' });
      expectError(
        await getLimit(auth, { date: '2027-03-11' }),
        404,
        'snapshotNotFound',
        'date',
      );
      expect(okLimit(await getLimit(auth, { date: '2027-03-12' }))).toEqual(
        expect.objectContaining({ date: '2027-03-12', source: 'snapshot' }),
      );

      await ds
        .getRepository(User)
        .update({ id: user.id }, { trackingStartOn: null });
      for (const date of ['2027-03-11', '2027-03-12', '2027-03-14']) {
        expectError(
          await getLimit(auth, { date }),
          404,
          'snapshotNotFound',
          'date',
        );
      }
      expect(okLimit(await getLimit(auth))).toMatchObject({
        date: TODAY,
        source: 'live',
      });
      expect(await repository.countBy({ userId: user.id })).toBe(stored);
    });
  });
});
