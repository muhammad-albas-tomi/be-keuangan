import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AuthModule } from 'src/modules/auth/auth.module';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { NotificationDispatchService } from 'src/modules/notifications/dispatch/notification-dispatch.service';
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  NotificationSettings,
} from 'src/modules/notifications/interfaces/notification-settings.interface';
import { PushPayload } from 'src/modules/notifications/interfaces/push-payload.interface';
import { NotificationsModule } from 'src/modules/notifications/notifications.module';
import {
  PushSender,
  VapidConfig,
  VapidDetails,
} from 'src/modules/notifications/push/push-sender';
import { RecurringFrequency } from 'src/modules/recurring/enums/recurring-frequency.enum';
import { User } from 'src/modules/users/entities/user.entity';
import { DataSource } from 'typeorm';
import { generateVAPIDKeys } from 'web-push';
import { createTestApp } from './utils/app';
import {
  createCategory,
  createTransaction,
  createUser,
} from './utils/factories';
import { createBudget } from './utils/planning-factories';
import { createRecurringRule } from './utils/sprint3-factories';
import { createPushSubscription } from './utils/sprint4-factories';

const VAPID: VapidDetails = {
  subject: 'mailto:e2e@example.test',
  ...generateVAPIDKeys(),
};

/**
 * Anggaran Januari 2027: income 5.000.000, tagihan tetap 1.900.000 → F = 3.100.000. Pada
 * 2027-01-01 (31 hari tersisa, belum ada belanja sebelumnya) batas hari ini = Rp 100.000.
 */
const LIMIT = 100_000;
/** 13:00 WIB: di luar jendela ringkasan (default 20:00) dan tagihan (08–12). */
const MIDDAY = new Date('2027-01-01T13:00:00+07:00');
const minutes = (date: Date, delta: number) =>
  new Date(date.getTime() + delta * 60_000);

interface Delivery {
  endpoint: string;
  payload: PushPayload;
}

interface SeededUser {
  user: User;
  endpoint: string;
}

/**
 * Langkah worker "pengiriman notifikasi" (kontrak S4 §3, D-55, D-59) lewat
 * `NotificationDispatchService.dispatch(now)`; `PushSender.send` dipalsukan (tanpa jaringan) dan
 * mencatat setiap muatan. Tiap tes mulai dari DB tanpa pengguna (langkah memproses semua pengguna).
 */
