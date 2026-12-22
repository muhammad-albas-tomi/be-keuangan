import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Account } from 'src/modules/accounts/entities/account.entity';
import { Categories } from 'src/modules/categories/entities/categories.entity';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { RecurringRule } from 'src/modules/recurring/entities/recurring-rule.entity';
import { RecurringFrequency } from 'src/modules/recurring/enums/recurring-frequency.enum';
import { RecurringRuleType } from 'src/modules/recurring/enums/recurring-rule-type.enum';
import { occurrenceId } from 'src/modules/recurring/occurrence';
import { RecurringModule } from 'src/modules/recurring/recurring.module';
import { RecurringService } from 'src/modules/recurring/recurring.service';
import { SyncModule } from 'src/modules/sync/sync.module';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
import { TransactionSource } from 'src/modules/transactions/enums/transaction-source.enum';
import { TransactionType } from 'src/modules/transactions/enums/transaction-type.enum';
import { TransactionWriter } from 'src/modules/transactions/transaction-writer.service';
import { TransactionsService } from 'src/modules/transactions/transactions.service';
import { User } from 'src/modules/users/entities/user.entity';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, DeepPartial } from 'typeorm';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import { createAccount, createCategory, createUser } from './utils/factories';
import { createRecurringRule } from './utils/sprint3-factories';

interface PulledTransaction {
  id: string;
  clientId: string;
  source: string;
  type: string;
  amount: number;
  occurredOn: string;
  occurredAt: string;
  note: string | null;
}

interface Owner {
  user: User;
  account: Account;
  flexible: Categories;
  fixed: Categories;
}

/**
 * `RecurringService.generateDue` (kontrak S3 §3.1, §7.2). `now` disuntik; jam proses (`Date`)
 * dipalsukan ke `now` yang sama karena writer memeriksa `occurredOn` ≤ hari ini + 1 dengan jam
 * proses. Tabel aturan dikosongkan per tes: `generateDue` memproses semua pengguna.
 */
