import { randomUUID } from 'node:crypto';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DailySnapshot } from 'src/modules/daily-limit/entities/daily-snapshot.entity';
import { DailyLimitStatus } from 'src/modules/daily-limit/enums/daily-limit-status.enum';
import { RecurringRule } from 'src/modules/recurring/entities/recurring-rule.entity';
import { RecurringFrequency } from 'src/modules/recurring/enums/recurring-frequency.enum';
import { RecurringRuleType } from 'src/modules/recurring/enums/recurring-rule-type.enum';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
import { TransactionSource } from 'src/modules/transactions/enums/transaction-source.enum';
import { TransactionType } from 'src/modules/transactions/enums/transaction-type.enum';
import { User } from 'src/modules/users/entities/user.entity';
import { DataSource, DeepPartial } from 'typeorm';
import { createTestApp } from './utils/app';
import {
  createAccount,
  createCategory,
  createTransaction,
  createUser,
} from './utils/factories';
import {
  createDailySnapshot,
  createRecurringRule,
} from './utils/sprint3-factories';

const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const FK_VIOLATION = '23503';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

/** Asersi pada level DB: kode SQLSTATE dan (opsional) nama constraint/indeks yang dilanggar. */
const dbError = (code: string, constraint?: string) => ({
  driverError: { code, ...(constraint ? { constraint } : {}) },
});

