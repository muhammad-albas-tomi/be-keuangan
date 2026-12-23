import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { EnvironmentVariables } from 'src/config/env.validation';
import { AdviceService } from 'src/modules/advice/advice.service';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { DailySnapshot } from 'src/modules/daily-limit/entities/daily-snapshot.entity';
import { SnapshotService } from 'src/modules/daily-limit/snapshot.service';
import { CleanupService } from 'src/modules/jobs/cleanup.service';
import { CLEANUP_BATCH_SIZE } from 'src/modules/jobs/jobs.constants';
import { JobsModule } from 'src/modules/jobs/jobs.module';
import { SchedulerRunner } from 'src/modules/jobs/scheduler-runner.service';
import { NotificationDispatchService } from 'src/modules/notifications/dispatch/notification-dispatch.service';
import { PushPayload } from 'src/modules/notifications/interfaces/push-payload.interface';
import {
  PushSender,
  VapidConfig,
} from 'src/modules/notifications/push/push-sender';
import { RecurringRule } from 'src/modules/recurring/entities/recurring-rule.entity';
import { RecurringFrequency } from 'src/modules/recurring/enums/recurring-frequency.enum';
import { RecurringService } from 'src/modules/recurring/recurring.service';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
import { User } from 'src/modules/users/entities/user.entity';
import { UsersService } from 'src/modules/users/users.service';
import { DataSource } from 'typeorm';
import { generateVAPIDKeys } from 'web-push';
import { createTestApp } from './utils/app';
import {
  createAccount,
  createCategory,
  createTransaction,
  createUser,
} from './utils/factories';
import { createBudget } from './utils/planning-factories';
import {
  createDailySnapshot,
  createRecurringRule,
} from './utils/sprint3-factories';
import {
  createAdviceLog,
  createNotificationLog,
  createPushSubscription,
} from './utils/sprint4-factories';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 2027-01-06 00:10 di Asia/Jakarta (zona efektif) dan 02:10 di Asia/Tokyo (zona tertunda,
 * berlaku 2027-01-06): satu tick menerapkan Tokyo, membuat kemunculan 01-05 dan 01-06 aturan
 * harian, lalu snapshot 01-05 (kemarin; 01-01..01-04 sudah ada).
 */
const TICK_AT = '2027-01-05T17:10:00.000Z';

type StepName =
  'pending-timezones' | 'recurring-transactions' | 'daily-snapshots';

const STEP_ORDER = [
  'pending-timezones',
  'recurring-transactions',
  'daily-snapshots',
  'advice',
  'notifications',
];

/**
 * Worker S3 (kontrak §7, S3-BE-7) lewat `JobsModule` utuh: `SchedulerRunner.run(now)` dan
 * `CleanupService.run(now)` dipanggil langsung dengan `now` disuntik (`SCHEDULER_ENABLED=false`
 * di harness). Jam proses (`Date`) dipalsukan ke `now` yang sama karena writer dan
 * `BudgetsService.ensureCurrent` memakai jam proses. Tiap tes mulai dari DB tanpa pengguna.
 */
