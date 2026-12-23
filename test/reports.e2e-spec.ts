import { NestExpressApplication } from '@nestjs/platform-express';
import { Budget } from 'src/modules/budgets/entities/budget.entity';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { DailyLimitStatus } from 'src/modules/daily-limit/enums/daily-limit-status.enum';
import { ReportsModule } from 'src/modules/reports/reports.module';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
import { TransactionSource } from 'src/modules/transactions/enums/transaction-source.enum';
import { TransactionType } from 'src/modules/transactions/enums/transaction-type.enum';
import { User } from 'src/modules/users/entities/user.entity';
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
import {
  createAllocation,
  createBudget,
  createGoal,
} from './utils/planning-factories';
import { createDailySnapshot } from './utils/sprint3-factories';

interface CategoryExpense {
  categoryId: string;
  name: string;
  kind: 'fixed' | 'flexible';
  amount: number;
  allocated: number | null;
}

interface MonthlyReport {
  periodStart: string;
  periodEnd: string;
  totalDays: number;
  isComplete: boolean;
  income: number;
  fixedTotal: number;
  savingsTarget: number;
  flexibleFund: number;
  flexibleSpent: number;
  expenseByCategory: CategoryExpense[];
  days: {
    green: number;
    yellow: number;
    red: number;
    tracked: number;
    untracked: number;
  };
  savings: { target: number; achieved: number };
}

interface ErrorBody {
  errors: { code: string; detail: string; attr: string | null }[];
}

/** Jam dibekukan: 2027-03-15 12:00 WIB (Asia/Jakarta, zona default pengguna). */
const NOW = new Date('2027-03-15T05:00:00Z');
const TODAY = '2027-03-15';
const FEB = { periodStart: '2027-02-01', periodEnd: '2027-02-28' };
const MAR = { periodStart: '2027-03-01', periodEnd: '2027-03-31' };