describe('Skema Sprint 3: daily_snapshots, recurring_rules, users, transactions (e2e)', () => {
  let app: NestExpressApplication;
  let ds: DataSource;
  let user: User;
  let other: User;

  beforeAll(async () => {
    app = await createTestApp();
    ds = app.get(DataSource);
  });

  beforeEach(async () => {
    await ds.query(`DELETE FROM "users"`);
    user = await createUser(ds);
    other = await createUser(ds);
  });

  afterAll(async () => {
    await app.close();
  });

  const count = async (table: string, userId: string): Promise<number> => {
    const [row] = await ds.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM "${table}" WHERE "userId" = $1`,
      [userId],
    );
    return row.n;
  };

  describe('daily_snapshots', () => {
    it('nominal bigint (termasuk negatif) dan tanggal kembali apa adanya', async () => {
      const created = await createDailySnapshot(ds, {
        userId: user.id,
        flexibleFund: 9_000_000_000_000,
        spent: 250_000,
        carryOver: -150_000,
        status: DailyLimitStatus.RED,
      });

      const row = await ds
        .getRepository(DailySnapshot)
        .findOneByOrFail({ id: created.id });
      expect(row).toMatchObject({
        date: '2027-01-01',
        daysLeft: 31,
        totalDays: 31,
        flexibleFund: 9_000_000_000_000,
        spent: 250_000,
        carryOver: -150_000,
        status: 'red',
      });
    });

    it('status di luar green/yellow/red ditolak', async () => {
      await expect(
        createDailySnapshot(ds, {
          userId: user.id,
          status: 'blue' as DailyLimitStatus,
        }),
      ).rejects.toMatchObject(
        dbError(CHECK_VIOLATION, 'CHK_daily_snapshots_status'),
      );
    });

    it('unik (userId, date): ganda ditolak; pengguna lain atau tanggal lain boleh', async () => {
      await createDailySnapshot(ds, { userId: user.id });

      await expect(
        createDailySnapshot(ds, { userId: user.id }),
      ).rejects.toMatchObject(
        dbError(UNIQUE_VIOLATION, 'UQ_daily_snapshots_userId_date'),
      );
      await expect(
        createDailySnapshot(ds, { userId: other.id }),
      ).resolves.toBeDefined();
      await expect(
        createDailySnapshot(ds, { userId: user.id, date: '2027-01-02' }),
      ).resolves.toBeDefined();
    });

    it('ON CONFLICT ("userId", "date") DO NOTHING tidak menulis ulang snapshot (K-S3-2a)', async () => {
      const original = await createDailySnapshot(ds, { userId: user.id });

      const inserted = await ds.query<unknown[]>(
        `INSERT INTO "daily_snapshots"
           ("userId", "date", "daysLeft", "totalDays", "flexibleFund", "spentBeforeToday",
            "spent", "plannedLimit", "carryOver", "initialPlan", "status")
         VALUES ($1, '2027-01-01', 31, 31, 1, 1, 1, 1, 1, 1, 'yellow')
         ON CONFLICT ("userId", "date") DO NOTHING
         RETURNING "id"`,
        [user.id],
      );

      expect(inserted).toEqual([]);
      const row = await ds
        .getRepository(DailySnapshot)
        .findOneByOrFail({ userId: user.id });
      expect(row).toMatchObject({
        id: original.id,
        spent: 50_000,
        status: 'green',
      });
    });

    it('snapshot untuk pengguna yang tidak ada ditolak (FK)', async () => {
      await expect(
        createDailySnapshot(ds, { userId: MISSING_ID }),
      ).rejects.toMatchObject(dbError(FK_VIOLATION));
    });
  });

  describe('recurring_rules', () => {
    it('bentuk sah: harian expense, mingguan income hari 1 dan 7, bulanan tanggal 31, dijeda', async () => {
      const valid: DeepPartial<RecurringRule>[] = [
        {},
        {
          type: RecurringRuleType.INCOME,
          frequency: RecurringFrequency.WEEKLY,
          dayOfWeek: 1,
        },
        {
          type: RecurringRuleType.INCOME,
          frequency: RecurringFrequency.WEEKLY,
          dayOfWeek: 7,
        },
        { frequency: RecurringFrequency.MONTHLY, dayOfMonth: 31 },
        { frequency: RecurringFrequency.MONTHLY, dayOfMonth: 1 },
        { pausedAt: new Date(), nextRunOn: null, lastError: 'accountNotFound' },
      ];

      for (const overrides of valid) {
        await createRecurringRule(ds, { userId: user.id, ...overrides });
      }

      const rows = await ds
        .getRepository(RecurringRule)
        .find({ where: { userId: user.id } });
      expect(rows).toHaveLength(valid.length);
      expect(rows.find((r) => r.dayOfMonth === 31)).toMatchObject({
        type: 'expense',
        amount: 50_000,
        frequency: 'monthly',
        dayOfWeek: null,
        startOn: '2027-01-01',
        nextRunOn: '2027-01-01',
        lastRunOn: null,
      });
    });

    it('amount bigint besar utuh pulang-pergi (D-13)', async () => {
      const rule = await createRecurringRule(ds, {
        userId: user.id,
        amount: Number.MAX_SAFE_INTEGER,
      });

      const row = await ds
        .getRepository(RecurringRule)
        .findOneByOrFail({ id: rule.id });
      expect(row.amount).toBe(Number.MAX_SAFE_INTEGER);
    });

    const cases: [string, DeepPartial<RecurringRule>, string][] = [
      [
        'type tidak dikenal',
        { type: 'refund' as RecurringRuleType, categoryId: null },
        'CHK_recurring_rules_type',
      ],
      [
        'frequency tidak dikenal',
        { frequency: 'yearly' as RecurringFrequency },
        'CHK_recurring_rules_frequency',
      ],
      ['amount 0', { amount: 0 }, 'CHK_recurring_rules_amount'],
      ['amount negatif', { amount: -1 }, 'CHK_recurring_rules_amount'],
      [
        'dayOfWeek 0',
        { frequency: RecurringFrequency.WEEKLY, dayOfWeek: 0 },
        'CHK_recurring_rules_day_of_week',
      ],
      [
        'dayOfWeek 8',
        { frequency: RecurringFrequency.WEEKLY, dayOfWeek: 8 },
        'CHK_recurring_rules_day_of_week',
      ],
      [
        'dayOfMonth 0',
        { frequency: RecurringFrequency.MONTHLY, dayOfMonth: 0 },
        'CHK_recurring_rules_day_of_month',
      ],
      [
        'dayOfMonth 32',
        { frequency: RecurringFrequency.MONTHLY, dayOfMonth: 32 },
        'CHK_recurring_rules_day_of_month',
      ],
      [
        'weekly tanpa dayOfWeek',
        { frequency: RecurringFrequency.WEEKLY },
        'CHK_recurring_rules_schedule',
      ],
      [
        'monthly tanpa dayOfMonth',
        { frequency: RecurringFrequency.MONTHLY },
        'CHK_recurring_rules_schedule',
      ],
      [
        'daily dengan dayOfWeek',
        { dayOfWeek: 1 },
        'CHK_recurring_rules_schedule',
      ],
      [
        'daily dengan dayOfMonth',
        { dayOfMonth: 1 },
        'CHK_recurring_rules_schedule',
      ],
      [
        'weekly dengan dayOfMonth juga',
        { frequency: RecurringFrequency.WEEKLY, dayOfWeek: 3, dayOfMonth: 3 },
        'CHK_recurring_rules_schedule',
      ],
      [
        'monthly dengan dayOfWeek juga',
        { frequency: RecurringFrequency.MONTHLY, dayOfMonth: 3, dayOfWeek: 3 },
        'CHK_recurring_rules_schedule',
      ],
      [
        'expense tanpa kategori',
        { categoryId: null },
        'CHK_recurring_rules_category',
      ],
      [
        'income berkategori (D-29)',
        { type: RecurringRuleType.INCOME, categoryId: randomUUID() },
        'CHK_recurring_rules_category',
      ],
    ];

    it.each(cases)('%s ditolak', async (_label, overrides, constraint) => {
      // FK diperiksa setelah CHECK, jadi id acak aman: CHECK selalu gagal lebih dulu.
      await expect(
        createRecurringRule(ds, { userId: user.id, ...overrides }),
      ).rejects.toMatchObject(dbError(CHECK_VIOLATION, constraint));
    });

    it('akun atau kategori yang tidak ada ditolak (FK)', async () => {
      await expect(
        createRecurringRule(ds, { userId: user.id, accountId: MISSING_ID }),
      ).rejects.toMatchObject(
        dbError(FK_VIOLATION, 'FK_recurring_rules_accountId'),
      );
      await expect(
        createRecurringRule(ds, { userId: user.id, categoryId: MISSING_ID }),
      ).rejects.toMatchObject(
        dbError(FK_VIOLATION, 'FK_recurring_rules_categoryId'),
      );
    });

    it('menghapus akun/kategori yang dirujuk aturan → 23503 (NO ACTION); setelah aturan dihapus boleh', async () => {
      const account = await createAccount(ds, user.id);
      const category = await createCategory(ds, user.id);
      const rule = await createRecurringRule(ds, {
        userId: user.id,
        accountId: account.id,
        categoryId: category.id,
      });

      await expect(
        ds.query(`DELETE FROM "accounts" WHERE "id" = $1`, [account.id]),
      ).rejects.toMatchObject(
        dbError(FK_VIOLATION, 'FK_recurring_rules_accountId'),
      );
      await expect(
        ds.query(`DELETE FROM "categories" WHERE "id" = $1`, [category.id]),
      ).rejects.toMatchObject(
        dbError(FK_VIOLATION, 'FK_recurring_rules_categoryId'),
      );

      await ds.query(`DELETE FROM "recurring_rules" WHERE "id" = $1`, [
        rule.id,
      ]);
      await ds.query(`DELETE FROM "accounts" WHERE "id" = $1`, [account.id]);
      await ds.query(`DELETE FROM "categories" WHERE "id" = $1`, [category.id]);
      expect(await count('accounts', user.id)).toBe(0);
      expect(await count('categories', user.id)).toBe(0);
    });

    it('indeks parsial jatuh tempo hanya mencakup aturan yang tidak dijeda', async () => {
      const [index] = await ds.query<{ indexdef: string }[]>(
        `SELECT indexdef FROM pg_indexes WHERE indexname = 'IDX_recurring_rules_nextRunOn_active'`,
      );

      expect(index.indexdef).toMatch(
        /\("nextRunOn"\) WHERE \("pausedAt" IS NULL\)/,
      );
    });
  });

  describe('users: zona waktu tertunda (D-06)', () => {
    it('keduanya null atau keduanya terisi sah', async () => {
      await ds.query(
        `UPDATE "users" SET "pendingTimezone" = 'America/New_York', "pendingTimezoneEffectiveOn" = '2027-01-02' WHERE "id" = $1`,
        [user.id],
      );
      const row = await ds.getRepository(User).findOneByOrFail({ id: user.id });
      expect(row).toMatchObject({
        pendingTimezone: 'America/New_York',
        pendingTimezoneEffectiveOn: '2027-01-02',
      });
      expect(
        await ds.getRepository(User).findOneByOrFail({ id: other.id }),
      ).toMatchObject({
        pendingTimezone: null,
        pendingTimezoneEffectiveOn: null,
      });
    });

    it.each([
      ['hanya pendingTimezone', `"pendingTimezone" = 'Asia/Makassar'`],
      ['hanya effectiveOn', `"pendingTimezoneEffectiveOn" = '2027-01-02'`],
    ])('%s ditolak', async (_label, assignment) => {
      await expect(
        ds.query(`UPDATE "users" SET ${assignment} WHERE "id" = $1`, [user.id]),
      ).rejects.toMatchObject(
        dbError(CHECK_VIOLATION, 'CHK_users_pending_timezone'),
      );
    });
  });

  describe('transactions: sumber recurring (kontrak S3 §6)', () => {
    it('recurring expense berkategori dan recurring income tanpa kategori sah', async () => {
      const category = await createCategory(ds, user.id);

      const expense = await createTransaction(ds, user.id, {
        source: TransactionSource.RECURRING,
        categoryId: category.id,
      });
      const income = await createTransaction(ds, user.id, {
        type: TransactionType.INCOME,
        source: TransactionSource.RECURRING,
      });

      const rows = await ds
        .getRepository(Transaction)
        .find({ where: { userId: user.id } });
      expect(rows.find((r) => r.id === expense.id)).toMatchObject({
        source: 'recurring',
        type: 'expense',
        categoryId: category.id,
      });
      expect(rows.find((r) => r.id === income.id)).toMatchObject({
        source: 'recurring',
        type: 'income',
        categoryId: null,
      });
    });

    it('bentuk lama tetap sah: expense manual, income manual, transfer, penyesuaian tanpa kategori', async () => {
      const valid: DeepPartial<Transaction>[] = [
        {},
        { type: TransactionType.INCOME },
        { type: TransactionType.TRANSFER },
        {
          type: TransactionType.EXPENSE,
          source: TransactionSource.ADJUSTMENT,
        },
        {
          type: TransactionType.INCOME,
          source: TransactionSource.ADJUSTMENT,
        },
      ];

      for (const overrides of valid) {
        await createTransaction(ds, user.id, overrides);
      }
      expect(await count('transactions', user.id)).toBe(valid.length);
    });

    const cases: [string, DeepPartial<Transaction>, string][] = [
      [
        'recurring expense tanpa kategori',
        {
          type: TransactionType.EXPENSE,
          source: TransactionSource.RECURRING,
          categoryId: null,
        },
        'CHK_transactions_expense_category',
      ],
      [
        'recurring income berkategori',
        {
          type: TransactionType.INCOME,
          source: TransactionSource.RECURRING,
          categoryId: randomUUID(),
        },
        'CHK_transactions_income_category',
      ],
      [
        'recurring transfer',
        { type: TransactionType.TRANSFER, source: TransactionSource.RECURRING },
        'CHK_transactions_transfer_shape',
      ],
      [
        'manual expense tanpa kategori (aturan lama tetap)',
        { type: TransactionType.EXPENSE, categoryId: null },
        'CHK_transactions_expense_category',
      ],
    ];

    it.each(cases)('%s ditolak', async (_label, overrides, constraint) => {
      await expect(
        createTransaction(ds, user.id, overrides),
      ).rejects.toMatchObject(dbError(CHECK_VIOLATION, constraint));
    });
  });

  it('menghapus pengguna meng-cascade aturan, snapshot, dan transaksi recurring; pengguna lain utuh', async () => {
    for (const owner of [user, other]) {
      const account = await createAccount(ds, owner.id);
      const category = await createCategory(ds, owner.id);
      await createRecurringRule(ds, {
        userId: owner.id,
        accountId: account.id,
        categoryId: category.id,
      });
      await createRecurringRule(ds, {
        userId: owner.id,
        accountId: account.id,
        type: RecurringRuleType.INCOME,
        pausedAt: new Date(),
        nextRunOn: null,
      });
      await createDailySnapshot(ds, { userId: owner.id });
      await createDailySnapshot(ds, { userId: owner.id, date: '2027-01-02' });
      await createTransaction(ds, owner.id, {
        source: TransactionSource.RECURRING,
        accountId: account.id,
        categoryId: category.id,
      });
    }

    await ds.query(`DELETE FROM "users" WHERE "id" = $1`, [user.id]);

    for (const table of [
      'recurring_rules',
      'daily_snapshots',
      'transactions',
      'accounts',
      'categories',
    ]) {
      expect(await count(table, user.id)).toBe(0);
    }
    expect(await count('recurring_rules', other.id)).toBe(2);
    expect(await count('daily_snapshots', other.id)).toBe(2);
    expect(await count('transactions', other.id)).toBe(1);
  });
});
