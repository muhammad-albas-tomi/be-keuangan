import { NestExpressApplication } from '@nestjs/platform-express';
import { AdviceLog } from 'src/modules/advice/entities/advice-log.entity';
import { AdviceFeedback } from 'src/modules/advice/enums/advice-feedback.enum';
import { AdviceRuleCode } from 'src/modules/advice/enums/advice-rule-code.enum';
import { NotificationKind } from 'src/modules/notifications/enums/notification-kind.enum';
import { DEFAULT_NOTIFICATION_SETTINGS } from 'src/modules/notifications/interfaces/notification-settings.interface';
import { DailySnapshot } from 'src/modules/daily-limit/entities/daily-snapshot.entity';
import { DailyLimitStatus } from 'src/modules/daily-limit/enums/daily-limit-status.enum';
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
import { createDailySnapshot } from './utils/sprint3-factories';
import {
  createAdviceLog,
  createNotificationLog,
  createPushSubscription,
} from './utils/sprint4-factories';

const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const FK_VIOLATION = '23503';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

/** Asersi pada level DB: kode SQLSTATE dan (opsional) nama constraint/indeks yang dilanggar. */
const dbError = (code: string, constraint?: string) => ({
  driverError: { code, ...(constraint ? { constraint } : {}) },
});

describe('Skema Sprint 4: advice_log, push_subscriptions, notification_log, users (e2e)', () => {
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

  const indexDef = async (name: string): Promise<string | undefined> => {
    const [index] = await ds.query<{ indexdef: string }[]>(
      `SELECT indexdef FROM pg_indexes WHERE indexname = $1`,
      [name],
    );
    return index?.indexdef;
  };

  describe('advice_log', () => {
    it('bentuk sah pulang-pergi: amount bigint besar, amount null, umpan balik', async () => {
      const feedbackAt = new Date('2027-01-01T12:00:00Z');
      const big = await createAdviceLog(ds, {
        userId: user.id,
        ruleCode: AdviceRuleCode.R03,
        amount: Number.MAX_SAFE_INTEGER,
        feedback: AdviceFeedback.HELPFUL,
        feedbackAt,
      });
      const empty = await createAdviceLog(ds, {
        userId: user.id,
        ruleCode: AdviceRuleCode.R05,
        amount: 0,
        feedback: AdviceFeedback.NOT_HELPFUL,
        feedbackAt,
      });
      const none = await createAdviceLog(ds, {
        userId: user.id,
        ruleCode: AdviceRuleCode.R01,
        amount: null,
      });

      const repository = ds.getRepository(AdviceLog);
      expect(await repository.findOneByOrFail({ id: big.id })).toMatchObject({
        ruleCode: 'R03',
        amount: Number.MAX_SAFE_INTEGER,
        shownOn: '2027-01-01',
        feedback: 'helpful',
        feedbackAt,
      });
      expect(await repository.findOneByOrFail({ id: empty.id })).toMatchObject({
        amount: 0,
        feedback: 'not_helpful',
      });
      expect(await repository.findOneByOrFail({ id: none.id })).toMatchObject({
        amount: null,
        feedback: null,
        feedbackAt: null,
      });
    });

    const cases: [string, DeepPartial<AdviceLog>, string][] = [
      [
        'ruleCode R06',
        { ruleCode: 'R06' as AdviceRuleCode },
        'CHK_advice_log_rule_code',
      ],
      [
        'ruleCode huruf kecil',
        { ruleCode: 'r01' as AdviceRuleCode },
        'CHK_advice_log_rule_code',
      ],
      [
        'feedback tidak dikenal',
        { feedback: 'meh' as AdviceFeedback },
        'CHK_advice_log_feedback',
      ],
      ['amount negatif', { amount: -1 }, 'CHK_advice_log_amount'],
    ];

    it.each(cases)('%s ditolak', async (_label, overrides, constraint) => {
      await expect(
        createAdviceLog(ds, { userId: user.id, ...overrides }),
      ).rejects.toMatchObject(dbError(CHECK_VIOLATION, constraint));
    });

    it('unik (userId, ruleCode, shownOn): ganda ditolak; pengguna, aturan, atau tanggal lain boleh', async () => {
      await createAdviceLog(ds, { userId: user.id });

      await expect(
        createAdviceLog(ds, { userId: user.id }),
      ).rejects.toMatchObject(
        dbError(UNIQUE_VIOLATION, 'UQ_advice_log_userId_ruleCode_shownOn'),
      );
      for (const overrides of [
        { userId: other.id },
        { userId: user.id, ruleCode: AdviceRuleCode.R04 },
        { userId: user.id, shownOn: '2027-01-02' },
      ]) {
        await expect(createAdviceLog(ds, overrides)).resolves.toBeDefined();
      }
    });

    it('ON CONFLICT ("userId", "ruleCode", "shownOn") DO NOTHING tidak menulis ulang saran', async () => {
      const original = await createAdviceLog(ds, { userId: user.id });

      const inserted = await ds.query<unknown[]>(
        `INSERT INTO "advice_log" ("userId", "ruleCode", "message", "amount", "shownOn")
         VALUES ($1, 'R02', 'lain', 1, '2027-01-01')
         ON CONFLICT ("userId", "ruleCode", "shownOn") DO NOTHING
         RETURNING "id"`,
        [user.id],
      );

      expect(inserted).toEqual([]);
      expect(
        await ds.getRepository(AdviceLog).findOneByOrFail({ userId: user.id }),
      ).toMatchObject({ id: original.id, amount: 50_000 });
    });

    it('indeks (userId, shownOn) ada', async () => {
      expect(await indexDef('IDX_advice_log_userId_shownOn')).toMatch(
        /\("userId", "shownOn"\)/,
      );
    });

    it('saran untuk pengguna yang tidak ada ditolak (FK)', async () => {
      await expect(
        createAdviceLog(ds, { userId: MISSING_ID }),
      ).rejects.toMatchObject(dbError(FK_VIOLATION));
    });
  });

  describe('push_subscriptions', () => {
    it('bentuk sah pulang-pergi, userAgent opsional', async () => {
      const created = await createPushSubscription(ds, {
        userId: user.id,
        endpoint: `https://web.push.apple.com/${'x'.repeat(2000)}`,
        userAgent: 'Mozilla/5.0 (iPhone)',
      });

      const [row] = await ds.query<
        { endpoint: string; userAgent: string | null }[]
      >(
        `SELECT "endpoint", "userAgent" FROM "push_subscriptions" WHERE "id" = $1`,
        [created.id],
      );
      expect(row.endpoint).toHaveLength(
        2000 + 'https://web.push.apple.com/'.length,
      );
      expect(row.userAgent).toBe('Mozilla/5.0 (iPhone)');
    });

    it('endpoint unik GLOBAL: pengguna sama maupun pengguna lain ditolak', async () => {
      const { endpoint } = await createPushSubscription(ds, {
        userId: user.id,
      });

      for (const userId of [user.id, other.id]) {
        await expect(
          createPushSubscription(ds, { userId, endpoint }),
        ).rejects.toMatchObject(
          dbError(UNIQUE_VIOLATION, 'UQ_push_subscriptions_endpoint'),
        );
      }
      expect(await count('push_subscriptions', other.id)).toBe(0);
    });

    it('ON CONFLICT ("endpoint") DO UPDATE memindahkan langganan ke pengguna lain', async () => {
      const original = await createPushSubscription(ds, { userId: user.id });

      await ds.query(
        `INSERT INTO "push_subscriptions" ("userId", "endpoint", "p256dh", "auth")
         VALUES ($1, $2, 'p', 'a')
         ON CONFLICT ("endpoint") DO UPDATE SET "userId" = EXCLUDED."userId"`,
        [other.id, original.endpoint],
      );

      expect(await count('push_subscriptions', user.id)).toBe(0);
      expect(await count('push_subscriptions', other.id)).toBe(1);
    });
  });

  describe('notification_log', () => {
    it('semua jenis sah; refKey tanggal atau ruleId:dueOn', async () => {
      for (const kind of Object.values(NotificationKind)) {
        await createNotificationLog(ds, { userId: user.id, kind });
      }
      await createNotificationLog(ds, {
        userId: user.id,
        kind: NotificationKind.BILL_REMINDER,
        refKey: `${MISSING_ID}:2027-01-03`,
      });
      expect(await count('notification_log', user.id)).toBe(5);
    });

    it.each([
      ['test (hanya muatan push, tidak dicatat)', 'test'],
      ['tidak dikenal', 'weekly'],
    ])('kind %s ditolak', async (_label, kind) => {
      await expect(
        createNotificationLog(ds, {
          userId: user.id,
          kind: kind as NotificationKind,
        }),
      ).rejects.toMatchObject(
        dbError(CHECK_VIOLATION, 'CHK_notification_log_kind'),
      );
    });

    it('unik (userId, kind, refKey): ganda ditolak; pengguna, jenis, atau refKey lain boleh', async () => {
      await createNotificationLog(ds, { userId: user.id });

      await expect(
        createNotificationLog(ds, { userId: user.id, sentOn: '2027-01-02' }),
      ).rejects.toMatchObject(
        dbError(UNIQUE_VIOLATION, 'UQ_notification_log_userId_kind_refKey'),
      );
      for (const overrides of [
        { userId: other.id },
        { userId: user.id, kind: NotificationKind.LIMIT_100 },
        { userId: user.id, refKey: '2027-01-02' },
      ]) {
        await expect(
          createNotificationLog(ds, overrides),
        ).resolves.toBeDefined();
      }
    });

    it('indeks sentOn untuk pembersihan ada', async () => {
      expect(await indexDef('IDX_notification_log_sentOn')).toMatch(
        /\("sentOn"\)/,
      );
    });
  });

  describe('users', () => {
    it('pengguna baru: notificationSettings default kontrak, trackingStartOn null', async () => {
      const row = await ds.getRepository(User).findOneByOrFail({ id: user.id });
      expect(row.notificationSettings).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
      expect(row.trackingStartOn).toBeNull();
    });

    it('pengguna yang disisipkan lewat SQL tanpa kolom baru juga mendapat default', async () => {
      const [row] = await ds.query<
        { notificationSettings: unknown; trackingStartOn: string | null }[]
      >(
        `INSERT INTO "users" ("email", "username", "passwordHash", "name")
         VALUES ('sql@example.test', 'sql_user', 'x', 'SQL')
         RETURNING "notificationSettings", "trackingStartOn"`,
      );
      expect(row).toEqual({
        notificationSettings: DEFAULT_NOTIFICATION_SETTINGS,
        trackingStartOn: null,
      });
    });

    it('notificationSettings dan trackingStartOn dapat diubah', async () => {
      const repository = ds.getRepository(User);
      const settings = { ...DEFAULT_NOTIFICATION_SETTINGS, summaryHour: 7 };
      await repository.update(user.id, {
        notificationSettings: settings,
        trackingStartOn: '2027-01-15',
      });

      expect(await repository.findOneByOrFail({ id: user.id })).toMatchObject({
        notificationSettings: settings,
        trackingStartOn: '2027-01-15',
      });
    });

    it('notificationSettings NOT NULL', async () => {
      await expect(
        ds.query(
          `UPDATE "users" SET "notificationSettings" = NULL WHERE "id" = $1`,
          [user.id],
        ),
      ).rejects.toMatchObject(dbError('23502'));
    });
  });

  describe('transactions dan daily_snapshots (bentuk lama)', () => {
    it('indeks (userId, updatedAt) ada', async () => {
      expect(await indexDef('IDX_transactions_userId_updatedAt')).toMatch(
        /\("userId", "updatedAt"\)/,
      );
    });

    it('transaksi manual, recurring, transfer, penyesuaian dan snapshot tetap sah', async () => {
      const category = await createCategory(ds, user.id);
      for (const overrides of [
        {},
        { type: TransactionType.INCOME },
        { type: TransactionType.TRANSFER },
        { type: TransactionType.EXPENSE, source: TransactionSource.ADJUSTMENT },
        { source: TransactionSource.RECURRING, categoryId: category.id },
      ]) {
        await createTransaction(ds, user.id, overrides);
      }
      await createDailySnapshot(ds, {
        userId: user.id,
        carryOver: -1,
        status: DailyLimitStatus.RED,
      });

      expect(await count('transactions', user.id)).toBe(5);
      expect(
        await ds
          .getRepository(DailySnapshot)
          .findOneByOrFail({ userId: user.id }),
      ).toMatchObject({ carryOver: -1, status: 'red' });
    });
  });

  it('menghapus pengguna meng-cascade saran, langganan, dan log notifikasi; pengguna lain utuh', async () => {
    for (const owner of [user, other]) {
      await createAdviceLog(ds, { userId: owner.id });
      await createAdviceLog(ds, {
        userId: owner.id,
        ruleCode: AdviceRuleCode.R05,
      });
      await createPushSubscription(ds, { userId: owner.id });
      await createNotificationLog(ds, { userId: owner.id });
      await createNotificationLog(ds, {
        userId: owner.id,
        kind: NotificationKind.DAILY_SUMMARY,
      });
      await createTransaction(ds, owner.id, {
        accountId: (await createAccount(ds, owner.id)).id,
      });
    }

    await ds.query(`DELETE FROM "users" WHERE "id" = $1`, [user.id]);

    for (const table of [
      'advice_log',
      'push_subscriptions',
      'notification_log',
      'transactions',
    ]) {
      expect(await count(table, user.id)).toBe(0);
    }
    expect(await count('advice_log', other.id)).toBe(2);
    expect(await count('push_subscriptions', other.id)).toBe(1);
    expect(await count('notification_log', other.id)).toBe(2);
    expect(await count('transactions', other.id)).toBe(1);
  });
});