describe('Laporan F10-5 (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;

  const authOf = (user: User) =>
    `Bearer ${signAccessToken({ id: user.id, email: user.email })}`;

  const getMonthly = (auth: string, query: Record<string, string> = {}) =>
    request(http)
      .get('/api/v1/reports/monthly')
      .query(query)
      .set('Authorization', auth);

  const okReport = (res: request.Response): MonthlyReport => {
    expect(res.status).toBe(200);
    return (res.body as { data: MonthlyReport }).data;
  };

  const expectError = (
    res: request.Response,
    status: number,
    code: string,
    attr: string | null = null,
  ) => {
    expect(res.status).toBe(status);
    expect((res.body as ErrorBody).errors).toEqual([
      { code, detail: expect.any(String) as unknown, attr },
    ]);
  };

  /** Σ kategori yang `kind`-nya fleksibel; wajib sama dengan `flexibleSpent`. */
  const flexibleSum = (report: MonthlyReport) =>
    report.expenseByCategory
      .filter((row) => row.kind === 'flexible')
      .reduce((sum, row) => sum + row.amount, 0);

  /** Pengguna baru dengan satu akun; `spend` mencatat pengeluaran manual pada kategori itu. */
  const setupUser = async (user: DeepPartial<User> = {}) => {
    const owner = await createUser(ds, user);
    const account = await createAccount(ds, owner.id);
    const spend = (
      categoryId: string,
      amount: number,
      occurredOn: string,
      overrides: DeepPartial<Transaction> = {},
    ) =>
      createTransaction(ds, owner.id, {
        amount,
        occurredOn,
        accountId: account.id,
        categoryId,
        ...overrides,
      });
    return { user: owner, auth: authOf(owner), account, spend };
  };

  const snapshot = (userId: string, date: string, status: DailyLimitStatus) =>
    createDailySnapshot(ds, { userId, date, status });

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
    app = await createTestApp({ imports: [ReportsModule] });
    http = app.getHttpServer();
    ds = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
    jest.useRealTimers();
  });

  describe('GET /reports/monthly', () => {
    it('periode selesai: semua angka sama dengan hitung manual; terhapus, penyesuaian, pemasukan, transfer, dan di luar periode tidak dihitung', async () => {
      // Mulai dilacak di tengah Februari; snapshot lama (pengisian mundur S3) di bawahnya tidak dibaca.
      const { user, auth, account, spend } = await setupUser({
        trackingStartOn: '2027-02-10',
      });
      await createGoal(ds, { userId: user.id, isPrimary: true });
      const feb = await createBudget(ds, {
        userId: user.id,
        ...FEB,
        income: 6_000_000,
        fixedTotal: 1_500_000,
        savingsTarget: 1_000_000,
      });
      await createBudget(ds, { userId: user.id, ...MAR, income: 6_000_000 });

      const makan = await createCategory(ds, user.id, { name: 'Makan' });
      const transport = await createCategory(ds, user.id, {
        name: 'Transport',
        archivedAt: new Date('2027-03-01T00:00:00Z'),
      });
      const hobi = await createCategory(ds, user.id, { name: 'Hobi' });
      const sewa = await createCategory(ds, user.id, {
        name: 'Sewa',
        kind: CategoryKind.FIXED,
      });
      for (const [categoryId, amount] of [
        [makan.id, 1_500_000],
        [transport.id, 500_000],
        [hobi.id, 300_000],
      ] as const) {
        await createAllocation(ds, {
          userId: user.id,
          budgetId: feb.id,
          categoryId,
          amount,
        });
      }

      await spend(makan.id, 100_000, '2027-02-01');
      await spend(makan.id, 200_000, '2027-02-28');
      await spend(makan.id, 50_000, '2027-02-10', {
        source: TransactionSource.RECURRING,
      });
      await spend(transport.id, 150_000, '2027-02-15');
      await spend(sewa.id, 1_500_000, '2027-02-03', {
        source: TransactionSource.RECURRING,
      });
      // Tidak dihitung:
      await spend(makan.id, 999_000, '2027-02-12', {
        deletedAt: new Date('2027-02-13T00:00:00Z'),
      });
      await spend(makan.id, 40_000, '2027-01-31');
      await spend(makan.id, 60_000, '2027-03-01');
      await createTransaction(ds, user.id, {
        accountId: account.id,
        type: TransactionType.EXPENSE,
        source: TransactionSource.ADJUSTMENT,
        categoryId: null,
        amount: 777_000,
        occurredOn: '2027-02-05',
      });
      await createTransaction(ds, user.id, {
        accountId: account.id,
        type: TransactionType.INCOME,
        amount: 6_000_000,
        occurredOn: '2027-02-01',
      });
      await createTransaction(ds, user.id, {
        accountId: account.id,
        type: TransactionType.TRANSFER,
        amount: 50_000,
        occurredOn: '2027-02-02',
      });

      await snapshot(user.id, '2027-02-05', DailyLimitStatus.RED); // < trackingStartOn
      await snapshot(user.id, '2027-02-10', DailyLimitStatus.GREEN);
      await snapshot(user.id, '2027-02-11', DailyLimitStatus.GREEN);
      await snapshot(user.id, '2027-02-12', DailyLimitStatus.YELLOW);
      await snapshot(user.id, '2027-02-28', DailyLimitStatus.RED);
      await snapshot(user.id, '2027-03-01', DailyLimitStatus.RED); // periode lain

      // Pengguna lain dengan data di tanggal yang sama tidak memengaruhi angka.
      const other = await setupUser({ trackingStartOn: '2027-01-01' });
      const otherCategory = await createCategory(ds, other.user.id);
      await createBudget(ds, {
        userId: other.user.id,
        ...FEB,
        income: 1_000_000,
      });
      await other.spend(otherCategory.id, 300_000, '2027-02-15');
      await snapshot(other.user.id, '2027-02-14', DailyLimitStatus.RED);

      const report = okReport(
        await getMonthly(auth, { periodStart: FEB.periodStart }),
      );

      // U = makan 350.000 + transport 150.000; F = 6.000.000 − 1.500.000 − 1.000.000.
      expect(report).toEqual({
        ...FEB,
        totalDays: 28,
        isComplete: true,
        income: 6_000_000,
        fixedTotal: 1_500_000,
        savingsTarget: 1_000_000,
        flexibleFund: 3_500_000,
        flexibleSpent: 500_000,
        expenseByCategory: [
          {
            categoryId: sewa.id,
            name: 'Sewa',
            kind: 'fixed',
            amount: 1_500_000,
            allocated: null,
          },
          {
            categoryId: makan.id,
            name: 'Makan',
            kind: 'flexible',
            amount: 350_000,
            allocated: 1_500_000,
          },
          {
            categoryId: transport.id,
            name: 'Transport',
            kind: 'flexible',
            amount: 150_000,
            allocated: 500_000,
          },
          {
            categoryId: hobi.id,
            name: 'Hobi',
            kind: 'flexible',
            amount: 0,
            allocated: 300_000,
          },
        ],
        // 2027-02-10..2027-02-28 = 19 tanggal, 4 snapshot.
        days: { green: 2, yellow: 1, red: 1, tracked: 4, untracked: 15 },
        // min(1.000.000, max(0, 6.000.000 − 1.500.000 − 500.000)).
        savings: { target: 1_000_000, achieved: 1_000_000 },
      });
      expect(flexibleSum(report)).toBe(report.flexibleSpent);
    });

    it('periode berjalan: belanja s/d hari ini (besok tidak), hari ini tidak dihitung di days, tabungan sementara', async () => {
      const { user, auth, spend } = await setupUser({
        trackingStartOn: '2027-01-20',
      });
      await createBudget(ds, {
        userId: user.id,
        ...MAR,
        income: 5_000_000,
        fixedTotal: 1_000_000,
        savingsTarget: 800_000,
      });
      await createGoal(ds, { userId: user.id, isPrimary: true });
      const makan = await createCategory(ds, user.id, { name: 'Makan' });
      await spend(makan.id, 100_000, '2027-03-01');
      await spend(makan.id, 200_000, TODAY);
      await spend(makan.id, 300_000, '2027-03-16'); // besok (toleransi A-22)
      await snapshot(user.id, '2027-03-01', DailyLimitStatus.GREEN);
      await snapshot(user.id, '2027-03-14', DailyLimitStatus.YELLOW);
      await snapshot(user.id, TODAY, DailyLimitStatus.RED);

      const report = okReport(await getMonthly(auth));

      expect(report).toMatchObject({
        ...MAR,
        totalDays: 31,
        isComplete: false,
        flexibleFund: 3_200_000,
        flexibleSpent: 300_000,
        expenseByCategory: [
          {
            categoryId: makan.id,
            name: 'Makan',
            kind: 'flexible',
            amount: 300_000,
            allocated: null,
          },
        ],
        // 2027-03-01..2027-03-14 = 14 tanggal; hari ini tidak dihitung.
        days: { green: 1, yellow: 1, red: 0, tracked: 2, untracked: 12 },
        savings: { target: 800_000, achieved: 800_000 },
      });
      expect(flexibleSum(report)).toBe(report.flexibleSpent);
    });

    it('tabungan tercapai dibatasi 0 bila belanja melebihi sisa P − T, dan kurang dari target bila sisa tidak cukup', async () => {
      const { user, auth, spend } = await setupUser();
      await createBudget(ds, {
        userId: user.id,
        ...FEB,
        income: 3_000_000,
        fixedTotal: 1_000_000,
        savingsTarget: 1_500_000,
      });
      const makan = await createCategory(ds, user.id);
      await spend(makan.id, 800_000, '2027-02-10');

      expect(okReport(await getMonthly(auth)).savings).toEqual({
        target: 1_500_000,
        achieved: 1_200_000,
      });

      await spend(makan.id, 1_500_000, '2027-02-11');
      expect(okReport(await getMonthly(auth)).savings).toEqual({
        target: 1_500_000,
        achieved: 0,
      });
    });

    it('trackingStartOn null: semua hitungan hari 0 walau ada snapshot', async () => {
      const { user, auth } = await setupUser({ trackingStartOn: null });
      await createBudget(ds, { userId: user.id, ...FEB, income: 4_000_000 });
      await snapshot(user.id, '2027-02-10', DailyLimitStatus.GREEN);

      expect(okReport(await getMonthly(auth)).days).toEqual({
        green: 0,
        yellow: 0,
        red: 0,
        tracked: 0,
        untracked: 0,
      });
    });

    it('trackingStartOn setelah periode: hari periode itu tidak dihitung', async () => {
      const { user, auth } = await setupUser({ trackingStartOn: '2027-03-05' });
      await createBudget(ds, { userId: user.id, ...FEB, income: 4_000_000 });
      await snapshot(user.id, '2027-02-10', DailyLimitStatus.GREEN);

      expect(okReport(await getMonthly(auth)).days).toEqual({
        green: 0,
        yellow: 0,
        red: 0,
        tracked: 0,
        untracked: 0,
      });
    });

    it('default = periode ber-income terbaru; tidak membuat anggaran baru', async () => {
      const { user, auth } = await setupUser();
      await createBudget(ds, {
        userId: user.id,
        periodStart: '2027-01-01',
        periodEnd: '2027-01-31',
        income: 3_000_000,
      });
      await createBudget(ds, { userId: user.id, ...FEB, income: 4_000_000 });

      const report = okReport(await getMonthly(auth));
      expect(report).toMatchObject({ ...FEB, income: 4_000_000 });
      // Periode berjalan (Maret) belum ada dan tetap tidak dibuat oleh GET.
      expect(await ds.getRepository(Budget).countBy({ userId: user.id })).toBe(
        2,
      );
    });

    it('default melewati periode terbaru yang income-nya belum diisi', async () => {
      const { user, auth } = await setupUser();
      await createBudget(ds, { userId: user.id, ...FEB, income: 4_000_000 });
      await createBudget(ds, { userId: user.id, ...MAR, income: null });

      expect(okReport(await getMonthly(auth))).toMatchObject(FEB);
    });

    it('404 budgetNotFound: tanpa anggaran ber-income, atau tidak ada anggaran pada periodStart', async () => {
      const { user, auth } = await setupUser();
      expectError(await getMonthly(auth), 404, 'budgetNotFound');

      await createBudget(ds, { userId: user.id, ...MAR, income: null });
      expectError(await getMonthly(auth), 404, 'budgetNotFound');
      expectError(
        await getMonthly(auth, { periodStart: '2027-02-01' }),
        404,
        'budgetNotFound',
      );
    });

    it('400 incomeRequired: anggaran pada periodStart tanpa income', async () => {
      const { user, auth } = await setupUser();
      await createBudget(ds, { userId: user.id, ...MAR, income: null });

      expectError(
        await getMonthly(auth, { periodStart: MAR.periodStart }),
        400,
        'incomeRequired',
      );
    });

    it('400 validasi periodStart', async () => {
      const { auth } = await setupUser();
      for (const periodStart of ['2027-02-30', '2027-2-1', 'kemarin']) {
        const res = await getMonthly(auth, { periodStart });
        expect(res.status).toBe(400);
        expect((res.body as ErrorBody).errors[0].attr).toBe('periodStart');
      }
    });

    it('isolasi: periode milik pengguna lain → 404', async () => {
      const owner = await setupUser();
      await createBudget(ds, {
        userId: owner.user.id,
        ...FEB,
        income: 4_000_000,
      });
      const intruder = await setupUser();

      expectError(
        await getMonthly(intruder.auth, { periodStart: FEB.periodStart }),
        404,
        'budgetNotFound',
      );
    });

    it('401 tanpa token', async () => {
      expect((await request(http).get('/api/v1/reports/monthly')).status).toBe(
        401,
      );
    });
  });

  describe('GET /reports/periods', () => {
    it('hanya anggaran ber-income milik pengguna, terbaru dulu, maks 24, isComplete', async () => {
      const { user, auth } = await setupUser();
      // 26 periode bulanan 2025-01..2027-02 ber-income, ditambah Maret 2027 (berjalan) dan April tanpa income.
      for (let index = 0; index < 26; index += 1) {
        const year = 2025 + Math.floor(index / 12);
        const month = String((index % 12) + 1).padStart(2, '0');
        const lastDay = new Date(Date.UTC(year, (index % 12) + 1, 0))
          .toISOString()
          .slice(0, 10);
        await createBudget(ds, {
          userId: user.id,
          periodStart: `${year}-${month}-01`,
          periodEnd: lastDay,
          income: 1_000_000,
        });
      }
      await createBudget(ds, { userId: user.id, ...MAR, income: 1_000_000 });
      await createBudget(ds, {
        userId: user.id,
        periodStart: '2027-04-01',
        periodEnd: '2027-04-30',
        income: null,
      });
      const other = await setupUser();
      await createBudget(ds, {
        userId: other.user.id,
        periodStart: '2027-03-02',
        periodEnd: '2027-04-01',
        income: 1_000_000,
      });

      const res = await request(http)
        .get('/api/v1/reports/periods')
        .set('Authorization', auth);

      expect(res.status).toBe(200);
      const periods = (
        res.body as {
          data: {
            periodStart: string;
            periodEnd: string;
            isComplete: boolean;
          }[];
        }
      ).data;
      expect(periods).toHaveLength(24);
      expect(periods.slice(0, 2)).toEqual([
        { ...MAR, isComplete: false },
        { ...FEB, isComplete: true },
      ]);
      expect(periods[23]).toEqual({
        periodStart: '2025-04-01',
        periodEnd: '2025-04-30',
        isComplete: true,
      });
    });

    it('pengguna tanpa anggaran ber-income → daftar kosong', async () => {
      const { user, auth } = await setupUser();
      await createBudget(ds, { userId: user.id, ...MAR, income: null });

      const res = await request(http)
        .get('/api/v1/reports/periods')
        .set('Authorization', auth);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ data: [] });
    });

    it('401 tanpa token', async () => {
      expect((await request(http).get('/api/v1/reports/periods')).status).toBe(
        401,
      );
    });
  });
});
