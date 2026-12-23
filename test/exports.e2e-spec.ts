import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Stream, Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { EnvironmentVariables } from 'src/config/env.validation';
import { AuthModule } from 'src/modules/auth/auth.module';
import { Budget } from 'src/modules/budgets/entities/budget.entity';
import { ExportsModule } from 'src/modules/exports/exports.module';
import { ExportsService } from 'src/modules/exports/exports.service';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
import { TransactionSource } from 'src/modules/transactions/enums/transaction-source.enum';
import { TransactionType } from 'src/modules/transactions/enums/transaction-type.enum';
import { User } from 'src/modules/users/entities/user.entity';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, DeepPartial, QueryRunner } from 'typeorm';
import { PostgresDriver } from 'typeorm/driver/postgres/PostgresDriver';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import {
  createAccount,
  createCategory,
  createTransaction,
  createUser,
} from './utils/factories';
import { createBudget } from './utils/planning-factories';

interface ErrorBody {
  errors: { code: string; detail: string; attr: string | null }[];
}

/** Jam dibekukan: 2027-03-15 12:00 WIB (Asia/Jakarta, zona default pengguna). */
const NOW = new Date('2027-03-15T05:00:00Z');
/** Ambang uji: 5 baris per ekspor, 2 baris per halaman (3 halaman untuk 5 baris). */
const MAX_ROWS = 5;
const PAGE_SIZE = 2;
/** Batas tunggu `drain` per potong yang diperkecil untuk uji klien macet. */
const DRAIN_TIMEOUT_MS = 200;
const HEADER =
  'tanggal,waktu,jenis,sumber,akun,akun_tujuan,kategori,nominal,catatan,id';
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/**
 * Body mentah (Buffer), supaya BOM dan CRLF diperiksa byte demi byte. `Stream` = induk respons
 * superagent (tipe parser `.parse()`).
 */
const rawBody = (
  res: Stream,
  callback: (error: Error | null, body: Buffer) => void,
) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
};

/** Hitungan pool `pg` di balik TypeORM (`PostgresDriver.master` bertipe `any` di d.ts). */
interface PgPoolCounts {
  totalCount: number;
  idleCount: number;
}

const RANGE = { from: '2027-03-01', to: '2027-03-31' };

/**
 * App uji: `AuthModule` mendaftarkan `ThrottlerModule` (global) yang dibutuhkan `AuthThrottle`, sama
 * seperti `AppModule`. Batas serentak memakai bawaan (1 per akun, 3 total).
 */
const createExportsApp = (drainTimeoutMs?: number) =>
  createTestApp({
    imports: [
      AuthModule,
      ExportsModule.withLimits({
        maxRows: MAX_ROWS,
        pageSize: PAGE_SIZE,
        ...(drainTimeoutMs === undefined ? {} : { drainTimeoutMs }),
      }),
    ],
  });