describe('Worker transaksi berulang F08-2 (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;
  let service: RecurringService;
  let writer: TransactionWriter;

  const run = (iso: string) => {
    const now = new Date(iso);
    jest.setSystemTime(now);
    return service.generateDue(now);
  };

  const newOwner = async (user: DeepPartial<User> = {}): Promise<Owner> => {
    const owner = await createUser(ds, user);
    return {
      user: owner,
      account: await createAccount(ds, owner.id),
      flexible: await createCategory(ds, owner.id, {
        kind: CategoryKind.FLEXIBLE,
      }),
      fixed: await createCategory(ds, owner.id, { kind: CategoryKind.FIXED }),
    };
  };

  const ruleFor = (owner: Owner, over: Partial<RecurringRule> = {}) =>
    createRecurringRule(ds, {
      userId: owner.user.id,
      accountId: owner.account.id,
      categoryId: owner.flexible.id,
      startOn: '2027-01-01',
      ...over,
    });

  const transactionsOf = (userId: string) =>
    ds.getRepository(Transaction).find({
      where: { userId },
      order: { occurredOn: 'ASC' },
    });

  const ruleRow = (id: string) =>
    ds.getRepository(RecurringRule).findOneByOrFail({ id });

  /**
   * Zona yang dikenal ICU Node tetapi tidak oleh tzdata PostgreSQL DB uji (tanpa beda huruf).
   * Bila himpunannya sama, nama yang pasti tidak ada: tidak bisa masuk lewat API, tetapi cukup
   * untuk membuktikan perilaku kueri kandidat.
   */
  const pgUnknownTimeZone = async (): Promise<string> => {
    const rows = await ds.query<{ name: string }[]>(
      'SELECT lower("name") AS "name" FROM pg_timezone_names',
    );
    const known = new Set(rows.map(({ name }) => name));
    return (
      Intl.supportedValuesOf('timeZone').find(
        (zone) => !known.has(zone.toLowerCase()),
      ) ?? 'Etc/Nonexistent'
    );
  };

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
    app = await createTestApp({ imports: [RecurringModule, SyncModule] });
    http = app.getHttpServer();
    ds = app.get(DataSource);
    service = app.get(RecurringService);
    writer = app.get(TransactionWriter, { strict: false });
  });

  beforeEach(async () => {
    await ds.query('DELETE FROM "recurring_rules"');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
    jest.useRealTimers();
  });

  it('bulanan tanggal 31: 31 Jan lalu 28 Feb; field transaksi §3.1; jalan ulang idempoten; muncul di pull sinkron', async () => {
    const owner = await newOwner();
    const rule = await ruleFor(owner, {
      name: 'Sewa kos',
      amount: 1_500_000,
      frequency: RecurringFrequency.MONTHLY,
      dayOfMonth: 31,
      startOn: '2027-01-31',
      nextRunOn: '2027-01-31',
    });

    // 30 Jan 23:59 WIB: belum jatuh tempo.
    expect(await run('2027-01-30T16:59:00Z')).toEqual({
      rules: 0,
      created: 0,
      skipped: 0,
      failed: 0,
      unsupportedTimezone: 0,
    });

    // 31 Jan 00:00 WIB.
    expect(await run('2027-01-30T17:00:00Z')).toEqual({
      rules: 1,
      created: 1,
      skipped: 0,
      failed: 0,
      unsupportedTimezone: 0,
    });
    expect(await ruleRow(rule.id)).toMatchObject({
      nextRunOn: '2027-02-28',
      lastRunOn: '2027-01-31',
      lastError: null,
    });
    const [january] = await transactionsOf(owner.user.id);
    const id = occurrenceId(rule.id, '2027-01-31');
    expect(january).toMatchObject({
      id,
      clientId: id,
      version: 1,
      source: TransactionSource.RECURRING,
      type: TransactionType.EXPENSE,
      accountId: owner.account.id,
      toAccountId: null,
      categoryId: owner.flexible.id,
      amount: 1_500_000,
      occurredOn: '2027-01-31',
      occurredAt: new Date('2027-01-30T17:00:00.000Z'),
      note: 'Sewa kos',
      deletedAt: null,
    });

    // Jalan ulang pada `now` yang sama: tidak ada yang jatuh tempo lagi.
    expect((await run('2027-01-30T18:00:00Z')).rules).toBe(0);
    // Proses ulang kemunculan yang sama (mis. dua pelari): writer `duplicate`, tanpa baris baru.
    await ds
      .getRepository(RecurringRule)
      .update(rule.id, { nextRunOn: '2027-01-31', lastError: 'conflict' });
    expect(await run('2027-01-30T18:00:00Z')).toEqual({
      rules: 1,
      created: 0,
      skipped: 0,
      failed: 0,
      unsupportedTimezone: 0,
    });
    expect(await ruleRow(rule.id)).toMatchObject({
      nextRunOn: '2027-02-28',
      lastError: null,
    });
    expect(await transactionsOf(owner.user.id)).toHaveLength(1);

    // 28 Feb (bukan kabisat) → tanggal 31 dijepit; berikutnya 31 Maret.
    expect((await run('2027-02-27T17:30:00Z')).created).toBe(1);
    expect(await ruleRow(rule.id)).toMatchObject({
      nextRunOn: '2027-03-31',
      lastRunOn: '2027-02-28',
    });

    const pulled = await request(http)
      .get('/api/v1/sync/transactions')
      .set(
        'Authorization',
        `Bearer ${signAccessToken({ id: owner.user.id, email: owner.user.email })}`,
      )
      .expect(200);
    const rows = (pulled.body as { data: PulledTransaction[] }).data;
    expect(
      rows.map(({ source, occurredOn, occurredAt, note, amount }) => ({
        source,
        occurredOn,
        occurredAt,
        note,
        amount,
      })),
    ).toEqual([
      {
        source: 'recurring',
        occurredOn: '2027-01-31',
        occurredAt: '2027-01-31T00:00:00.000+07:00',
        note: 'Sewa kos',
        amount: 1_500_000,
      },
      {
        source: 'recurring',
        occurredOn: '2027-02-28',
        occurredAt: '2027-02-28T00:00:00.000+07:00',
        note: 'Sewa kos',
        amount: 1_500_000,
      },
    ]);
  });

  it('note = rule.note bila ada; income tanpa kategori', async () => {
    const owner = await newOwner();
    await ruleFor(owner, {
      name: 'Gaji',
      note: 'Gaji bulanan kantor',
      type: RecurringRuleType.INCOME,
      categoryId: null,
      nextRunOn: '2027-03-15',
    });
    expect((await run('2027-03-15T05:00:00Z')).created).toBe(1);
    expect(await transactionsOf(owner.user.id)).toEqual([
      expect.objectContaining({
        type: TransactionType.INCOME,
        categoryId: null,
        note: 'Gaji bulanan kantor',
      }),
    ]);
  });

  it('catch-up: worker mati 40 hari → 31 kemunculan terakhir dibuat berurutan, yang lebih tua dilewati', async () => {
    const owner = await newOwner();
    // Hari ini 2027-03-15; hari ini − 40 = 2027-02-03; hari ini − 31 = 2027-02-12.
    const rule = await ruleFor(owner, { nextRunOn: '2027-02-03' });

    expect(await run('2027-03-15T05:00:00Z')).toEqual({
      rules: 1,
      created: 31,
      skipped: 9,
      failed: 0,
      unsupportedTimezone: 0,
    });
    const dates = (await transactionsOf(owner.user.id)).map(
      ({ occurredOn }) => occurredOn,
    );
    expect(dates).toHaveLength(31);
    expect(dates[0]).toBe('2027-02-12');
    expect(dates[30]).toBe('2027-03-14');
    expect(await ruleRow(rule.id)).toMatchObject({
      nextRunOn: '2027-03-15',
      lastRunOn: '2027-03-14',
    });

    // Sisa (hari ini) pada pemanggilan berikutnya, lalu tidak ada lagi.
    expect(await run('2027-03-15T05:05:00Z')).toEqual({
      rules: 1,
      created: 1,
      skipped: 0,
      failed: 0,
      unsupportedTimezone: 0,
    });
    expect((await ruleRow(rule.id)).nextRunOn).toBe('2027-03-16');
    expect((await run('2027-03-15T05:10:00Z')).rules).toBe(0);
    expect(await transactionsOf(owner.user.id)).toHaveLength(32);
  });

  it('aturan dijeda tidak diproses', async () => {
    const owner = await newOwner();
    await ruleFor(owner, {
      nextRunOn: '2027-03-01',
      pausedAt: new Date('2027-02-28T00:00:00Z'),
    });
    expect((await run('2027-03-15T05:00:00Z')).rules).toBe(0);
    expect(await transactionsOf(owner.user.id)).toEqual([]);
  });

  it('akun dan kategori terarsip tetap jalan (A-16)', async () => {
    const owner = await newOwner();
    const archivedAt = new Date('2027-03-01T00:00:00Z');
    await ds.getRepository(Account).update(owner.account.id, { archivedAt });
    await ds
      .getRepository(Categories)
      .update(owner.flexible.id, { archivedAt });
    await ruleFor(owner, { nextRunOn: '2027-03-15' });

    expect((await run('2027-03-15T05:00:00Z')).created).toBe(1);
    expect(await transactionsOf(owner.user.id)).toHaveLength(1);
  });

  it('ditolak writer → lastError = kode, kemunculan dilewati dan tidak diulang; sukses berikutnya mengosongkan lastError', async () => {
    const owner = await newOwner();
    const rule = await ruleFor(owner, { nextRunOn: '2027-03-14' });
    await ds.getRepository(Account).softDelete(owner.account.id);

    expect(await run('2027-03-15T05:00:00Z')).toEqual({
      rules: 1,
      created: 0,
      skipped: 2,
      failed: 0,
      unsupportedTimezone: 0,
    });
    expect(await ruleRow(rule.id)).toMatchObject({
      nextRunOn: '2027-03-16',
      lastRunOn: '2027-03-15',
      lastError: 'accountNotFound',
    });

    await ds.getRepository(Account).restore(owner.account.id);
    expect(await run('2027-03-16T05:00:00Z')).toEqual({
      rules: 1,
      created: 1,
      skipped: 0,
      failed: 0,
      unsupportedTimezone: 0,
    });
    expect(await ruleRow(rule.id)).toMatchObject({
      nextRunOn: '2027-03-17',
      lastError: null,
    });
    // 14 dan 15 Maret tidak dibuat mundur.
    expect(
      (await transactionsOf(owner.user.id)).map(({ occurredOn }) => occurredOn),
    ).toEqual(['2027-03-16']);
  });

  it('kegagalan tak terduga satu aturan di-rollback, dicatat dengan ruleId/userId, aturan lain tetap jalan', async () => {
    const ok1 = await newOwner();
    const broken = await newOwner();
    const ok2 = await newOwner();
    await ruleFor(ok1, { nextRunOn: '2027-03-14' });
    const brokenRule = await ruleFor(broken, { nextRunOn: '2027-03-14' });
    await ruleFor(ok2, { nextRunOn: '2027-03-14' });

    const original = writer.apply.bind(writer);
    let brokenCalls = 0;
    jest
      .spyOn(writer, 'apply')
      .mockImplementation(async (manager, userId, operation, options) => {
        // Gagal di kemunculan kedua: kemunculan pertama sudah ditulis di transaksi yang sama.
        if (userId === broken.user.id && ++brokenCalls === 2) {
          throw new Error('gagal disengaja');
        }
        return original(manager, userId, operation, options ?? {});
      });
    const logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    expect(await run('2027-03-15T05:00:00Z')).toEqual({
      rules: 3,
      created: 4,
      skipped: 0,
      failed: 1,
      unsupportedTimezone: 0,
    });
    expect(await transactionsOf(ok1.user.id)).toHaveLength(2);
    expect(await transactionsOf(ok2.user.id)).toHaveLength(2);
    expect(await transactionsOf(broken.user.id)).toEqual([]);
    expect(await ruleRow(brokenRule.id)).toMatchObject({
      nextRunOn: '2027-03-14',
      lastRunOn: null,
    });
    expect(logged).toHaveBeenCalledTimes(1);
    const message: unknown = logged.mock.calls[0][0];
    expect(String(message)).toContain(brokenRule.id);
    expect(String(message)).toContain(broken.user.id);

    // Pemanggilan berikutnya menyusul aturan yang tadi gagal.
    jest.restoreAllMocks();
    expect(await run('2027-03-15T05:05:00Z')).toEqual({
      rules: 1,
      created: 2,
      skipped: 0,
      failed: 0,
      unsupportedTimezone: 0,
    });
  });

  it('dua zona waktu: jatuh tempo menurut tanggal lokal masing-masing, occurredAt 00:00 ber-offset zona', async () => {
    const jakarta = await newOwner({ timezone: 'Asia/Jakarta' });
    const newYork = await newOwner({ timezone: 'America/New_York' });
    await ruleFor(jakarta, { nextRunOn: '2027-03-16' });
    await ruleFor(newYork, { nextRunOn: '2027-03-16' });

    // 2027-03-15 20:00Z = 16 Mar 03:00 WIB, 15 Mar 16:00 EDT.
    expect(await run('2027-03-15T20:00:00Z')).toEqual({
      rules: 1,
      created: 1,
      skipped: 0,
      failed: 0,
      unsupportedTimezone: 0,
    });
    expect(await transactionsOf(jakarta.user.id)).toEqual([
      expect.objectContaining({
        occurredOn: '2027-03-16',
        occurredAt: new Date('2027-03-15T17:00:00Z'),
      }),
    ]);
    expect(await transactionsOf(newYork.user.id)).toEqual([]);

    // 2027-03-16 04:00Z = 16 Mar 00:00 EDT.
    expect((await run('2027-03-16T04:00:00Z')).created).toBe(1);
    expect(await transactionsOf(newYork.user.id)).toEqual([
      expect.objectContaining({
        occurredOn: '2027-03-16',
        occurredAt: new Date('2027-03-16T04:00:00Z'),
      }),
    ]);
  });

  it('expense recurring kategori fleksibel menambah U; kategori tetap dan income tidak', async () => {
    const owner = await newOwner();
    await ruleFor(owner, { amount: 50_000, nextRunOn: '2027-03-15' });
    await ruleFor(owner, {
      amount: 300_000,
      categoryId: owner.fixed.id,
      nextRunOn: '2027-03-15',
    });
    await ruleFor(owner, {
      amount: 1_000_000,
      type: RecurringRuleType.INCOME,
      categoryId: null,
      nextRunOn: '2027-03-15',
    });

    expect((await run('2027-03-15T05:00:00Z')).created).toBe(3);
    expect(
      await app.get(TransactionsService).flexibleSpent(owner.user.id, {
        periodStart: '2027-03-01',
        today: '2027-03-15',
      }),
    ).toEqual({ spentBeforeToday: 0, spentToday: 50_000 });
  });

  it('zona tidak dikenal PostgreSQL: kueri tidak gagal, pengguna itu dilewati tanpa mengubah aturannya, dicatat, dan dihitung', async () => {
    const unknown = await newOwner();
    const normal = await newOwner();
    const zone = await pgUnknownTimeZone();
    await ds.query('UPDATE "users" SET "timezone" = $1 WHERE "id" = $2', [
      zone,
      unknown.user.id,
    ]);
    const stuck = await ruleFor(unknown, { nextRunOn: '2027-03-14' });
    const due = await ruleFor(normal, { nextRunOn: '2027-03-15' });
    const warned = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const warnedAbout = (userId: string) =>
      warned.mock.calls.filter(([message]) => String(message).includes(userId))
        .length;

    expect(await run('2027-03-15T05:00:00Z')).toEqual({
      rules: 1,
      created: 1,
      skipped: 0,
      failed: 0,
      unsupportedTimezone: 1,
    });
    expect(await transactionsOf(normal.user.id)).toHaveLength(1);
    expect(await ruleRow(due.id)).toMatchObject({
      nextRunOn: '2027-03-16',
      lastRunOn: '2027-03-15',
    });
    expect(await transactionsOf(unknown.user.id)).toEqual([]);
    expect(await ruleRow(stuck.id)).toMatchObject({
      nextRunOn: '2027-03-14',
      lastRunOn: null,
      lastError: null,
    });
    expect(warnedAbout(unknown.user.id)).toBe(1);
    expect(warnedAbout(normal.user.id)).toBe(0);

    // Jalan ulang idempoten; pengguna itu dicatat dan dihitung lagi sekali per pemanggilan.
    expect(await run('2027-03-15T05:05:00Z')).toEqual({
      rules: 0,
      created: 0,
      skipped: 0,
      failed: 0,
      unsupportedTimezone: 1,
    });
    expect(await transactionsOf(normal.user.id)).toHaveLength(1);
    expect(await transactionsOf(unknown.user.id)).toEqual([]);
    expect(await ruleRow(stuck.id)).toMatchObject({
      nextRunOn: '2027-03-14',
      lastRunOn: null,
    });
    expect(warnedAbout(unknown.user.id)).toBe(2);

    // Zona valid lagi → aturan yang tersimpan diproses (menyusul 14 dan 15 Maret).
    await ds.query('UPDATE "users" SET "timezone" = $1 WHERE "id" = $2', [
      'Asia/Jakarta',
      unknown.user.id,
    ]);
    expect(await run('2027-03-15T05:10:00Z')).toEqual({
      rules: 1,
      created: 2,
      skipped: 0,
      failed: 0,
      unsupportedTimezone: 0,
    });
    expect(warnedAbout(unknown.user.id)).toBe(2);
  });

  it('lebih dari satu halaman aturan (kursor id) diproses semuanya', async () => {
    const owner = await newOwner();
    for (let i = 0; i < 105; i++) {
      await ruleFor(owner, { nextRunOn: '2027-03-15' });
    }
    expect(await run('2027-03-15T05:00:00Z')).toEqual({
      rules: 105,
      created: 105,
      skipped: 0,
      failed: 0,
      unsupportedTimezone: 0,
    });
  });
});