describe('Worker terjadwal S3 (e2e)', () => {
  let app: NestExpressApplication;
  let ds: DataSource;
  let runner: SchedulerRunner;
  let cleanup: CleanupService;
  let users: UsersService;
  let recurring: RecurringService;
  let snapshots: SnapshotService;
  let advice: AdviceService;
  let notifications: NotificationDispatchService;
  let pushed: PushPayload[];

  const at = (iso: string): Date => {
    const now = new Date(iso);
    jest.setSystemTime(now);
    return now;
  };

  /** Satu pengguna dengan zona tertunda jatuh tempo, aturan harian jatuh tempo, snapshot s.d. 01-04. */
  const seedWorld = async () => {
    const user = await createUser(ds, {
      timezone: 'Asia/Jakarta',
      pendingTimezone: 'Asia/Tokyo',
      pendingTimezoneEffectiveOn: '2027-01-06',
      // Dilacak sejak awal anggaran Januari (kontrak S4 §7).
      trackingStartOn: '2027-01-01',
    });
    await createBudget(ds, {
      userId: user.id,
      income: 5_000_000,
      fixedTotal: 1_900_000,
    });
    for (const date of [
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
      '2027-01-04',
    ]) {
      await createDailySnapshot(ds, { userId: user.id, date });
    }
    const rule = await createRecurringRule(ds, {
      userId: user.id,
      accountId: (await createAccount(ds, user.id)).id,
      categoryId: (await createCategory(ds, user.id)).id,
      amount: 25_000,
      startOn: '2027-01-01',
      lastRunOn: '2027-01-04',
      nextRunOn: '2027-01-05',
    });
    return { user, rule };
  };

  /**
   * Bahan langkah S4 untuk pengguna `seedWorld`: langganan push, tagihan tetap jatuh tempo 01-08
   * (R04, ≤ 5 hari), dan belanja fleksibel Rp 150.000 hari ini yang berubah 1 menit sebelum tick
   * (melewati batas harian di zona mana pun dari dua zona pengguna → `limit100`).
   */
  const seedS4 = async (user: User) => {
    await createPushSubscription(ds, { userId: user.id });
    await createRecurringRule(ds, {
      userId: user.id,
      categoryId: (
        await createCategory(ds, user.id, { kind: CategoryKind.FIXED })
      ).id,
      name: 'Listrik',
      amount: 350_000,
      frequency: RecurringFrequency.MONTHLY,
      dayOfMonth: 8,
      startOn: '2027-01-01',
      nextRunOn: '2027-01-08',
    });
    const transaction = await createTransaction(ds, user.id, {
      amount: 150_000,
      categoryId: (await createCategory(ds, user.id)).id,
      occurredOn: '2027-01-06',
      occurredAt: new Date('2027-01-05T17:30:00.000Z'),
    });
    await ds.query(
      `UPDATE "transactions" SET "updatedAt" = $1 WHERE "id" = $2`,
      [new Date(Date.parse(TICK_AT) - 60_000).toISOString(), transaction.id],
    );
  };
  const adviceCodes = async (userId: string) =>
    (
      await ds.query<{ ruleCode: string }[]>(
        `SELECT "ruleCode" FROM "advice_log" WHERE "userId" = $1 ORDER BY 1`,
        [userId],
      )
    ).map(({ ruleCode }) => ruleCode);
  const notificationKinds = async (userId: string) =>
    (
      await ds.query<{ kind: string }[]>(
        `SELECT "kind" FROM "notification_log" WHERE "userId" = $1 ORDER BY 1`,
        [userId],
      )
    ).map(({ kind }) => kind);

  const userRow = (id: string) =>
    ds.getRepository(User).findOneByOrFail({ id });
  const ruleRow = (id: string) =>
    ds.getRepository(RecurringRule).findOneByOrFail({ id });
  const transactionsOf = (userId: string) =>
    ds.getRepository(Transaction).find({
      where: { userId },
      order: { occurredOn: 'ASC' },
    });
  const snapshotsOf = (userId: string) =>
    ds.getRepository(DailySnapshot).find({
      where: { userId },
      order: { date: 'ASC' },
    });

  /** Seluruh keadaan yang bisa diubah tick, untuk uji idempoten. */
  const stateOf = async (userId: string, ruleId: string) => ({
    user: await userRow(userId),
    rule: await ruleRow(ruleId),
    transactions: await transactionsOf(userId),
    snapshots: await snapshotsOf(userId),
  });

  beforeAll(async () => {
    jest.useFakeTimers({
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
    app = await createTestApp({ imports: [JobsModule] });
    ds = app.get(DataSource);
    runner = app.get(SchedulerRunner);
    cleanup = app.get(CleanupService);
    users = app.get(UsersService, { strict: false });
    recurring = app.get(RecurringService, { strict: false });
    snapshots = app.get(SnapshotService, { strict: false });
    advice = app.get(AdviceService, { strict: false });
    notifications = app.get(NotificationDispatchService, { strict: false });
  });

  beforeEach(async () => {
    // Langkah worker dan pembersihan memproses semua pengguna (cascade ke semua tabel milik pengguna).
    await ds.query('DELETE FROM "users"');
    // Web Push dinyalakan dengan kunci uji dan pengirim palsu (tanpa jaringan, tidak bergantung `.env`).
    pushed = [];
    jest
      .spyOn(app.get(VapidConfig, { strict: false }), 'details')
      .mockReturnValue({
        subject: 'mailto:e2e@example.test',
        ...generateVAPIDKeys(),
      });
    jest
      .spyOn(app.get<PushSender>(PushSender, { strict: false }), 'send')
      .mockImplementation((_subscription, payload) => {
        pushed.push(JSON.parse(payload) as PushPayload);
        return Promise.resolve(201);
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
    jest.useRealTimers();
  });

  describe('tick SchedulerRunner.run(now)', () => {
    it('satu tick: zona tertunda diterapkan dulu, lalu transaksi berulang jatuh tempo, lalu snapshot kemarin', async () => {
      const { user, rule } = await seedWorld();

      await expect(runner.run(at(TICK_AT))).resolves.toBe(true);

      expect(await userRow(user.id)).toMatchObject({
        timezone: 'Asia/Tokyo',
        pendingTimezone: null,
        pendingTimezoneEffectiveOn: null,
      });
      // Dibuat setelah zona diterapkan: 00:00 Tokyo (+09:00), bukan Jakarta.
      const transactions = await transactionsOf(user.id);
      expect(
        transactions.map((t) => ({
          source: t.source,
          amount: t.amount,
          occurredOn: t.occurredOn,
          occurredAt: t.occurredAt.toISOString(),
        })),
      ).toEqual([
        {
          source: 'recurring',
          amount: 25_000,
          occurredOn: '2027-01-05',
          occurredAt: '2027-01-04T15:00:00.000Z',
        },
        {
          source: 'recurring',
          amount: 25_000,
          occurredOn: '2027-01-06',
          occurredAt: '2027-01-05T15:00:00.000Z',
        },
      ]);
      expect(await ruleRow(rule.id)).toMatchObject({
        lastRunOn: '2027-01-06',
        nextRunOn: '2027-01-07',
        lastError: null,
      });
      // Snapshot setelah transaksi berulang: kemunculan 01-05 ikut terhitung di snapshot 01-05.
      const rows = await snapshotsOf(user.id);
      expect(rows.map(({ date }) => date)).toEqual([
        '2027-01-01',
        '2027-01-02',
        '2027-01-03',
        '2027-01-04',
        '2027-01-05',
      ]);
      expect(rows[4]).toMatchObject({
        date: '2027-01-05',
        daysLeft: 27,
        totalDays: 31,
        flexibleFund: 3_100_000,
        spentBeforeToday: 0,
        spent: 25_000,
      });
    });

    it('lima langkah berurutan; satu tick menghasilkan saran dan notifikasi dari data nyata', async () => {
      const { user } = await seedWorld();
      await seedS4(user);
      const order: string[] = [];
      const track = <T extends object>(
        name: string,
        service: T,
        method: keyof T & string,
      ) => {
        const original = (
          service[method] as (now: Date) => Promise<unknown>
        ).bind(service);
        jest.spyOn(service, method as never).mockImplementation(((
          now: Date,
        ) => {
          order.push(name);
          return original(now);
        }) as never);
      };
      track('pending-timezones', users, 'applyPendingTimezones');
      track('recurring-transactions', recurring, 'generateDue');
      track('daily-snapshots', snapshots, 'generateMissing');
      track('advice', advice, 'evaluate');
      track('notifications', notifications, 'dispatch');

      await expect(runner.run(at(TICK_AT))).resolves.toBe(true);

      expect(order).toEqual(STEP_ORDER);
      // Pagi pertama 01-06 (Tokyo, zona baru): tagihan tetap 01-08 → R04.
      expect(await adviceCodes(user.id)).toContain('R04');
      expect(await notificationKinds(user.id)).toEqual(['limit100', 'limit80']);
      expect(pushed).toEqual([
        expect.objectContaining({ kind: 'limit100', tag: 'limit-2027-01-06' }),
      ]);
    });

    it.each(['advice', 'notifications'] as const)(
      'langkah S4 %s melempar → dicatat, langkah S4 lainnya tetap menghasilkan data',
      async (failing) => {
        const { user } = await seedWorld();
        await seedS4(user);
        (failing === 'advice'
          ? jest.spyOn(advice, 'evaluate')
          : jest.spyOn(notifications, 'dispatch')
        ).mockRejectedValue(new Error('langkah dipaksa gagal'));
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);

        await expect(runner.run(at(TICK_AT))).resolves.toBe(true);

        expect(error).toHaveBeenCalledWith(
          expect.stringContaining(`"${failing}" gagal`),
          expect.stringContaining('langkah dipaksa gagal'),
        );
        expect({
          advice: (await adviceCodes(user.id)).length > 0,
          notifications: (await notificationKinds(user.id)).length > 0,
        }).toEqual({
          advice: true,
          notifications: true,
          [failing]: false,
        });
      },
    );

    it('tick yang sama diulang tidak mengubah apa pun (idempoten)', async () => {
      const { user, rule } = await seedWorld();
      const now = at(TICK_AT);
      await runner.run(now);
      const before = await stateOf(user.id, rule.id);

      await expect(runner.run(now)).resolves.toBe(true);

      expect(await stateOf(user.id, rule.id)).toEqual(before);
    });

    it.each<[StepName, () => jest.SpyInstance]>([
      ['pending-timezones', () => jest.spyOn(users, 'applyPendingTimezones')],
      ['recurring-transactions', () => jest.spyOn(recurring, 'generateDue')],
      ['daily-snapshots', () => jest.spyOn(snapshots, 'generateMissing')],
    ])(
      'langkah %s melempar → dicatat error dengan nama langkah, dua langkah lain tetap menghasilkan data',
      async (failing, spy) => {
        const { user } = await seedWorld();
        spy().mockRejectedValue(new Error('langkah dipaksa gagal'));
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);

        await expect(runner.run(at(TICK_AT))).resolves.toBe(true);

        expect(error).toHaveBeenCalledWith(
          expect.stringContaining(`"${failing}" gagal`),
          expect.stringContaining('langkah dipaksa gagal'),
        );
        const effects = {
          'pending-timezones':
            (await userRow(user.id)).pendingTimezone === null,
          'recurring-transactions':
            (await transactionsOf(user.id)).length === 2,
          'daily-snapshots': (await snapshotsOf(user.id)).some(
            ({ date }) => date === '2027-01-05',
          ),
        };
        expect(effects).toEqual({
          'pending-timezones': true,
          'recurring-transactions': true,
          'daily-snapshots': true,
          [failing]: false,
        });
      },
    );

    it('dua run serentak → satu true dan satu false, tanpa duplikat; kunci pembersihan terpisah', async () => {
      const { user, rule } = await seedWorld();
      const now = at(TICK_AT);
      // Tahan run pertama di dalam langkah pertama (kunci sudah dipegang) selama run kedua mencoba.
      const original = users.applyPendingTimezones.bind(users);
      let entered!: () => void;
      let release!: () => void;
      const inside = new Promise<void>((resolve) => (entered = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      jest
        .spyOn(users, 'applyPendingTimezones')
        .mockImplementationOnce(async (when) => {
          entered();
          await gate;
          return original(when);
        });

      const first = runner.run(now);
      await inside;
      const second = await runner.run(now);
      // Pembersihan memakai kunci lain: tetap jalan selama tick memegang kuncinya.
      const cleaned = await cleanup.run(now);
      release();

      expect([await first, second]).toEqual([true, false]);
      expect(cleaned).toEqual({
        syncReceipts: 0,
        refreshTokens: 0,
        notificationLogs: 0,
        adviceLogs: 0,
      });
      const state = await stateOf(user.id, rule.id);
      expect(state.transactions).toHaveLength(2);
      expect(state.snapshots).toHaveLength(5);
      // Kunci dilepas: run berikutnya mendapat kunci dan tidak membuat apa pun.
      await expect(runner.run(now)).resolves.toBe(true);
      expect(await stateOf(user.id, rule.id)).toEqual(state);
    });

    it('SCHEDULER_ENABLED=false → tick() dan cleanup tick() tidak melakukan apa pun', async () => {
      const { user, rule } = await seedWorld();
      const expired = await insertRefreshTokens(
        user.id,
        new Date(Date.parse(TICK_AT) - 365 * DAY_MS),
        1,
      );
      at(TICK_AT);
      const before = await stateOf(user.id, rule.id);
      expect(
        app
          .get<ConfigService<EnvironmentVariables, true>>(ConfigService)
          .get('SCHEDULER_ENABLED', { infer: true }),
      ).toBe(false);

      await runner.tick();
      await cleanup.tick();

      expect(await stateOf(user.id, rule.id)).toEqual(before);
      expect(before.user.pendingTimezone).toBe('Asia/Tokyo');
      expect(before.transactions).toEqual([]);
      expect(await tokenExpiries()).toEqual([expired]);
    });
  });

  describe('pembersihan harian CleanupService.run(now)', () => {
    const NOW = new Date('2027-03-01T03:00:00.000Z');
    const RECEIPT_CUTOFF = new Date(NOW.getTime() - 90 * DAY_MS);
    const TOKEN_CUTOFF = new Date(NOW.getTime() - 7 * DAY_MS);
    const ms = (date: Date, delta: number) => new Date(date.getTime() + delta);

    it('menghapus receipt > 90 hari dan token kedaluwarsa > 7 hari per batch; batas tepat dan yang baru tersisa', async () => {
      const user = await createUser(ds);
      const oldReceipts = 2 * CLEANUP_BATCH_SIZE + 345;
      await insertReceipts(user.id, ms(RECEIPT_CUTOFF, -DAY_MS), oldReceipts);
      await insertReceipts(user.id, ms(RECEIPT_CUTOFF, -1), 1);
      await insertReceipts(user.id, RECEIPT_CUTOFF, 1);
      await insertReceipts(user.id, ms(NOW, -DAY_MS), 1);
      const oldTokens = CLEANUP_BATCH_SIZE + 200;
      await insertRefreshTokens(user.id, ms(TOKEN_CUTOFF, -DAY_MS), oldTokens);
      await insertRefreshTokens(user.id, ms(TOKEN_CUTOFF, -1), 1);
      await insertRefreshTokens(user.id, TOKEN_CUTOFF, 1);
      await insertRefreshTokens(user.id, ms(NOW, -DAY_MS), 1);
      // Dicabut tetapi belum kedaluwarsa: tetap disimpan untuk deteksi pemakaian ulang.
      await insertRefreshTokens(user.id, ms(NOW, 30 * DAY_MS), 1, NOW);

      await expect(cleanup.run(NOW)).resolves.toEqual({
        syncReceipts: oldReceipts + 1,
        refreshTokens: oldTokens + 1,
        notificationLogs: 0,
        adviceLogs: 0,
      });

      expect(await receiptTimes()).toEqual([
        RECEIPT_CUTOFF.toISOString(),
        ms(NOW, -DAY_MS).toISOString(),
      ]);
      expect(await tokenExpiries()).toEqual([
        TOKEN_CUTOFF.toISOString(),
        ms(NOW, -DAY_MS).toISOString(),
        ms(NOW, 30 * DAY_MS).toISOString(),
      ]);
      // Putaran berikutnya tidak menemukan apa pun.
      await expect(cleanup.run(NOW)).resolves.toEqual({
        syncReceipts: 0,
        refreshTokens: 0,
        notificationLogs: 0,
        adviceLogs: 0,
      });
    });

    it('notification_log > 60 hari dan advice_log > 180 hari (tanggal UTC NOW) dihapus per batch; hari ke-60/180 tetap', async () => {
      const user = await createUser(ds);
      // NOW 2027-03-01: hari ke-60 = 2026-12-31, ke-61 = 2026-12-30; ke-180 = 2026-09-02, ke-181 = 2026-09-01.
      const oldNotifications = CLEANUP_BATCH_SIZE + 7;
      await ds.query(
        `INSERT INTO "notification_log" ("userId", "kind", "refKey", "sentOn")
         SELECT $1, 'billReminder', 'rule-' || n, '2026-11-01' FROM generate_series(1, $2) AS n`,
        [user.id, oldNotifications],
      );
      for (const sentOn of ['2026-12-30', '2026-12-31', '2027-03-01']) {
        await createNotificationLog(ds, {
          userId: user.id,
          refKey: sentOn,
          sentOn,
        });
      }
      for (const shownOn of [
        '2026-08-01',
        '2026-09-01',
        '2026-09-02',
        '2027-02-28',
      ]) {
        await createAdviceLog(ds, { userId: user.id, shownOn });
      }

      await expect(cleanup.run(NOW)).resolves.toEqual({
        syncReceipts: 0,
        refreshTokens: 0,
        notificationLogs: oldNotifications + 1,
        adviceLogs: 2,
      });

      const remaining = async (sql: string) =>
        (await ds.query<{ day: string }[]>(sql)).map(({ day }) => day);
      expect(
        await remaining(
          `SELECT to_char("sentOn", 'YYYY-MM-DD') AS "day" FROM "notification_log" ORDER BY 1`,
        ),
      ).toEqual(['2026-12-31', '2027-03-01']);
      expect(
        await remaining(
          `SELECT to_char("shownOn", 'YYYY-MM-DD') AS "day" FROM "advice_log" ORDER BY 1`,
        ),
      ).toEqual(['2026-09-02', '2027-02-28']);
    });
  });

  /** `count` receipt `rejected` dengan `createdAt` yang sama. */
  async function insertReceipts(
    userId: string,
    createdAt: Date,
    count: number,
  ): Promise<void> {
    await ds.query(
      `INSERT INTO "sync_receipts" ("userId", "clientId", "status", "createdAt", "updatedAt")
       SELECT $1, gen_random_uuid(), 'rejected', $2, $2 FROM generate_series(1, $3)`,
      [userId, createdAt.toISOString(), count],
    );
  }

  /** `count` refresh token dengan `expiresAt` yang sama; mengembalikan `expiresAt` ISO. */
  async function insertRefreshTokens(
    userId: string,
    expiresAt: Date,
    count: number,
    revokedAt: Date | null = null,
  ): Promise<string> {
    await ds.query(
      `INSERT INTO "refresh_tokens" ("userId", "tokenHash", "familyId", "expiresAt", "revokedAt")
       SELECT $1, encode(sha256(gen_random_uuid()::text::bytea), 'hex'), gen_random_uuid(), $2, $3
       FROM generate_series(1, $4)`,
      [
        userId,
        expiresAt.toISOString(),
        revokedAt?.toISOString() ?? null,
        count,
      ],
    );
    return expiresAt.toISOString();
  }

  async function receiptTimes(): Promise<string[]> {
    const rows = await ds.query<{ at: Date }[]>(
      `SELECT "createdAt" AS "at" FROM "sync_receipts" ORDER BY "createdAt"`,
    );
    return rows.map(({ at }) => at.toISOString());
  }

  async function tokenExpiries(): Promise<string[]> {
    const rows = await ds.query<{ at: Date }[]>(
      `SELECT "expiresAt" AS "at" FROM "refresh_tokens" ORDER BY "expiresAt"`,
    );
    return rows.map(({ at }) => at.toISOString());
  }
});