describe('Pengiriman notifikasi terjadwal (e2e)', () => {
  let app: NestExpressApplication;
  let ds: DataSource;
  let dispatcher: NotificationDispatchService;
  let vapidDetails: jest.SpyInstance<VapidDetails | null, []>;
  let send: jest.SpyInstance<Promise<number>, Parameters<PushSender['send']>>;
  let deliveries: Delivery[];

  beforeAll(async () => {
    // `AuthModule` mendaftarkan `ThrottlerModule` (global) yang dibutuhkan `AuthThrottle` di
    // `NotificationsController`, seperti `AppModule`.
    app = await createTestApp({ imports: [AuthModule, NotificationsModule] });
    ds = app.get(DataSource);
    dispatcher = app.get(NotificationDispatchService);
  });

  beforeEach(async () => {
    await ds.query('DELETE FROM "users"');
    deliveries = [];
    vapidDetails = jest
      .spyOn(app.get(VapidConfig), 'details')
      .mockReturnValue(VAPID);
    send = jest
      .spyOn(app.get<PushSender>(PushSender), 'send')
      .mockImplementation((subscription, payload) => {
        deliveries.push({
          endpoint: subscription.endpoint,
          payload: JSON.parse(payload) as PushPayload,
        });
        return Promise.resolve(201);
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  /** Pengguna berlangganan dengan anggaran Januari ber-income (batas 2027-01-01 = Rp 100.000). */
  const seedUser = async (
    options: {
      timezone?: string;
      settings?: Partial<NotificationSettings>;
      income?: number | null;
      fixedTotal?: number;
      periodStart?: string;
      periodEnd?: string;
      subscribed?: boolean;
    } = {},
  ): Promise<SeededUser> => {
    const user = await createUser(ds, {
      timezone: options.timezone ?? 'Asia/Jakarta',
      notificationSettings: {
        ...DEFAULT_NOTIFICATION_SETTINGS,
        ...options.settings,
      },
    });
    await createBudget(ds, {
      userId: user.id,
      income: options.income === undefined ? 5_000_000 : options.income,
      fixedTotal: options.fixedTotal ?? 1_900_000,
      ...(options.periodStart && { periodStart: options.periodStart }),
      ...(options.periodEnd && { periodEnd: options.periodEnd }),
    });
    const endpoint =
      options.subscribed === false
        ? ''
        : (await createPushSubscription(ds, { userId: user.id })).endpoint;
    return { user, endpoint };
  };

  /** Pengeluaran fleksibel 2027-01-01 dengan `updatedAt` = `changedAt` (dan opsional terhapus). */
  const spend = async (
    { user }: SeededUser,
    amount: number,
    changedAt: Date,
    deleted = false,
  ) => {
    const category = await createCategory(ds, user.id);
    const transaction = await createTransaction(ds, user.id, {
      amount,
      categoryId: category.id,
      occurredOn: '2027-01-01',
      occurredAt: new Date('2027-01-01T08:00:00+07:00'),
    });
    await ds.query(
      `UPDATE "transactions" SET "updatedAt" = $1, "deletedAt" = $2 WHERE "id" = $3`,
      [
        changedAt.toISOString(),
        deleted ? changedAt.toISOString() : null,
        transaction.id,
      ],
    );
  };

  /** Tagihan tetap bulanan jatuh tempo `dueOn` (2027-01-DD). */
  const bill = async (
    { user }: SeededUser,
    name: string,
    amount: number,
    dueOn: string,
  ) => {
    const category = await createCategory(ds, user.id, {
      kind: CategoryKind.FIXED,
    });
    return createRecurringRule(ds, {
      userId: user.id,
      categoryId: category.id,
      name,
      amount,
      frequency: RecurringFrequency.MONTHLY,
      dayOfMonth: Number(dueOn.slice(8, 10)),
      startOn: '2027-01-01',
      nextRunOn: dueOn,
    });
  };

  const sentTo = ({ endpoint }: SeededUser) =>
    deliveries
      .filter((delivery) => delivery.endpoint === endpoint)
      .map(({ payload }) => payload);
  const kindsSentTo = (seeded: SeededUser) =>
    sentTo(seeded).map(({ kind }) => kind);
  const logOf = async ({ user }: SeededUser) =>
    (
      await ds.query<{ kind: string; refKey: string; sentOn: string }[]>(
        `SELECT "kind", "refKey", to_char("sentOn", 'YYYY-MM-DD') AS "sentOn"
         FROM "notification_log" WHERE "userId" = $1`,
        [user.id],
      )
    )
      .map(({ kind, refKey, sentOn }) => `${kind} ${refKey} ${sentOn}`)
      .sort();

  // Tes pertama di berkas: penanda "sudah dicatat" hidup selama proses (instance service).
  it('VAPID kosong → dilewati tanpa klaim dan tanpa kirim, dicatat sekali per proses', async () => {
    vapidDetails.mockReturnValue(null);
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const seeded = await seedUser({ settings: { summaryHour: 13 } });
    await spend(seeded, 150_000, minutes(MIDDAY, -1));

    const zero = {
      users: 0,
      notifications: 0,
      sent: 0,
      removed: 0,
      failed: 0,
      failedUsers: 0,
    };
    await expect(dispatcher.dispatch(MIDDAY)).resolves.toEqual(zero);
    await expect(dispatcher.dispatch(minutes(MIDDAY, 5))).resolves.toEqual(
      zero,
    );

    expect(send).not.toHaveBeenCalled();
    expect(await logOf(seeded)).toEqual([]);
    expect(
      warn.mock.calls.filter(([message]) => String(message).includes('VAPID')),
    ).toHaveLength(1);
  });

  describe('peringatan 80% / 100%', () => {
    it('80% lalu 100% → tepat satu masing-masing, kalimat dan tag kontrak', async () => {
      const seeded = await seedUser();
      await spend(seeded, 80_000, minutes(MIDDAY, -1));

      await dispatcher.dispatch(MIDDAY);
      await spend(seeded, 25_000, minutes(MIDDAY, 4));
      await dispatcher.dispatch(minutes(MIDDAY, 5));
      await dispatcher.dispatch(minutes(MIDDAY, 10));

      expect(sentTo(seeded)).toEqual([
        {
          kind: 'limit80',
          title: expect.any(String) as unknown,
          body: 'Pemakaian hari ini sudah 80% dari batas (Rp 80.000 dari Rp 100.000)',
          url: '/',
          tag: 'limit-2027-01-01',
        },
        {
          kind: 'limit100',
          title: expect.any(String) as unknown,
          body: 'Batas hari ini terlewati (Rp 105.000 dari Rp 100.000)',
          url: '/',
          tag: 'limit-2027-01-01',
        },
      ]);
      expect(await logOf(seeded)).toEqual([
        'limit100 2027-01-01 2027-01-01',
        'limit80 2027-01-01 2027-01-01',
      ]);
    });

    it('langsung 100% → hanya limit100, limit80 ditandai terkirim', async () => {
      const seeded = await seedUser();
      await spend(seeded, 150_000, minutes(MIDDAY, -1));

      await expect(dispatcher.dispatch(MIDDAY)).resolves.toMatchObject({
        users: 1,
        notifications: 1,
        sent: 1,
      });
      await dispatcher.dispatch(minutes(MIDDAY, 5));

      expect(kindsSentTo(seeded)).toEqual(['limit100']);
      expect(await logOf(seeded)).toEqual([
        'limit100 2027-01-01 2027-01-01',
        'limit80 2027-01-01 2027-01-01',
      ]);
    });

    it.each([
      [LIMIT * 0.8 - 1, []],
      [LIMIT * 0.8, ['limit80']],
      [LIMIT, ['limit80']],
      [LIMIT + 1, ['limit100']],
    ])('belanja %d dari batas 100.000 → %j', async (amount, kinds) => {
      const seeded = await seedUser();
      await spend(seeded, amount, minutes(MIDDAY, -1));

      await dispatcher.dispatch(MIDDAY);

      expect(kindsSentTo(seeded)).toEqual(kinds);
    });

    it('batas 0 dan belanja > 0 → limit100', async () => {
      const seeded = await seedUser({ income: 1_900_000 });
      await spend(seeded, 1, minutes(MIDDAY, -1));

      await dispatcher.dispatch(MIDDAY);

      expect(sentTo(seeded)).toEqual([
        expect.objectContaining({
          kind: 'limit100',
          body: 'Batas hari ini terlewati (Rp 1 dari Rp 0)',
        }),
      ]);
    });

    it('perubahan > 10 menit lalu tidak memicu; penghapusan ≤ 10 menit memicu', async () => {
      const stale = await seedUser();
      await spend(stale, 90_000, minutes(MIDDAY, -11));
      const deletion = await seedUser();
      await spend(deletion, 90_000, minutes(MIDDAY, -30));
      await spend(deletion, 5_000, minutes(MIDDAY, -2), true);

      await dispatcher.dispatch(MIDDAY);

      expect(kindsSentTo(stale)).toEqual([]);
      expect(sentTo(deletion)).toEqual([
        expect.objectContaining({
          kind: 'limit80',
          body: 'Pemakaian hari ini sudah 80% dari batas (Rp 90.000 dari Rp 100.000)',
        }),
      ]);
    });

    it('jenis dimatikan tidak dikirim; limit100 mati tetapi limit80 aktif → 80% tetap terkirim', async () => {
      const no80 = await seedUser({ settings: { limit80: false } });
      await spend(no80, 85_000, minutes(MIDDAY, -1));
      const no100 = await seedUser({ settings: { limit100: false } });
      await spend(no100, 150_000, minutes(MIDDAY, -1));
      const only100 = await seedUser({ settings: { limit80: false } });
      await spend(only100, 150_000, minutes(MIDDAY, -1));
      const none = await seedUser({
        settings: { limit80: false, limit100: false },
      });
      await spend(none, 150_000, minutes(MIDDAY, -1));

      await dispatcher.dispatch(MIDDAY);

      expect(kindsSentTo(no80)).toEqual([]);
      expect(kindsSentTo(no100)).toEqual(['limit80']);
      expect(kindsSentTo(only100)).toEqual(['limit100']);
      expect(kindsSentTo(none)).toEqual([]);
      expect(await logOf(none)).toEqual([]);
    });
  });

  describe('ringkasan malam', () => {
    it.each([
      ['Asia/Jakarta', 20, '2027-01-01T19:59:00+07:00', null],
      ['Asia/Jakarta', 20, '2027-01-01T20:00:00+07:00', '2027-01-01'],
      ['Asia/Jakarta', 20, '2027-01-01T22:59:00+07:00', '2027-01-01'],
      ['Asia/Jakarta', 20, '2027-01-01T23:00:00+07:00', null],
      ['Asia/Jakarta', 23, '2027-01-01T23:30:00+07:00', '2027-01-01'],
      ['Asia/Jakarta', 23, '2027-01-02T00:30:00+07:00', null],
      ['America/New_York', 22, '2027-01-01T23:59:00-05:00', '2027-01-01'],
      ['America/New_York', 22, '2027-01-02T00:30:00-05:00', null],
      ['America/New_York', 22, '2027-01-02T01:59:00-05:00', null],
    ])(
      '%s summaryHour %d pada %s → %s',
      async (timezone, summaryHour, iso, date) => {
        const seeded = await seedUser({ timezone, settings: { summaryHour } });
        await spend(seeded, 30_000, new Date('2026-12-31T00:00:00Z'));

        await dispatcher.dispatch(new Date(iso));

        expect(sentTo(seeded)).toEqual(
          date === null
            ? []
            : [
                expect.objectContaining({
                  kind: 'dailySummary',
                  url: '/',
                  tag: `summary-${date}`,
                }),
              ],
        );
      },
    );

    it('kalimat sisa / terlewat, sekali per hari', async () => {
      const under = await seedUser();
      await spend(under, 30_000, new Date('2026-12-31T00:00:00Z'));
      const over = await seedUser({
        settings: { limit100: false, limit80: false },
      });
      await spend(over, 120_000, new Date('2026-12-31T00:00:00Z'));
      const at = new Date('2027-01-01T20:05:00+07:00');

      await dispatcher.dispatch(at);
      await dispatcher.dispatch(minutes(at, 5));
      await dispatcher.dispatch(minutes(at, 60));

      expect(sentTo(under).map(({ body }) => body)).toEqual([
        'Hari ini terpakai Rp 30.000 dari batas Rp 100.000. Sisa Rp 70.000',
      ]);
      expect(sentTo(over).map(({ body }) => body)).toEqual([
        'Hari ini terpakai Rp 120.000 dari batas Rp 100.000. Terlewat Rp 20.000',
      ]);
      expect(await logOf(under)).toEqual([
        'dailySummary 2027-01-01 2027-01-01',
      ]);
    });

    it('dailySummary dimatikan → tidak dikirim', async () => {
      await seedUser({ settings: { dailySummary: false } });

      await dispatcher.dispatch(new Date('2027-01-01T20:05:00+07:00'));

      expect(send).not.toHaveBeenCalled();
    });
  });

  describe('pengingat tagihan', () => {
    const MORNING = new Date('2027-01-01T09:00:00+07:00');

    it('1 butir', async () => {
      const seeded = await seedUser();
      const rule = await bill(seeded, 'Listrik', 350_000, '2027-01-01');

      await dispatcher.dispatch(MORNING);

      expect(sentTo(seeded)).toEqual([
        {
          kind: 'billReminder',
          title: expect.any(String) as unknown,
          body: 'Tagihan jatuh tempo: Listrik Rp 350.000 (hari ini)',
          url: '/recurring',
          tag: 'bills-2027-01-01',
        },
      ]);
      expect(await logOf(seeded)).toEqual([
        `billReminder ${rule.id}:2027-01-01 2027-01-01`,
      ]);
    });

    it('3 butir: hari ini, besok, 2 hari lagi; butir > 2 hari tidak disebut', async () => {
      const seeded = await seedUser();
      await bill(seeded, 'Internet', 300_000, '2027-01-02');
      await bill(seeded, 'Listrik', 350_000, '2027-01-01');
      await bill(seeded, 'Air', 100_000, '2027-01-03');
      await bill(seeded, 'Kos', 1_500_000, '2027-01-04');

      await dispatcher.dispatch(MORNING);

      expect(sentTo(seeded).map(({ body }) => body)).toEqual([
        'Tagihan jatuh tempo: Listrik Rp 350.000 (hari ini), Internet Rp 300.000 (besok), Air Rp 100.000 (2 hari lagi)',
      ]);
      expect(await logOf(seeded)).toHaveLength(3);
    });

    it('5 butir: 3 disebut + "dan 2 tagihan lainnya", semua diklaim; esok hari hanya butir baru', async () => {
      const seeded = await seedUser();
      await bill(seeded, 'Listrik', 350_000, '2027-01-01');
      await bill(seeded, 'Internet', 300_000, '2027-01-02');
      await bill(seeded, 'Pulsa', 50_000, '2027-01-03');
      await bill(seeded, 'Air', 100_000, '2027-01-03');
      await bill(seeded, 'Kos', 1_500_000, '2027-01-03');

      await dispatcher.dispatch(MORNING);
      await dispatcher.dispatch(minutes(MORNING, 60));
      expect(sentTo(seeded).map(({ body }) => body)).toEqual([
        'Tagihan jatuh tempo: Listrik Rp 350.000 (hari ini), Internet Rp 300.000 (besok), Air Rp 100.000 (2 hari lagi) dan 2 tagihan lainnya',
      ]);
      expect(await logOf(seeded)).toHaveLength(5);

      // 2027-01-02: semua butir lama sudah diklaim → tidak ada; butir baru 01-04 → satu pengingat.
      const nextMorning = new Date('2027-01-02T09:00:00+07:00');
      await dispatcher.dispatch(nextMorning);
      expect(sentTo(seeded)).toHaveLength(1);
      await bill(seeded, 'Asuransi', 200_000, '2027-01-04');
      await dispatcher.dispatch(minutes(nextMorning, 5));
      expect(sentTo(seeded).map(({ body, tag }) => [body, tag])).toEqual([
        expect.any(Array),
        [
          'Tagihan jatuh tempo: Asuransi Rp 200.000 (2 hari lagi)',
          'bills-2027-01-02',
        ],
      ]);
    });

    it.each(['2027-01-01T07:59:00+07:00', '2027-01-01T12:00:00+07:00'])(
      'di luar 08:00–12:00 (%s) → tidak dikirim',
      async (iso) => {
        const seeded = await seedUser();
        await bill(seeded, 'Listrik', 350_000, '2027-01-01');

        await dispatcher.dispatch(new Date(iso));

        expect(kindsSentTo(seeded)).toEqual([]);
      },
    );

    it('billReminder dimatikan → tidak dikirim', async () => {
      const seeded = await seedUser({ settings: { billReminder: false } });
      await bill(seeded, 'Listrik', 350_000, '2027-01-01');

      await dispatcher.dispatch(MORNING);

      expect(kindsSentTo(seeded)).toEqual([]);
      expect(await logOf(seeded)).toEqual([]);
    });
  });

  describe('dedupe, kandidat, dan kegagalan', () => {
    it('dispatch dua kali dan dua dispatch serentak → tiap jenis tepat sekali', async () => {
      const seeded = await seedUser({ settings: { summaryHour: 9 } });
      await bill(seeded, 'Listrik', 350_000, '2027-01-01');
      await bill(seeded, 'Internet', 300_000, '2027-01-02');
      const now = new Date('2027-01-01T09:30:00+07:00');
      await spend(seeded, 120_000, minutes(now, -1));

      await Promise.all([dispatcher.dispatch(now), dispatcher.dispatch(now)]);
      await dispatcher.dispatch(minutes(now, 5));

      expect(kindsSentTo(seeded).sort()).toEqual([
        'billReminder',
        'dailySummary',
        'limit100',
      ]);
    });

    it('tanpa langganan, tanpa income, atau tanpa anggaran hari ini → dilewati tanpa klaim', async () => {
      const window = { summaryHour: 13 };
      const unsubscribed = await seedUser({
        subscribed: false,
        settings: window,
      });
      const noIncome = await seedUser({ income: null, settings: window });
      const februaryOnly = await seedUser({
        periodStart: '2027-02-01',
        periodEnd: '2027-02-28',
        settings: window,
      });
      for (const seeded of [unsubscribed, noIncome, februaryOnly]) {
        await spend(seeded, 150_000, minutes(MIDDAY, -1));
      }

      await expect(dispatcher.dispatch(MIDDAY)).resolves.toMatchObject({
        notifications: 0,
      });

      expect(send).not.toHaveBeenCalled();
      expect(await ds.query('SELECT 1 FROM "notification_log"')).toEqual([]);
    });

    it('kirim gagal (500) → failed, tetap diklaim, tidak diulang', async () => {
      const seeded = await seedUser();
      await spend(seeded, 150_000, minutes(MIDDAY, -1));
      send.mockResolvedValue(500);

      await expect(dispatcher.dispatch(MIDDAY)).resolves.toMatchObject({
        notifications: 1,
        sent: 0,
        failed: 1,
      });
      await dispatcher.dispatch(minutes(MIDDAY, 5));

      expect(send).toHaveBeenCalledTimes(1);
      expect(await logOf(seeded)).toHaveLength(2);
    });

    it('zona waktu tak dikenal menggagalkan pengguna itu saja', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const broken = await seedUser({ timezone: 'Mars/Olympus_Mons' });
      await spend(broken, 150_000, minutes(MIDDAY, -1));
      const healthy = await seedUser();
      await spend(healthy, 150_000, minutes(MIDDAY, -1));

      await expect(dispatcher.dispatch(MIDDAY)).resolves.toMatchObject({
        users: 2,
        notifications: 1,
        failedUsers: 1,
      });

      expect(kindsSentTo(healthy)).toEqual(['limit100']);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(broken.user.id),
        expect.any(String),
      );
    });
  });
});
