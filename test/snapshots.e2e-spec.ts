import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Budget } from 'src/modules/budgets/entities/budget.entity';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { DailyLimitModule } from 'src/modules/daily-limit/daily-limit.module';
import { DailySnapshot } from 'src/modules/daily-limit/entities/daily-snapshot.entity';
import { SnapshotService } from 'src/modules/daily-limit/snapshot.service';
import { addDays } from 'src/modules/transactions/transaction-rules';
import { User } from 'src/modules/users/entities/user.entity';
import {
  dailyLimit,
  toLocalDate,
} from 'src/shared/budget-engine/budget-engine';
import { DataSource, DeepPartial } from 'typeorm';
import { createTestApp } from './utils/app';
import {
  createCategory,
  createTransaction,
  createUser,
} from './utils/factories';
import { createBudget } from './utils/planning-factories';

/**
 * `SnapshotService` (kontrak S3 §7.3, D-39). Waktu disuntik lewat argumen `now`; jam proses tidak
 * dipalsukan. Periode uji Januari 2027 (31 hari), P 5.000.000, T 1.900.000 → F 3.100.000.
 */
const JANUARY = { periodStart: '2027-01-01', periodEnd: '2027-01-31' };

describe('Snapshot harian F07-3 (e2e)', () => {
  let app: NestExpressApplication;
  let ds: DataSource;
  let service: SnapshotService;

  const snapshotsOf = (userId: string) =>
    ds.getRepository(DailySnapshot).find({
      where: { userId },
      order: { date: 'ASC' },
    });

  const datesOf = async (userId: string) =>
    (await snapshotsOf(userId)).map(({ date }) => date);

  /**
   * Pengguna dengan anggaran Januari (F 3.100.000) dan satu kategori fleksibel. Dilacak sejak awal
   * anggarannya (`trackingStartOn`, kontrak S4 §7) kecuali `user` menimpanya.
   */
  const setup = async (
    user: DeepPartial<User> = {},
    budget: DeepPartial<Budget> = {},
  ) => {
    const owner = await createUser(ds, {
      trackingStartOn: budget.periodStart ?? JANUARY.periodStart,
      ...user,
    });
    await createBudget(ds, {
      userId: owner.id,
      ...JANUARY,
      income: 5_000_000,
      fixedTotal: 1_900_000,
      ...budget,
    });
    const flexible = await createCategory(ds, owner.id, {
      kind: CategoryKind.FLEXIBLE,
    });
    const spend = (amount: number, occurredOn: string) =>
      createTransaction(ds, owner.id, {
        amount,
        occurredOn,
        categoryId: flexible.id,
      });
    return { user: owner, spend };
  };

  beforeAll(async () => {
    app = await createTestApp({ imports: [DailyLimitModule] });
    ds = app.get(DataSource);
    service = app.get(SnapshotService);
  });

  beforeEach(async () => {
    // `generateMissing` memproses semua pengguna: tiap tes mulai dari DB tanpa pengguna.
    await ds.query(`DELETE FROM "users"`);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it('menulis tanggal sebelum hari ini dengan nilai engine (F, U_prev, s saat dibuat)', async () => {
    const { user, spend } = await setup();
    await spend(100_000, '2027-01-02');
    await spend(250_000, '2027-01-03');

    // 2027-01-05 00:05 WIB → tanggal 01..04.
    const result = await service.generateMissing(
      new Date('2027-01-04T17:05:00Z'),
    );

    expect(result).toEqual({ users: 1, created: 4, failed: 0 });
    const rows = await snapshotsOf(user.id);
    expect(rows.map(({ date }) => date)).toEqual([
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
      '2027-01-04',
    ]);
    const engine = dailyLimit({
      F: 3_100_000,
      spentBeforeToday: 100_000,
      spentToday: 250_000,
      daysLeft: 29,
      totalDays: 31,
    });
    expect(rows[2]).toMatchObject({
      date: '2027-01-03',
      daysLeft: 29,
      totalDays: 31,
      flexibleFund: 3_100_000,
      spentBeforeToday: 100_000,
      spent: 250_000,
      plannedLimit: engine.limit,
      carryOver: engine.limit - 250_000,
      initialPlan: engine.initialPlan,
      status: engine.status,
    });
    expect(rows[2]).toMatchObject({
      plannedLimit: 103_448,
      carryOver: -146_552,
      initialPlan: 100_000,
      status: 'red',
    });
    expect(rows[3]).toMatchObject({
      spentBeforeToday: 350_000,
      spent: 0,
      plannedLimit: Math.floor(2_750_000 / 28),
      status: 'green',
    });
  });

  it('idempoten dan tidak pernah menulis ulang: jalan lagi setelah income dan transaksi lampau diubah', async () => {
    const { user, spend } = await setup();
    await spend(100_000, '2027-01-02');
    const now = new Date('2027-01-03T17:05:00Z'); // 2027-01-04 00:05 WIB

    await service.generateMissing(now);
    const first = await snapshotsOf(user.id);
    expect(first).toHaveLength(3);

    expect(await service.generateMissing(now)).toEqual({
      users: 1,
      created: 0,
      failed: 0,
    });
    expect(await snapshotsOf(user.id)).toEqual(first);

    await ds
      .getRepository(Budget)
      .update({ userId: user.id }, { income: 9_000_000 });
    await spend(500_000, '2027-01-02');
    await spend(70_000, '2027-01-03');

    // Hari berikutnya: hanya 2027-01-04 yang baru, dengan keadaan sekarang.
    const next = await service.generateMissing(
      new Date('2027-01-04T17:05:00Z'),
    );
    expect(next).toEqual({ users: 1, created: 1, failed: 0 });
    const after = await snapshotsOf(user.id);
    expect(after.slice(0, 3)).toEqual(first);
    expect(after[3]).toMatchObject({
      date: '2027-01-04',
      flexibleFund: 7_100_000,
      spentBeforeToday: 670_000,
      spent: 0,
    });
  });

  it('menyusul beberapa hari yang terlewat (worker mati) dari tanggal tertua', async () => {
    const { user, spend } = await setup();
    await service.generateMissing(new Date('2027-01-02T17:05:00Z'));
    expect(await datesOf(user.id)).toEqual(['2027-01-01', '2027-01-02']);

    await spend(40_000, '2027-01-06');
    // Worker hidup lagi 2027-01-10 08:00 WIB.
    const result = await service.generateMissing(
      new Date('2027-01-10T01:00:00Z'),
    );

    expect(result).toEqual({ users: 1, created: 7, failed: 0 });
    const rows = await snapshotsOf(user.id);
    expect(rows.map(({ date }) => date)).toEqual(
      Array.from({ length: 9 }, (_, i) => addDays('2027-01-01', i)),
    );
    expect(rows.find(({ date }) => date === '2027-01-06')).toMatchObject({
      spent: 40_000,
      daysLeft: 26,
    });
    expect(rows.find(({ date }) => date === '2027-01-07')).toMatchObject({
      spentBeforeToday: 40_000,
      spent: 0,
    });
  });

  it('melewati tanggal tanpa baris anggaran atau tanpa income; pengguna tanpa anggaran tidak diperiksa', async () => {
    const { user } = await setup();
    await createBudget(ds, {
      userId: user.id,
      periodStart: '2027-03-01',
      periodEnd: '2027-03-31',
      income: 4_000_000,
    });
    // Anggaran Maret tanpa income (periode memuat "hari ini", jadi tanpa salin periode).
    const noIncome = await setup(
      {},
      { periodStart: '2027-03-01', periodEnd: '2027-03-31', income: null },
    );
    await createUser(ds); // tanpa anggaran

    // 2027-03-05 12:00 WIB: Januari (31) + 1..4 Maret; Februari tanpa anggaran.
    const result = await service.generateMissing(
      new Date('2027-03-05T05:00:00Z'),
    );

    expect(result).toEqual({ users: 2, created: 35, failed: 0 });
    const dates = await datesOf(user.id);
    expect(dates).toHaveLength(35);
    expect(dates.filter((date) => date.startsWith('2027-02'))).toEqual([]);
    expect(dates.slice(-4)).toEqual([
      '2027-03-01',
      '2027-03-02',
      '2027-03-03',
      '2027-03-04',
    ]);
    expect(await snapshotsOf(noIncome.user.id)).toEqual([]);

    expect(
      await service.computeFor(ds.manager, user.id, '2027-02-10'),
    ).toBeNull();
    expect(
      await service.computeFor(ds.manager, noIncome.user.id, '2027-03-02'),
    ).toBeNull();
    expect(
      await service.computeFor(ds.manager, user.id, '2027-03-02'),
    ).toMatchObject({
      date: '2027-03-02',
      totalDays: 31,
      daysLeft: 30,
      flexibleFund: 4_000_000,
      plannedLimit: Math.floor(4_000_000 / 30),
    });
  });

  it('batas 00:05 lokal di dua zona waktu (UTC+7 dan UTC−5)', async () => {
    const jakarta = await setup({ timezone: 'Asia/Jakarta' });
    const newYork = await setup({ timezone: 'America/New_York' });
    const lastOf = async (userId: string) => (await datesOf(userId)).at(-1);

    // 2027-01-16 00:04:59 WIB; New York masih 2027-01-15 12:04.
    await service.generateMissing(new Date('2027-01-15T17:04:59Z'));
    expect(await lastOf(jakarta.user.id)).toBe('2027-01-14');
    expect(await lastOf(newYork.user.id)).toBe('2027-01-14');

    // 2027-01-16 00:05:00 WIB.
    await service.generateMissing(new Date('2027-01-15T17:05:00Z'));
    expect(await lastOf(jakarta.user.id)).toBe('2027-01-15');
    expect(await lastOf(newYork.user.id)).toBe('2027-01-14');

    // 2027-01-16 00:04:59 EST (tanggal UTC sudah 16).
    await service.generateMissing(new Date('2027-01-16T05:04:59Z'));
    expect(await lastOf(newYork.user.id)).toBe('2027-01-14');

    // 2027-01-16 00:05:00 EST.
    await service.generateMissing(new Date('2027-01-16T05:05:00Z'));
    expect(await lastOf(newYork.user.id)).toBe('2027-01-15');
    expect(await datesOf(newYork.user.id)).toHaveLength(15);
  });

  it('maks 62 tanggal per pengguna per pemanggilan, sisanya pada pemanggilan berikutnya', async () => {
    const { user } = await setup();
    for (const [periodStart, periodEnd] of [
      ['2027-02-01', '2027-02-28'],
      ['2027-03-01', '2027-03-31'],
    ]) {
      await createBudget(ds, {
        userId: user.id,
        periodStart,
        periodEnd,
        income: 3_000_000,
      });
    }
    // 2027-03-31 12:00 WIB → 89 tanggal (2027-01-01..2027-03-30).
    const now = new Date('2027-03-31T05:00:00Z');

    expect(await service.generateMissing(now)).toMatchObject({ created: 62 });
    let dates = await datesOf(user.id);
    expect(dates[0]).toBe('2027-01-01');
    expect(dates.at(-1)).toBe('2027-03-03');

    expect(await service.generateMissing(now)).toMatchObject({ created: 27 });
    dates = await datesOf(user.id);
    expect(dates).toHaveLength(89);
    expect(dates.at(-1)).toBe('2027-03-30');

    expect(await service.generateMissing(now)).toMatchObject({ created: 0 });
  });

  it('hari ini melewati periodEnd anggaran terakhir → ensureCurrent membuat periode baru (salinan)', async () => {
    // `ensureCurrent` membaca jam proses, jadi `now` di sini = jam nyata.
    const now = new Date();
    const timeZone = 'Asia/Jakarta';
    const today = toLocalDate({ instant: now.toISOString(), timeZone });
    const before = toLocalDate({
      instant: new Date(now.getTime() - 5 * 60_000).toISOString(),
      timeZone,
    });
    const periodStart = addDays(today, -30);
    const { user } = await setup(
      { timezone: timeZone },
      { periodStart, periodEnd: addDays(today, -1), income: 4_200_000 },
    );

    const result = await service.generateMissing(now);

    const budgets = await ds.getRepository(Budget).find({
      where: { userId: user.id },
      order: { periodStart: 'ASC' },
    });
    expect(budgets).toHaveLength(2);
    expect(budgets[1]).toMatchObject({
      periodStart: today,
      income: 4_200_000,
      fixedTotal: 1_900_000,
    });
    // Semua tanggal periode lama sebelum `before` (30, atau 29 bila 00:00–00:05 WIB).
    const expected = before === today ? 30 : 29;
    expect(result).toEqual({ users: 1, created: expected, failed: 0 });
    const dates = await datesOf(user.id);
    expect(dates[0]).toBe(periodStart);
    expect(dates.at(-1)).toBe(addDays(before, -1));

    expect(await service.generateMissing(now)).toEqual({
      users: 1,
      created: 0,
      failed: 0,
    });
    expect(await ds.getRepository(Budget).countBy({ userId: user.id })).toBe(2);
  });

  describe('hari dilacak (trackingStartOn, kontrak S4 §7)', () => {
    it('hanya tanggal ≥ trackingStartOn; snapshot lama di bawah batas tidak disentuh', async () => {
      const { user } = await setup();
      // Snapshot 01-01 sudah ada (mis. pengisian mundur S3, D-47), lalu batas dipindah ke 01-03.
      await service.generateMissing(new Date('2027-01-01T17:05:00Z'));
      const [old] = await snapshotsOf(user.id);
      expect(old.date).toBe('2027-01-01');
      await ds
        .getRepository(User)
        .update({ id: user.id }, { trackingStartOn: '2027-01-03' });

      // 2027-01-05 00:05 WIB → kandidat 01-02..01-04, hanya 01-03 dan 01-04 yang dilacak.
      expect(
        await service.generateMissing(new Date('2027-01-04T17:05:00Z')),
      ).toEqual({ users: 1, created: 2, failed: 0 });
      const rows = await snapshotsOf(user.id);
      expect(rows.map(({ date }) => date)).toEqual([
        '2027-01-01',
        '2027-01-03',
        '2027-01-04',
      ]);
      expect(rows[0]).toEqual(old);
    });

    it('trackingStartOn null → tidak ada snapshot walau anggaran ber-income', async () => {
      const { user } = await setup({ trackingStartOn: null });

      expect(
        await service.generateMissing(new Date('2027-01-04T17:05:00Z')),
      ).toEqual({ users: 1, created: 0, failed: 0 });
      expect(await snapshotsOf(user.id)).toEqual([]);
    });

    it('salinan periode ber-income mengisi trackingStartOn yang null, dan batasnya dipakai di langkah yang sama', async () => {
      // `ensureCurrent` membaca jam proses: "hari ini" = jam nyata. UTC+14 supaya tanggalnya
      // sering berbeda dari UTC.
      const timeZone = 'Pacific/Kiritimati';
      const todayBefore = toLocalDate({
        instant: new Date().toISOString(),
        timeZone,
      });
      const { user } = await setup(
        { timezone: timeZone, trackingStartOn: null },
        {
          periodStart: addDays(todayBefore, -30),
          periodEnd: addDays(todayBefore, -1),
          income: 4_200_000,
        },
      );
      // Dua hari ke depan: tanggal sejak hari ini (≥ batas baru) sudah boleh di-snapshot.
      const now = new Date(Date.now() + 2 * 24 * 60 * 60_000);
      const before = toLocalDate({
        instant: new Date(now.getTime() - 5 * 60_000).toISOString(),
        timeZone,
      });

      const result = await service.generateMissing(now);

      const { trackingStartOn: tracking } = await ds
        .getRepository(User)
        .findOneByOrFail({ id: user.id });
      const todayAfter = toLocalDate({
        instant: new Date().toISOString(),
        timeZone,
      });
      expect([todayBefore, todayAfter]).toContain(tracking);
      const budgets = await ds.getRepository(Budget).find({
        where: { userId: user.id },
        order: { periodStart: 'ASC' },
      });
      expect(budgets).toHaveLength(2);
      expect(budgets[1]).toMatchObject({
        periodStart: todayBefore,
        income: 4_200_000,
      });
      const last = [addDays(before, -1), budgets[1].periodEnd].sort()[0];
      const expected: string[] = [];
      for (let date = tracking!; date <= last; date = addDays(date, 1)) {
        expected.push(date);
      }
      expect(expected.length).toBeGreaterThan(0);
      expect(await datesOf(user.id)).toEqual(expected);
      expect(result).toEqual({
        users: 1,
        created: expected.length,
        failed: 0,
      });
    });
  });

  it('kegagalan satu pengguna di-rollback, dicatat dengan userId, dan tidak menghentikan lainnya', async () => {
    const ok1 = await setup();
    const broken = await setup();
    // Zona tidak valid (tanpa CHECK di DB): `toLocalDate` melempar sebelum transaksi dibuka.
    const badZone = await setup({ timezone: 'Mars/Olympus_Mons' });
    const ok2 = await setup();

    const original = service.computeFor.bind(service);
    let brokenCalls = 0;
    jest
      .spyOn(service, 'computeFor')
      .mockImplementation(async (manager, userId, date) => {
        // Gagal di tanggal kedua: tanggal pertama sudah dihitung di transaksi yang sama.
        if (userId === broken.user.id && ++brokenCalls === 2) {
          throw new Error('gagal disengaja');
        }
        return original(manager, userId, date);
      });
    const logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    const result = await service.generateMissing(
      new Date('2027-01-04T17:05:00Z'),
    );

    expect(result).toEqual({ users: 4, created: 8, failed: 2 });
    expect(await datesOf(ok1.user.id)).toHaveLength(4);
    expect(await datesOf(ok2.user.id)).toHaveLength(4);
    expect(await snapshotsOf(broken.user.id)).toEqual([]);
    expect(await snapshotsOf(badZone.user.id)).toEqual([]);
    const messages = logged.mock.calls.map(([message]) => String(message));
    expect(messages).toHaveLength(2);
    expect(messages.some((m) => m.includes(broken.user.id))).toBe(true);
    expect(messages.some((m) => m.includes(badZone.user.id))).toBe(true);

    // Pemanggilan berikutnya menyusul pengguna yang tadi gagal (bila penyebabnya hilang).
    jest.restoreAllMocks();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    expect(
      await service.generateMissing(new Date('2027-01-04T17:05:00Z')),
    ).toEqual({ users: 4, created: 4, failed: 1 });
    expect(await datesOf(broken.user.id)).toHaveLength(4);
  });
});
