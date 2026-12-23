import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { AdviceModule } from 'src/modules/advice/advice.module';
import { AdviceService } from 'src/modules/advice/advice.service';
import { AdviceLog } from 'src/modules/advice/entities/advice-log.entity';
import { AdviceFeedback } from 'src/modules/advice/enums/advice-feedback.enum';
import { AdviceRuleCode } from 'src/modules/advice/enums/advice-rule-code.enum';
import { ADVICE_PRIORITY } from 'src/modules/advice/rules';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { DailyLimitStatus } from 'src/modules/daily-limit/enums/daily-limit-status.enum';
import { SnapshotService } from 'src/modules/daily-limit/snapshot.service';
import { RecurringRule } from 'src/modules/recurring/entities/recurring-rule.entity';
import { RecurringFrequency } from 'src/modules/recurring/enums/recurring-frequency.enum';
import { RecurringRuleType } from 'src/modules/recurring/enums/recurring-rule-type.enum';
import { RecurringModule } from 'src/modules/recurring/recurring.module';
import { RecurringService } from 'src/modules/recurring/recurring.service';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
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
  createFixedItem,
} from './utils/planning-factories';
import {
  createDailySnapshot,
  createRecurringRule,
} from './utils/sprint3-factories';
import { createAdviceLog } from './utils/sprint4-factories';

/**
 * Mesin saran F09 (kontrak S4 §4, §4.1, D-58). Worker dipanggil dengan `now` yang disuntik; jam
 * proses hanya dibekukan untuk endpoint (`GET /advice` membaca "hari ini" dari jam proses).
 * Periode uji Januari 2027 (31 hari), P 5.000.000, T 1.900.000 → F 3.100.000; tanpa belanja,
 * limit hari ke-2 = ⌊3.100.000 / 30⌋ = 103.333.
 */
const JANUARY = { periodStart: '2027-01-01', periodEnd: '2027-01-31' };
/** Jam proses endpoint: 2027-01-15 12:00 WIB. */
const NOW = new Date('2027-01-15T05:00:00Z');
const TODAY = '2027-01-15';

/** Instan dari waktu dinding WIB (Asia/Jakarta, zona default pengguna). */
const wib = (local: string) => new Date(`${local}+07:00`);

interface AdviceBody {
  id: string;
  ruleCode: string;
  message: string;
  amount: number | null;
  shownOn: string;
  feedback: string | null;
}

interface ErrorBody {
  errors: { code: string; attr: string | null }[];
}