describe('Ekspor CSV F10-6 (e2e)', () => {
  // Diganti app kedua di blok "batas serentak" (batas `drain` bawaan 30 detik).
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;

  const authOf = (user: User) =>
    `Bearer ${signAccessToken({ id: user.id, email: user.email })}`;

  const getCsv = (auth: string, query: Record<string, string> = {}) =>
    request(http)
      .get('/api/v1/exports/transactions.csv')
      .query(query)
      .set('Authorization', auth)
      .buffer(true)
      .parse(rawBody);

  /** 200 + BOM + judul; mengembalikan baris data (tanpa judul) yang dipisah CRLF. */
  const csvLines = (res: request.Response): string[] => {
    expect(res.status).toBe(200);
    const body = res.body as Buffer;
    expect(body.subarray(0, 3)).toEqual(BOM);
    const text = body.subarray(3).toString('utf8');
    expect(text.endsWith('\r\n')).toBe(true);
    const [header, ...rows] = text.slice(0, -2).split('\r\n');
    expect(header).toBe(HEADER);
    return rows;
  };

  const idsOf = (rows: string[]) => rows.map((row) => row.split(',').at(-1));

  const errorsOf = (res: request.Response) =>
    (JSON.parse((res.body as Buffer).toString('utf8')) as ErrorBody).errors;

  /** 429 `tooManyRequests` JSON, tanpa header CSV; `Retry-After` hanya dari throttle. */
  const expectTooMany = (
    res: request.Response,
    { retryAfter }: { retryAfter: boolean },
  ) => {
    expect(res.status).toBe(429);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['content-disposition']).toBeUndefined();
    expect(errorsOf(res)).toEqual([
      {
        code: 'tooManyRequests',
        detail: expect.any(String) as unknown,
        attr: null,
      },
    ]);
    if (retryAfter) {
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    } else {
      expect(res.headers['retry-after']).toBeUndefined();
    }
  };

  /** Slot akun ini bebas: ekspor satu hari langsung 200 (bukan 429). */
  const expectSlotFree = async (auth: string) => {
    csvLines(await getCsv(auth, { from: '2027-03-01', to: '2027-03-01' }));
  };

  const expectError = (
    res: request.Response,
    code: string,
    attr: string | null = null,
  ) => {
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(errorsOf(res)).toEqual([
      { code, detail: expect.any(String) as unknown, attr },
    ]);
  };

  const setupUser = async (user: DeepPartial<User> = {}) => {
    const owner = await createUser(ds, user);
    const account = await createAccount(ds, owner.id, { name: 'Dompet' });
    const category = await createCategory(ds, owner.id, { name: 'Makan' });
    const spend = (
      occurredOn: string,
      overrides: DeepPartial<Transaction> = {},
    ) =>
      createTransaction(ds, owner.id, {
        amount: 10_000,
        occurredOn,
        occurredAt: new Date(`${occurredOn}T03:00:00.000Z`),
        accountId: account.id,
        categoryId: category.id,
        ...overrides,
      });
    return { user: owner, auth: authOf(owner), account, spend };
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
    app = await createExportsApp(DRAIN_TIMEOUT_MS);
    http = app.getHttpServer();
    ds = app.get(DataSource);
  });

  const resetThrottle = () =>
    app.get<ThrottlerStorageService>(ThrottlerStorage).onApplicationShutdown();

  // Semua request supertest berasal dari satu IP: kosongkan hitungan throttle per tes.
  beforeEach(resetThrottle);

  afterAll(async () => {
    await app.close();
    jest.useRealTimers();
  });

  it('header respons, BOM, kolom, urutan, transfer + akun tujuan, sumber berulang/penyesuaian, escape dan perlindungan rumus', async () => {
    const { user, auth, account, spend } = await setupUser();
    const bank = await createAccount(ds, user.id, { name: '-Bank, "Utama"' });
    const subs = await createCategory(ds, user.id, { name: '@Langganan' });

    const expense = await spend('2027-03-01', {
      amount: 25_000,
      occurredAt: new Date('2027-03-01T02:00:00.000Z'),
      note: '=SUM(A1:A9)',
    });
    const recurring = await spend('2027-03-02', {
      amount: 50_000,
      occurredAt: new Date('2027-03-02T10:30:15.250Z'),
      source: TransactionSource.RECURRING,
      categoryId: subs.id,
    });
    const transfer = await createTransaction(ds, user.id, {
      type: TransactionType.TRANSFER,
      amount: 1_000_000,
      occurredOn: '2027-03-02',
      occurredAt: new Date('2027-03-02T01:00:00.000Z'),
      accountId: account.id,
      toAccountId: bank.id,
      note: 'tabungan\nbulanan',
    });
    const adjustment = await createTransaction(ds, user.id, {
      type: TransactionType.INCOME,
      source: TransactionSource.ADJUSTMENT,
      amount: 7_000,
      occurredOn: '2027-03-03',
      occurredAt: new Date('2027-03-03T16:59:59.999Z'),
      accountId: bank.id,
      categoryId: null,
      note: 'koreksi "saldo"',
    });
    // Tidak diekspor: terhapus, dan di luar rentang (kedua sisi).
    await spend('2027-03-02', { deletedAt: new Date('2027-03-02T05:00:00Z') });
    await spend('2027-02-28');
    await spend('2027-03-04');

    const res = await getCsv(auth, { from: '2027-03-01', to: '2027-03-03' });

    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="transaksi-2027-03-01-2027-03-03.csv"',
    );
    expect(res.headers['cache-control']).toBe('no-store');
    // Satu baris catatan berisi baris baru dikutip, jadi dipisah per CRLF tetap per transaksi.
    expect(csvLines(res)).toEqual([
      `2027-03-01,2027-03-01T09:00:00.000+07:00,pengeluaran,manual,Dompet,,Makan,25000,'=SUM(A1:A9),${expense.id}`,
      `2027-03-02,2027-03-02T08:00:00.000+07:00,transfer,manual,Dompet,"'-Bank, ""Utama""",,1000000,"tabungan\nbulanan",${transfer.id}`,
      `2027-03-02,2027-03-02T17:30:15.250+07:00,pengeluaran,berulang,Dompet,,'@Langganan,50000,,${recurring.id}`,
      `2027-03-03,2027-03-03T23:59:59.999+07:00,pemasukan,penyesuaian,"'-Bank, ""Utama""",,,7000,"koreksi ""saldo""",${adjustment.id}`,
    ]);
  });

  it('waktu memakai offset zona pengguna', async () => {
    const { auth, spend } = await setupUser({ timezone: 'Asia/Makassar' });
    const row = await spend('2027-03-01', {
      occurredAt: new Date('2027-03-01T02:00:00.000Z'),
    });

    expect(
      csvLines(await getCsv(auth, { from: '2027-03-01', to: '2027-03-01' })),
    ).toEqual([
      `2027-03-01,2027-03-01T10:00:00.000+08:00,pengeluaran,manual,Dompet,,Makan,10000,,${row.id}`,
    ]);
  });

  it('lebih dari satu halaman: urut occurredOn, occurredAt (mikrodetik), id tanpa duplikat atau baris hilang', async () => {
    const { auth, spend } = await setupUser();
    // Dua baris berbeda hanya di mikrodetik `occurredAt` tepat di batas halaman 1/2, dan dua
    // baris dengan `occurredAt` sama (urut id) di batas halaman 2/3.
    const ids = [
      '00000000-0000-4000-8000-00000000000a',
      '00000000-0000-4000-8000-000000000009',
      '00000000-0000-4000-8000-000000000003',
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
    ];
    const micros = [
      ['2027-03-01', '2027-03-01T03:00:00.000000Z'],
      ['2027-03-02', '2027-03-02T03:00:00.000100Z'],
      ['2027-03-02', '2027-03-02T03:00:00.000200Z'],
      ['2027-03-03', '2027-03-03T03:00:00.000000Z'],
      ['2027-03-03', '2027-03-03T03:00:00.000000Z'],
    ];
    // Disisipkan acak supaya urutan tidak mengikuti urutan sisip.
    for (const index of [3, 0, 4, 2, 1]) {
      await spend(micros[index][0], { id: ids[index] });
      await ds.query(
        `UPDATE "transactions" SET "occurredAt" = $1::timestamptz WHERE "id" = $2`,
        [micros[index][1], ids[index]],
      );
    }

    const rows = csvLines(
      await getCsv(auth, { from: '2027-03-01', to: '2027-03-31' }),
    );
    expect(idsOf(rows)).toEqual(ids);
  });

  it(`ambang ${MAX_ROWS} baris: tepat ambang 200 (baris terhapus tidak dihitung), lebih → 400 exportTooLarge sebelum header CSV`, async () => {
    const { auth, spend } = await setupUser();
    for (let day = 1; day <= MAX_ROWS; day += 1) {
      await spend(`2027-03-0${day}`);
    }
    await spend('2027-03-06', { deletedAt: new Date('2027-03-07T00:00:00Z') });
    const range = { from: '2027-03-01', to: '2027-03-31' };

    expect(csvLines(await getCsv(auth, range))).toHaveLength(MAX_ROWS);

    await spend('2027-03-06');
    const res = await getCsv(auth, range);
    expectError(res, 'exportTooLarge');
    expect(res.headers['content-disposition']).toBeUndefined();
    // Slot serentak ikut lepas setelah `exportTooLarge`.
    await expectSlotFree(auth);
  });

  it('koneksi DB dikembalikan ke pool setelah ditolak maupun berhasil (lebih banyak dari ukuran pool)', async () => {
    const { auth, spend } = await setupUser();
    for (let day = 1; day <= MAX_ROWS + 1; day += 1) {
      await spend(`2027-03-0${day}`);
    }
    const range = { from: '2027-03-01', to: '2027-03-31' };
    // Hitungan throttle dikosongkan per permintaan: yang diuji di sini pool, bukan throttle.
    for (let attempt = 0; attempt < 12; attempt += 1) {
      resetThrottle();
      expectError(await getCsv(auth, range), 'exportTooLarge');
    }
    for (let attempt = 0; attempt < 12; attempt += 1) {
      resetThrottle();
      expect(
        csvLines(await getCsv(auth, { from: '2027-03-01', to: '2027-03-02' })),
      ).toHaveLength(2);
    }
  });

  describe('rentang', () => {
    it('366 hari inklusif diterima, 367 → 400 dateRangeInvalid (attr to)', async () => {
      const { auth, spend } = await setupUser();
      await spend('2027-01-01');
      await spend('2028-01-01');
      await spend('2028-01-02');

      expect(
        csvLines(await getCsv(auth, { from: '2027-01-01', to: '2028-01-01' })),
      ).toHaveLength(2);
      expectError(
        await getCsv(auth, { from: '2027-01-01', to: '2028-01-02' }),
        'dateRangeInvalid',
        'to',
      );
    });

    it('rentang melewati 29 Februari: 366 hari tetap diterima', async () => {
      const { auth } = await setupUser();
      expect(
        csvLines(await getCsv(auth, { from: '2028-01-01', to: '2028-12-31' })),
      ).toEqual([]);
      expectError(
        await getCsv(auth, { from: '2027-12-31', to: '2028-12-31' }),
        'dateRangeInvalid',
        'to',
      );
    });

    it('to < from → 400 dateRangeInvalid; satu hari (from = to) diterima', async () => {
      const { auth, spend } = await setupUser();
      await spend('2027-03-10');

      expectError(
        await getCsv(auth, { from: '2027-03-10', to: '2027-03-09' }),
        'dateRangeInvalid',
        'to',
      );
      expect(
        csvLines(await getCsv(auth, { from: '2027-03-10', to: '2027-03-10' })),
      ).toHaveLength(1);
    });

    it.each([
      [{ from: '2027-02-30', to: '2027-03-01' }, 'from'],
      [{ from: '2027-03-01', to: '2027-3-5' }, 'to'],
      [{ from: 'kemarin', to: '2027-03-01' }, 'from'],
    ])('tanggal tidak valid %j → 400 validasi', async (query, attr) => {
      const { auth } = await setupUser();
      const res = await getCsv(auth, query);
      expect(res.status).toBe(400);
      expect(
        (JSON.parse((res.body as Buffer).toString('utf8')) as ErrorBody)
          .errors[0].attr,
      ).toBe(attr);
    });

    it('default = periode anggaran yang memuat hari ini; tidak membuat anggaran', async () => {
      const { user, auth, spend } = await setupUser();
      await createBudget(ds, {
        userId: user.id,
        periodStart: '2027-03-05',
        periodEnd: '2027-04-03',
        income: 5_000_000,
      });
      await spend('2027-03-04');
      const inside = await spend('2027-03-05');

      const res = await getCsv(auth);
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="transaksi-2027-03-05-2027-04-03.csv"',
      );
      expect(idsOf(csvLines(res))).toEqual([inside.id]);
    });

    it('default tanpa anggaran berjalan = periode alami dari periodStartDay; anggaran tidak dibuat', async () => {
      const { user, auth, spend } = await setupUser({ periodStartDay: 25 });
      await createBudget(ds, {
        userId: user.id,
        periodStart: '2027-01-25',
        periodEnd: '2027-02-24',
        income: 5_000_000,
      });
      await spend('2027-02-24');
      const inside = await spend('2027-02-25');

      const res = await getCsv(auth);
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="transaksi-2027-02-25-2027-03-24.csv"',
      );
      expect(idsOf(csvLines(res))).toEqual([inside.id]);
      expect(await ds.getRepository(Budget).countBy({ userId: user.id })).toBe(
        1,
      );
    });

    it('hanya from diisi: to mengikuti akhir periode berjalan', async () => {
      const { auth } = await setupUser();
      const res = await getCsv(auth, { from: '2027-03-10' });
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="transaksi-2027-03-10-2027-03-31.csv"',
      );
    });
  });

  it('isolasi: transaksi pengguna lain tidak pernah diekspor', async () => {
    const owner = await setupUser();
    const mine = await owner.spend('2027-03-01');
    const other = await setupUser();
    await other.spend('2027-03-01', { note: 'rahasia' });
    await other.spend('2027-03-02');

    const rows = csvLines(
      await getCsv(owner.auth, { from: '2027-03-01', to: '2027-03-31' }),
    );
    expect(idsOf(rows)).toEqual([mine.id]);
  });

  it('401 tanpa token', async () => {
    const res = await request(http).get('/api/v1/exports/transactions.csv');
    expect(res.status).toBe(401);
  });

  it('throttle per akun dan IP: tanpa token tetap 401 dan tidak dihitung; ke-10 lolos, ke-11 429 + Retry-After', async () => {
    const limit = app
      .get<ConfigService<EnvironmentVariables, true>>(ConfigService)
      .get('THROTTLE_AUTH_LIMIT', { infer: true });
    for (let attempt = 0; attempt <= limit; attempt += 1) {
      const res = await request(http).get('/api/v1/exports/transactions.csv');
      expect(res.status).toBe(401);
    }

    const { auth } = await setupUser();
    for (let attempt = 1; attempt <= limit; attempt += 1) {
      await expectSlotFree(auth);
    }
    expectTooMany(await getCsv(auth, RANGE), { retryAfter: true });
  });

  /**
   * Klien buatan lewat `ExportsService.exportTransactions` (deterministik): `Writable` dengan
   * `highWaterMark` 1, sehingga setiap potong menunggu `drain` sampai `onWrite` memanggil `done`.
   */
  describe('klien lambat, macet, atau putus', () => {
    const activeConnections = () => {
      const pool = (ds.driver as PostgresDriver).master as PgPoolCounts;
      return pool.totalCount - pool.idleCount;
    };

    const sink = (
      onWrite: (index: number, done: () => void, out: Writable) => void,
    ) => {
      const chunks: string[] = [];
      const errors: Error[] = [];
      const out = new Writable({
        highWaterMark: 1,
        decodeStrings: false,
        write(chunk: string, _encoding, callback) {
          chunks.push(chunk);
          onWrite(chunks.length, () => callback(), this);
        },
      });
      out.on('error', (error) => errors.push(error));
      return { out, chunks, errors };
    };

    /**
     * Menjalankan satu ekspor sambil menghitung query halaman pada `QueryRunner`-nya.
     * `patchExportRunner` mengubah hanya runner ekspor (dibuat tanpa mode); runner baca
     * `manager.findOne` memakai mode `slave`.
     */
    const runExport = async (
      userId: string,
      out: Writable,
      patchExportRunner?: (runner: QueryRunner) => void,
    ) => {
      const createRunner = ds.createQueryRunner.bind(ds);
      // Semua runner (termasuk milik `manager.findOne`) diamati; query asli tetap dipanggil.
      const queries: { mock: { calls: unknown[][] } }[] = [];
      const spy = jest
        .spyOn(ds, 'createQueryRunner')
        .mockImplementation((mode) => {
          const runner = createRunner(mode);
          // Patch dulu (memegang `query` asli), lalu spy penghitung memakai mock yang sama.
          if (mode === undefined) patchExportRunner?.(runner);
          queries.push(jest.spyOn(runner, 'query'));
          return runner;
        });
      try {
        await app
          .get(ExportsService)
          .exportTransactions(userId, RANGE, () => out);
      } finally {
        spy.mockRestore();
      }
      return queries
        .flatMap((query) => query.mock.calls)
        .filter(([sql]) => String(sql).includes('"occurredAtKey"')).length;
    };

    const seedRows = async (spend: (on: string) => Promise<unknown>) => {
      for (let day = 1; day <= MAX_ROWS; day += 1) {
        await spend(`2027-03-0${day}`);
      }
    };

    it('klien berhenti membaca → respons diputus setelah batas waktu, halaman berikutnya tidak dibaca, koneksi dan slot kembali', async () => {
      const { user, auth, spend } = await setupUser();
      await seedRows(spend);
      let heldDuringStall = -1;
      const { out, chunks, errors } = sink((index, done) => {
        if (index === 1) return done(); // judul terbaca
        heldDuringStall = activeConnections(); // halaman 1: tidak pernah dibaca klien
      });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      // `Date` dibekukan; `performance` tidak dipalsukan.
      const startedAt = performance.now();
      const pageQueries = await runExport(user.id, out);

      expect(performance.now() - startedAt).toBeGreaterThanOrEqual(
        DRAIN_TIMEOUT_MS - 20,
      );
      expect(heldDuringStall).toBe(1);
      expect(pageQueries).toBe(1);
      expect(chunks).toHaveLength(2);
      expect(out.destroyed).toBe(true);
      expect(out.writableFinished).toBe(false);
      expect(errors).toEqual([]);
      expect(activeConnections()).toBe(0);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).not.toContain(user.id);
      warn.mockRestore();
      await expectSlotFree(auth);
    });

    it('unduhan lambat yang masih bergerak tidak diputus walau total waktunya melebihi batas per potong', async () => {
      const { user, spend } = await setupUser();
      await seedRows(spend);
      const delayMs = DRAIN_TIMEOUT_MS / 2;
      const { out, chunks, errors } = sink((_index, done) => {
        setTimeout(done, delayMs);
      });

      const startedAt = performance.now();
      const pageQueries = await runExport(user.id, out);
      await finished(out);

      // Judul + 3 halaman, masing-masing ditahan `delayMs`.
      expect(performance.now() - startedAt).toBeGreaterThan(DRAIN_TIMEOUT_MS);
      expect(pageQueries).toBe(3);
      const text = chunks.join('');
      expect(text.startsWith(`\uFEFF${HEADER}\r\n`)).toBe(true);
      expect(text.split('\r\n').filter(Boolean)).toHaveLength(1 + MAX_ROWS);
      expect(errors).toEqual([]);
      expect(activeConnections()).toBe(0);
    });

    it('klien putus di tengah unduhan → pembacaan halaman berhenti, koneksi dan slot kembali, tanpa error', async () => {
      const { user, auth, spend } = await setupUser();
      await seedRows(spend);
      const { out, chunks, errors } = sink((index, done, self) => {
        done();
        if (index === 2) self.destroy(); // putus setelah halaman 1 diterima
      });

      const pageQueries = await runExport(user.id, out);

      expect(pageQueries).toBe(1);
      expect(chunks).toHaveLength(2);
      expect(out.writableFinished).toBe(false);
      expect(errors).toEqual([]);
      expect(activeConnections()).toBe(0);
      await expectSlotFree(auth);
    });

    it('selesai normal → slot kembali', async () => {
      const { user, auth, spend } = await setupUser();
      await seedRows(spend);
      const { out } = sink((_index, done) => done());

      expect(await runExport(user.id, out)).toBe(3);
      await finished(out);
      await expectSlotFree(auth);
    });

    it('galat query di tengah unduhan → respons diputus, koneksi dan slot kembali', async () => {
      const { user, auth, spend } = await setupUser();
      await seedRows(spend);
      const { out, chunks, errors } = sink((_index, done) => done());
      const logError = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      const pageQueries = await runExport(user.id, out, (runner) => {
        const query = runner.query.bind(runner);
        let pages = 0;
        jest
          .spyOn(runner, 'query')
          .mockImplementation((sql: string, parameters?: unknown[]) => {
            if (sql.includes('"occurredAtKey"') && ++pages === 2) {
              return Promise.reject(new Error('koneksi DB terputus'));
            }
            return query(sql, parameters);
          });
      });

      expect(pageQueries).toBe(2);
      expect(chunks).toHaveLength(2); // judul + halaman 1
      expect(out.destroyed).toBe(true);
      expect(out.writableFinished).toBe(false);
      expect(errors).toEqual([]);
      expect(logError).toHaveBeenCalledTimes(1);
      logError.mockRestore();
      expect(activeConnections()).toBe(0);
      await expectSlotFree(auth);
    });

    it('connect() gagal → galat diteruskan sebelum header, slot kembali', async () => {
      const { user, auth } = await setupUser();
      const { out, chunks } = sink((_index, done) => done());

      await expect(
        runExport(user.id, out, (runner) => {
          jest
            .spyOn(runner, 'connect')
            .mockRejectedValue(new Error('pool penuh'));
        }),
      ).rejects.toThrow('pool penuh');
      expect(chunks).toEqual([]);
      expect(activeConnections()).toBe(0);
      await expectSlotFree(auth);
    });

    /**
     * App kedua dengan batas `drain` bawaan (30 detik): klien yang sengaja tidak membaca
     * memegang slotnya selama tes, tanpa diputus batas waktu kecil app pertama.
     */
    describe('batas serentak (1 per akun, 3 per proses)', () => {
      let first: { app: NestExpressApplication; http: App; ds: DataSource };

      beforeAll(async () => {
        first = { app, http, ds };
        app = await createExportsApp();
        http = app.getHttpServer();
        ds = app.get(DataSource);
      });

      afterAll(async () => {
        await app.close();
        ({ app, http, ds } = first);
      });

      /**
       * Ekspor yang berjalan dengan klien yang berhenti membaca setelah judul. `stalled` selesai
       * saat halaman 1 sudah ditulis (slot dan koneksi terpegang); `finish()` melanjutkan
       * pembacaan dan menunggu ekspor selesai.
       */
      const holdExport = async (userId: string) => {
        let resume: () => void = () => undefined;
        let markStalled: () => void = () => undefined;
        const stalled = new Promise<void>((resolve) => {
          markStalled = resolve;
        });
        const { out } = sink((index, done) => {
          if (index === 1) return done();
          resume = done;
          markStalled();
        });
        const running = app
          .get(ExportsService)
          .exportTransactions(userId, RANGE, () => out);
        await Promise.race([stalled, running]);
        return {
          finish: async () => {
            resume();
            await running;
            await finished(out);
          },
        };
      };

      /** Pengguna dengan satu transaksi di `RANGE` (satu halaman). */
      const exporter = async () => {
        const actor = await setupUser();
        await actor.spend('2027-03-01');
        return actor;
      };

      it('ekspor kedua akun yang sama → 429 tanpa Retry-After selagi yang pertama berjalan; setelah selesai bisa lagi', async () => {
        const { user, auth } = await exporter();
        const held = await holdExport(user.id);

        expectTooMany(await getCsv(auth, RANGE), { retryAfter: false });
        await expect(
          app
            .get(ExportsService)
            .exportTransactions(
              user.id,
              RANGE,
              () => sink(() => undefined).out,
            ),
        ).rejects.toMatchObject({ status: 429 });
        expect(activeConnections()).toBe(1);

        await held.finish();
        expect(activeConnections()).toBe(0);
        expect(idsOf(csvLines(await getCsv(auth, RANGE)))).toHaveLength(1);
      });

      it('tiga akun berjalan → akun keempat 429; setelah satu selesai, akun keempat berjalan', async () => {
        const actors = await Promise.all([1, 2, 3, 4].map(() => exporter()));
        const held = [];
        for (const { user } of actors.slice(0, 3)) {
          held.push(await holdExport(user.id));
        }
        const fourth = actors[3];

        expectTooMany(await getCsv(fourth.auth, RANGE), {
          retryAfter: false,
        });

        await held[0].finish();
        expect(idsOf(csvLines(await getCsv(fourth.auth, RANGE)))).toHaveLength(
          1,
        );
        await held[1].finish();
        await held[2].finish();
        expect(activeConnections()).toBe(0);
      });

      it('dua permintaan serentak dari satu akun → tepat satu 200, yang lain 429', async () => {
        const { auth } = await exporter();
        // Query halaman ditahan sampai salah satu respons tiba, supaya ekspor pertama pasti
        // masih memegang slot saat permintaan kedua diperiksa.
        let openGate: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
          openGate = resolve;
        });
        const createRunner = ds.createQueryRunner.bind(ds);
        const spy = jest
          .spyOn(ds, 'createQueryRunner')
          .mockImplementation((mode) => {
            const runner = createRunner(mode);
            // Hanya runner ekspor (tanpa mode); runner baca `manager.findOne` tidak disentuh.
            if (mode !== undefined) return runner;
            const query = runner.query.bind(runner);
            jest
              .spyOn(runner, 'query')
              .mockImplementation(
                async (sql: string, parameters?: unknown[]) => {
                  if (sql.includes('"occurredAtKey"')) await gate;
                  return (await query(sql, parameters)) as unknown;
                },
              );
            return runner;
          });

        try {
          const pending = [
            getCsv(auth, RANGE).then((res) => res),
            getCsv(auth, RANGE).then((res) => res),
          ];
          await Promise.race(pending);
          openGate();
          const responses = await Promise.all(pending);

          expect(responses.map(({ status }) => status).sort()).toEqual([
            200, 429,
          ]);
          expectTooMany(
            responses.find(({ status }) => status === 429)!,
            {
              retryAfter: false,
            },
          );
        } finally {
          spy.mockRestore();
        }
        expect(activeConnections()).toBe(0);
      });
    });
  });
});