describe('Saran F09 (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;
  let service: AdviceService;
  let snapshots: SnapshotService;
  let recurring: RecurringService;

  const authOf = (user: User) =>
    `Bearer ${signAccessToken({ id: user.id, email: user.email })}`;

  const adviceOf = (userId: string) =>
    ds.getRepository(AdviceLog).find({
      where: { userId },
      order: { shownOn: 'ASC', createdAt: 'ASC', ruleCode: 'ASC' },
    });

  /** `[shownOn, ruleCode]` urut tanggal lalu prioritas (saran satu evaluasi ber-`createdAt` sama). */
  const codesOf = async (userId: string) =>
    (await adviceOf(userId))
      .sort(
        (a, b) =>
          a.shownOn.localeCompare(b.shownOn) ||
          ADVICE_PRIORITY.indexOf(a.ruleCode) -
            ADVICE_PRIORITY.indexOf(b.ruleCode),
      )
      .map(({ shownOn, ruleCode }) => [shownOn, ruleCode]);

  /** Pengguna dengan anggaran Januari (F 3.100.000), dilacak sejak 2027-01-01, kategori `makan`. */
  const setup = async (user: DeepPartial<User> = {}) => {
    const owner = await createUser(ds, {
      trackingStartOn: '2027-01-01',
      ...user,
    });
    const budget = await createBudget(ds, {
      userId: owner.id,
      ...JANUARY,
      income: 5_000_000,
      fixedTotal: 1_900_000,
    });
    const makan = await createCategory(ds, owner.id, {
      name: 'makan',
      kind: CategoryKind.FLEXIBLE,
    });
    const account = await createAccount(ds, owner.id);
    const spend = (
      amount: number,
      occurredOn: string,
      overrides: { categoryId?: string; deletedAt?: Date } = {},
    ) =>
      createTransaction(ds, owner.id, {
        amount,
        occurredOn,
        categoryId: makan.id,
        accountId: account.id,
        ...overrides,
      });
    return { user: owner, budget, makan, account, spend };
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
    app = await createTestApp({ imports: [AdviceModule, RecurringModule] });
    http = app.getHttpServer();
    ds = app.get(DataSource);
    service = app.get(AdviceService);
    snapshots = app.get(SnapshotService);
    recurring = app.get(RecurringService);
  });

  beforeEach(async () => {
    // `evaluate` memproses semua pengguna: tiap tes mulai dari DB tanpa pengguna.
    await ds.query(`DELETE FROM "users"`);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.setSystemTime(NOW);
  });

  afterAll(async () => {
    await app.close();
    jest.useRealTimers();
  });

  // ── Jadwal ───────────────────────────────────────────────────────────────────

  it('slot pagi mulai 00:10 lokal, R02 hanya mulai 18:00 lokal; tiap slot sekali per hari', async () => {
    const { user } = await setup();

    expect(await service.evaluate(wib('2027-01-02T00:05:00'))).toEqual({
      users: 0,
      created: 0,
      failed: 0,
    });
    expect(await service.evaluate(wib('2027-01-02T00:10:00'))).toEqual({
      users: 1,
      created: 0,
      failed: 0,
    });
    expect(await service.evaluate(wib('2027-01-02T17:55:00'))).toEqual({
      users: 0,
      created: 0,
      failed: 0,
    });
    expect(await adviceOf(user.id)).toEqual([]);

    expect(await service.evaluate(wib('2027-01-02T18:00:00'))).toEqual({
      users: 1,
      created: 1,
      failed: 0,
    });
    expect(await adviceOf(user.id)).toEqual([
      expect.objectContaining({
        ruleCode: AdviceRuleCode.R02,
        message: 'Sisa Rp 103.333 hari ini bisa ditabung atau dibawa ke besok.',
        amount: 103_333,
        shownOn: '2027-01-02',
        feedback: null,
      }),
    ]);
    expect(await service.evaluate(wib('2027-01-02T18:05:00'))).toEqual({
      users: 0,
      created: 0,
      failed: 0,
    });
  });

  it('evaluasi berulang (termasuk setelah restart proses) tidak menggandakan saran', async () => {
    const { user } = await setup();
    const at = wib('2027-01-02T18:00:00');

    expect((await service.evaluate(at)).created).toBe(1);
    // Instans baru = penanda slot kosong, seperti proses yang baru dimulai ulang.
    const restarted = new AdviceService(ds, snapshots);
    expect(await restarted.evaluate(at)).toEqual({
      users: 1,
      created: 0,
      failed: 0,
    });
    expect(await restarted.evaluate(wib('2027-01-02T18:05:00'))).toEqual({
      users: 0,
      created: 0,
      failed: 0,
    });
    expect(await codesOf(user.id)).toEqual([
      ['2027-01-02', AdviceRuleCode.R02],
    ]);
  });

  it('hanya pengguna dengan income pada anggaran yang memuat hari ini', async () => {
    const noIncome = await createUser(ds);
    await createBudget(ds, { userId: noIncome.id, ...JANUARY, income: null });
    const pastOnly = await createUser(ds);
    await createBudget(ds, {
      userId: pastOnly.id,
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      income: 5_000_000,
    });

    expect(await service.evaluate(wib('2027-01-02T18:00:00'))).toEqual({
      users: 0,
      created: 0,
      failed: 0,
    });
  });

  // ── Aturan dari data nyata ───────────────────────────────────────────────────

  it('R01: tiga hari merah ≥ trackingStartOn → kategori terboros minggu ini', async () => {
    /** Data sama untuk tiga pengguna; hanya status snapshot dan `trackingStartOn` yang beda. */
    const seed = async (
      user: DeepPartial<User>,
      statuses: DailyLimitStatus[],
    ) => {
      const ctx = await setup(user);
      const transport = await createCategory(ds, ctx.user.id, {
        name: 'transport',
        kind: CategoryKind.FLEXIBLE,
      });
      // makan: H-7..H-1 = 300.000, H-14..H-8 = 200.000 → naik 50%.
      await ctx.spend(100_000, '2027-01-13');
      await ctx.spend(200_000, '2027-01-19');
      await ctx.spend(50_000, '2027-01-06');
      await ctx.spend(150_000, '2027-01-12');
      // Di luar jendela (H-15 dan hari ini) serta terhapus: tidak dihitung.
      await ctx.spend(100_000, '2027-01-05');
      await ctx.spend(100_000, '2027-01-20');
      await ctx.spend(900_000, '2027-01-15', { deletedAt: new Date() });
      // transport: belanja minggu ini lebih kecil dari makan.
      await ctx.spend(250_000, '2027-01-14', { categoryId: transport.id });
      await ctx.spend(10_000, '2027-01-08', { categoryId: transport.id });
      for (const [i, status] of statuses.entries()) {
        await createDailySnapshot(ds, {
          userId: ctx.user.id,
          date: `2027-01-${17 + i}`,
          status,
        });
      }
      return ctx.user;
    };
    const red = [
      DailyLimitStatus.RED,
      DailyLimitStatus.RED,
      DailyLimitStatus.RED,
    ];
    const streak = await seed({}, red);
    const broken = await seed({}, [
      DailyLimitStatus.RED,
      DailyLimitStatus.YELLOW,
      DailyLimitStatus.RED,
    ]);
    const untracked = await seed({ trackingStartOn: '2027-01-18' }, red);

    expect(await service.evaluate(wib('2027-01-20T00:10:00'))).toEqual({
      users: 3,
      created: 1,
      failed: 0,
    });
    expect(await adviceOf(streak.id)).toEqual([
      expect.objectContaining({
        ruleCode: AdviceRuleCode.R01,
        message:
          'Pengeluaran makan naik 50% minggu ini. Batasi sekitar Rp 200.000 sampai akhir pekan.',
        amount: 200_000,
        shownOn: '2027-01-20',
      }),
    ]);
    expect(await adviceOf(broken.id)).toEqual([]);
    expect(await adviceOf(untracked.id)).toEqual([]);
  });

  it('R03: proyeksi melebihi F mulai hari berjalan ke-3', async () => {
    const { user, spend } = await setup();
    await spend(400_000, '2027-01-01');

    expect((await service.evaluate(wib('2027-01-02T00:10:00'))).created).toBe(
      0,
    );
    expect((await service.evaluate(wib('2027-01-03T00:10:00'))).created).toBe(
      1,
    );
    // P − F = 400.000 · 31 / 3 − 3.100.000 = 1.033.333,3 → 1.033.334; / 29 hari → 35.633.
    expect(await adviceOf(user.id)).toEqual([
      expect.objectContaining({
        ruleCode: AdviceRuleCode.R03,
        message:
          'Dengan laju sekarang tabungan kurang Rp 1.033.334. Kurangi Rp 35.633 per hari.',
        amount: 1_033_334,
        shownOn: '2027-01-03',
      }),
    ]);
  });

  it('R04: tagihan tetap ≤ 5 hari dari aturan berulang dan butir tetap, tanpa hitung ganda', async () => {
    const { user, budget, makan, account } = await setup();
    const fixed = (name: string) =>
      createCategory(ds, user.id, { name, kind: CategoryKind.FIXED });
    const sewa = await fixed('sewa');
    const internet = await fixed('internet');
    const listrik = await fixed('listrik');
    const rule = (overrides: Parameters<typeof createRecurringRule>[1]) =>
      createRecurringRule(ds, { accountId: account.id, ...overrides });
    const monthly = (dayOfMonth: number) => ({
      frequency: RecurringFrequency.MONTHLY,
      dayOfMonth,
      nextRunOn: '2027-01-31',
    });

    // Sama dengan butir tetap "Sewa kos" (tanggal dan nama ternormalisasi sama) → sekali.
    await rule({
      userId: user.id,
      name: 'sewa  KOS',
      categoryId: sewa.id,
      amount: 1_500_000,
      ...monthly(31),
    });
    await rule({
      userId: user.id,
      name: 'Internet',
      categoryId: internet.id,
      amount: 300_000,
      ...monthly(2),
    }); // 2027-02-02 = hari ini + 5
    await rule({
      userId: user.id,
      name: 'Listrik',
      categoryId: listrik.id,
      amount: 200_000,
      ...monthly(30),
      pausedAt: new Date(),
      nextRunOn: null,
    }); // dijeda
    await rule({ userId: user.id, categoryId: makan.id, amount: 20_000 }); // fleksibel
    await rule({
      userId: user.id,
      type: RecurringRuleType.INCOME,
      categoryId: null,
      amount: 7_000_000,
    });
    const item = (name: string, amount: number, dueDay: number | null) =>
      createFixedItem(ds, {
        userId: user.id,
        budgetId: budget.id,
        name,
        amount,
        dueDay,
        categoryId: sewa.id,
      });
    await item('Sewa kos', 1_500_000, 31);
    await item('Asuransi', 400_000, 3); // 2027-02-03 = hari ini + 6
    await item('Iuran', 50_000, null);

    expect((await service.evaluate(wib('2027-01-28T00:10:00'))).created).toBe(
      1,
    );
    expect(await adviceOf(user.id)).toEqual([
      expect.objectContaining({
        ruleCode: AdviceRuleCode.R04,
        message: 'Siapkan Rp 1.800.000 untuk tagihan 5 hari ke depan.',
        amount: 1_800_000,
        shownOn: '2027-01-28',
      }),
    ]);
  });

  it('R04 pada hari jatuh tempo: tagihan yang sudah dicatat worker berulang tidak disiapkan lagi', async () => {
    const { user, budget, account } = await setup();
    const fixed = (name: string) =>
      createCategory(ds, user.id, { name, kind: CategoryKind.FIXED });
    const sewa = await fixed('sewa');
    const internet = await fixed('internet');
    const air = await fixed('air');
    const rule = await createRecurringRule(ds, {
      userId: user.id,
      accountId: account.id,
      name: 'Sewa kos',
      categoryId: sewa.id,
      amount: 1_500_000,
      frequency: RecurringFrequency.MONTHLY,
      dayOfMonth: 28,
      nextRunOn: '2027-01-28',
    });
    // Belum jatuh tempo: tetap "kemunculan berikutnya".
    await createRecurringRule(ds, {
      userId: user.id,
      accountId: account.id,
      name: 'PDAM',
      categoryId: air.id,
      amount: 100_000,
      frequency: RecurringFrequency.MONTHLY,
      dayOfMonth: 31,
      nextRunOn: '2027-01-31',
    });
    await createFixedItem(ds, {
      userId: user.id,
      budgetId: budget.id,
      name: 'Sewa kos',
      amount: 1_500_000,
      dueDay: 28,
      categoryId: sewa.id,
    });
    await createFixedItem(ds, {
      userId: user.id,
      budgetId: budget.id,
      name: 'Internet',
      amount: 300_000,
      dueDay: 30,
      categoryId: internet.id,
    });

    // Urutan tick: transaksi berulang dulu, lalu evaluasi saran (kontrak S4 §8).
    const now = wib('2027-01-28T00:10:00');
    jest.setSystemTime(now); // writer memeriksa `occurredOn` dengan jam proses
    expect((await recurring.generateDue(now)).created).toBe(1);
    expect(
      await ds.getRepository(RecurringRule).findOneByOrFail({ id: rule.id }),
    ).toMatchObject({
      lastRunOn: '2027-01-28',
      nextRunOn: '2027-02-28',
      lastError: null,
    });
    expect(
      await ds.getRepository(Transaction).countBy({
        userId: user.id,
        occurredOn: '2027-01-28',
        amount: 1_500_000,
      }),
    ).toBe(1);

    expect((await service.evaluate(now)).created).toBe(1);
    expect(await adviceOf(user.id)).toEqual([
      expect.objectContaining({
        ruleCode: AdviceRuleCode.R04,
        message: 'Siapkan Rp 400.000 untuk tagihan 5 hari ke depan.',
        amount: 400_000,
        shownOn: '2027-01-28',
      }),
    ]);
  });

  it('R05: amplop habis dari belanja periode berjalan (tanpa transaksi terhapus)', async () => {
    const { user, budget, makan, spend } = await setup();
    await createAllocation(ds, {
      userId: user.id,
      budgetId: budget.id,
      categoryId: makan.id,
      amount: 200_000,
    });
    await spend(199_999, '2027-01-01');
    await spend(50_000, '2027-01-01', { deletedAt: new Date() });

    expect((await service.evaluate(wib('2027-01-02T00:10:00'))).created).toBe(
      0,
    );
    await spend(1, '2027-01-02');
    expect((await service.evaluate(wib('2027-01-03T00:10:00'))).created).toBe(
      1,
    );
    expect(await adviceOf(user.id)).toEqual([
      expect.objectContaining({
        ruleCode: AdviceRuleCode.R05,
        message:
          'Amplop makan sudah habis: terpakai Rp 200.000 dari jatah Rp 200.000. Pindahkan jatah atau tahan pengeluaran kategori ini.',
        amount: 200_000,
        shownOn: '2027-01-03',
      }),
    ]);
  });

  // ── Pembatas ─────────────────────────────────────────────────────────────────

  it('maks 2 per hari menurut prioritas; sisa aturan menunggu hari berikutnya, R02 hanya sore', async () => {
    const { user, budget, makan, spend } = await setup();
    await createAllocation(ds, {
      userId: user.id,
      budgetId: budget.id,
      categoryId: makan.id,
      amount: 500_000,
    });
    await spend(3_000_000, '2027-01-10'); // R05 dan R03
    await createFixedItem(ds, {
      userId: user.id,
      budgetId: budget.id,
      name: 'Sewa',
      amount: 100_000,
      dueDay: 30,
    }); // R04

    expect((await service.evaluate(wib('2027-01-28T00:10:00'))).created).toBe(
      2,
    );
    // Sore: kuota hari ini penuh, R02 (limit 25.000, s 0) tidak dibuat.
    expect(await service.evaluate(wib('2027-01-28T18:00:00'))).toEqual({
      users: 1,
      created: 0,
      failed: 0,
    });
    expect((await service.evaluate(wib('2027-01-29T00:10:00'))).created).toBe(
      1,
    );
    expect((await service.evaluate(wib('2027-01-29T18:00:00'))).created).toBe(
      1,
    );

    expect(await codesOf(user.id)).toEqual([
      ['2027-01-28', AdviceRuleCode.R05],
      ['2027-01-28', AdviceRuleCode.R03],
      ['2027-01-29', AdviceRuleCode.R04],
      ['2027-01-29', AdviceRuleCode.R02],
    ]);
    // limit 2027-01-29 = ⌊(3.100.000 − 3.000.000) / 3⌋.
    expect(
      (await adviceOf(user.id)).find(
        ({ ruleCode }) => ruleCode === AdviceRuleCode.R02,
      ),
    ).toMatchObject({ amount: 33_333 });
  });

  it('aturan yang sama dijeda 3 hari: hari ke-3 dilewati, hari ke-4 boleh', async () => {
    const { user, budget, makan, spend } = await setup();
    await createAllocation(ds, {
      userId: user.id,
      budgetId: budget.id,
      categoryId: makan.id,
      amount: 100_000,
    });
    await spend(100_000, '2027-01-01');

    for (const day of ['05', '06', '07', '08']) {
      await service.evaluate(wib(`2027-01-${day}T00:10:00`));
    }
    expect(await codesOf(user.id)).toEqual([
      ['2027-01-05', AdviceRuleCode.R05],
      ['2027-01-08', AdviceRuleCode.R05],
    ]);
  });

  // ── Transaksi besar ──────────────────────────────────────────────────────────

  it('transaksi besar (≤ 10 menit, amount · 2 > limit) memicu evaluasi di luar slot', async () => {
    const { user, budget, makan, spend } = await setup();
    await createAllocation(ds, {
      userId: user.id,
      budgetId: budget.id,
      categoryId: makan.id,
      amount: 50_000,
    });
    const touch = (id: string, at: Date) =>
      ds.query(`UPDATE "transactions" SET "updatedAt" = $2 WHERE "id" = $1`, [
        id,
        at,
      ]);

    expect(await service.evaluate(wib('2027-01-02T10:00:00'))).toEqual({
      users: 1,
      created: 0,
      failed: 0,
    });

    // 50.000 · 2 ≤ 103.333: dievaluasi sebagai kandidat, tetapi bukan transaksi besar.
    const small = await spend(50_000, '2027-01-02');
    await touch(small.id, wib('2027-01-02T10:04:00'));
    expect(await service.evaluate(wib('2027-01-02T10:05:00'))).toEqual({
      users: 1,
      created: 0,
      failed: 0,
    });

    // Besar tetapi berubah > 10 menit lalu: tidak memicu.
    const large = await spend(60_000, '2027-01-02');
    await touch(large.id, wib('2027-01-02T09:59:00'));
    expect((await service.evaluate(wib('2027-01-02T10:10:00'))).created).toBe(
      0,
    );

    await touch(large.id, wib('2027-01-02T10:14:00'));
    expect(await service.evaluate(wib('2027-01-02T10:15:00'))).toEqual({
      users: 1,
      created: 1,
      failed: 0,
    });
    expect(await adviceOf(user.id)).toEqual([
      expect.objectContaining({
        ruleCode: AdviceRuleCode.R05,
        amount: 110_000,
        shownOn: '2027-01-02',
      }),
    ]);
  });

  // ── Zona waktu dan isolasi ───────────────────────────────────────────────────

  it('dua zona waktu: slot dan shownOn mengikuti hari lokal masing-masing', async () => {
    const jakarta = (await setup()).user;
    const newYork = (await setup({ timezone: 'America/New_York' })).user;

    // 18:00 WIB 01-02 = 06:00 New York 01-02.
    expect(await service.evaluate(new Date('2027-01-02T11:00:00Z'))).toEqual({
      users: 2,
      created: 1,
      failed: 0,
    });
    // 18:00 New York 01-02 = 06:00 WIB 01-03.
    expect(await service.evaluate(new Date('2027-01-02T23:00:00Z'))).toEqual({
      users: 2,
      created: 1,
      failed: 0,
    });

    expect(await codesOf(jakarta.id)).toEqual([
      ['2027-01-02', AdviceRuleCode.R02],
    ]);
    expect(await codesOf(newYork.id)).toEqual([
      ['2027-01-02', AdviceRuleCode.R02],
    ]);
  });

  it('pengguna yang gagal (zona tak dikenal, error DB) tidak menghentikan yang lain dan diulang', async () => {
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const healthy = (await setup()).user;
    await setup({ timezone: 'Mars/Olympus' });
    const broken = (await setup()).user;
    const compute = snapshots.compute.bind(snapshots);
    jest
      .spyOn(snapshots, 'compute')
      .mockImplementation((userId, ...rest) =>
        userId === broken.id
          ? Promise.reject(new Error('boom'))
          : compute(userId, ...rest),
      );

    expect(await service.evaluate(wib('2027-01-02T18:00:00'))).toEqual({
      users: 3,
      created: 1,
      failed: 2,
    });
    expect(await codesOf(healthy.id)).toEqual([
      ['2027-01-02', AdviceRuleCode.R02],
    ]);
    expect(error).toHaveBeenCalledTimes(2);

    // Yang gagal tidak ditandai selesai: dicoba lagi tick berikutnya.
    expect(await service.evaluate(wib('2027-01-02T18:05:00'))).toEqual({
      users: 2,
      created: 0,
      failed: 2,
    });
  });

  // ── Endpoint ─────────────────────────────────────────────────────────────────

  it('GET /advice: saran hari ini milik pengguna, terbaru dulu (seri: prioritas)', async () => {
    const owner = await createUser(ds);
    const other = await createUser(ds);
    await createAdviceLog(ds, { userId: owner.id, shownOn: '2027-01-14' });
    await createAdviceLog(ds, { userId: other.id, shownOn: TODAY });
    // Satu evaluasi = satu transaksi: dua baris dengan `createdAt` sama.
    const insert = (ruleCode: AdviceRuleCode, createdAt: string) =>
      ds.query(
        `INSERT INTO "advice_log" ("userId", "ruleCode", "message", "amount", "shownOn", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $6)`,
        [owner.id, ruleCode, `Saran ${ruleCode}`, 1_000, TODAY, createdAt],
      );
    await insert(AdviceRuleCode.R02, '2027-01-15T04:00:00Z');
    await insert(AdviceRuleCode.R05, '2027-01-15T04:00:00Z');
    await insert(AdviceRuleCode.R04, '2027-01-14T18:00:00Z');

    const res = await request(http)
      .get('/api/v1/advice')
      .set('Authorization', authOf(owner))
      .expect(200);
    const body = res.body as { data: AdviceBody[] };
    expect(body.data.map(({ ruleCode }) => ruleCode)).toEqual([
      AdviceRuleCode.R05,
      AdviceRuleCode.R02,
      AdviceRuleCode.R04,
    ]);
    expect(body.data[0]).toEqual({
      id: expect.any(String) as unknown,
      ruleCode: AdviceRuleCode.R05,
      message: 'Saran R05',
      amount: 1_000,
      shownOn: TODAY,
      feedback: null,
    });

    await request(http).get('/api/v1/advice').expect(401);
  });

  it('POST /advice/:id/feedback: menimpa umpan balik; milik orang lain 404; validasi 400', async () => {
    const owner = await createUser(ds);
    const other = await createUser(ds);
    const advice = await createAdviceLog(ds, {
      userId: owner.id,
      shownOn: TODAY,
    });
    const send = (user: User, id: string, body: object) =>
      request(http)
        .post(`/api/v1/advice/${id}/feedback`)
        .set('Authorization', authOf(user))
        .send(body);

    const first = await send(owner, advice.id, {
      feedback: AdviceFeedback.HELPFUL,
    }).expect(200);
    expect((first.body as { data: AdviceBody }).data).toEqual({
      id: advice.id,
      ruleCode: advice.ruleCode,
      message: advice.message,
      amount: advice.amount,
      shownOn: TODAY,
      feedback: AdviceFeedback.HELPFUL,
    });
    const second = await send(owner, advice.id, {
      feedback: AdviceFeedback.NOT_HELPFUL,
    }).expect(200);
    expect((second.body as { data: AdviceBody }).data.feedback).toBe(
      AdviceFeedback.NOT_HELPFUL,
    );
    expect(
      await ds.getRepository(AdviceLog).findOneByOrFail({ id: advice.id }),
    ).toMatchObject({ feedback: AdviceFeedback.NOT_HELPFUL, feedbackAt: NOW });

    const foreign = await send(other, advice.id, {
      feedback: AdviceFeedback.HELPFUL,
    }).expect(404);
    expect((foreign.body as ErrorBody).errors).toEqual([
      expect.objectContaining({ code: 'notFound', attr: 'id' }),
    ]);
    await send(owner, randomUUID(), { feedback: 'helpful' }).expect(404);
    expect(
      await ds.getRepository(AdviceLog).findOneByOrFail({ id: advice.id }),
    ).toMatchObject({ feedback: AdviceFeedback.NOT_HELPFUL });

    const invalid = async (id: string, body: object, attr: string) => {
      const res = await send(owner, id, body).expect(400);
      expect(
        (res.body as ErrorBody).errors.map(({ attr: field }) => field),
      ).toContain(attr);
    };
    await invalid(advice.id, { feedback: 'meh' }, 'feedback');
    await invalid(advice.id, { feedback: null }, 'feedback');
    await invalid(advice.id, {}, 'feedback');
    await invalid(
      advice.id,
      { feedback: 'helpful', userId: other.id },
      'userId',
    );
    await invalid('bukan-uuid', { feedback: 'helpful' }, 'id');

    await request(http)
      .post(`/api/v1/advice/${advice.id}/feedback`)
      .send({ feedback: 'helpful' })
      .expect(401);
  });
});
