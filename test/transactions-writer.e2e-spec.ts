import { randomUUID } from 'node:crypto';
import { NestExpressApplication } from '@nestjs/platform-express';
import { lockUserWrites } from 'src/common/database/user-lock';
import { Account } from 'src/modules/accounts/entities/account.entity';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
import { TransactionSource } from 'src/modules/transactions/enums/transaction-source.enum';
import { TransactionType } from 'src/modules/transactions/enums/transaction-type.enum';
import { TransactionWriter } from 'src/modules/transactions/transaction-writer.service';
import { addDays } from 'src/modules/transactions/transaction-rules';
import { TransactionsModule } from 'src/modules/transactions/transactions.module';
import { TransactionsService } from 'src/modules/transactions/transactions.service';
import { toLocalDate } from 'src/shared/budget-engine/budget-engine';
import { DataSource, EntityManager } from 'typeorm';
import { createTestApp } from './utils/app';
import {
  createAccount,
  createCategory,
  createTransaction,
  createUser,
} from './utils/factories';

describe('TransactionWriter dan flexibleSpent (e2e)', () => {
  let app: NestExpressApplication;
  let ds: DataSource;
  let writer: TransactionWriter;
  let service: TransactionsService;

  beforeAll(async () => {
    app = await createTestApp({ imports: [TransactionsModule] });
    ds = app.get(DataSource);
    writer = app.get(TransactionWriter);
    service = app.get(TransactionsService);
  });

  afterAll(async () => {
    await app.close();
  });

  /** Satu operasi = satu transaksi DB di bawah kunci pengguna, seperti pemanggil sebenarnya (BE-5). */
  const run = (userId: string, operation: unknown) =>
    ds.transaction(async (manager) => {
      await lockUserWrites(manager, userId);
      return writer.apply(manager, userId, operation);
    });

  /** Jalur internal (worker transaksi berulang, kontrak S3 §3.1): sama, plus `origin: 'system'`. */
  const runSystem = (userId: string, operation: unknown) =>
    ds.transaction(async (manager) => {
      await lockUserWrites(manager, userId);
      return writer.apply(manager, userId, operation, { origin: 'system' });
    });

  const row = (id: string) =>
    ds.getRepository(Transaction).findOneOrFail({
      where: { id },
      withDeleted: true,
    });
  const countRows = (id: string) =>
    ds.getRepository(Transaction).count({ where: { id }, withDeleted: true });

  const todayOf = (timezone: string) =>
    toLocalDate({ instant: new Date().toISOString(), timeZone: timezone });

  async function seed() {
    const user = await createUser(ds);
    const account = await createAccount(ds, user.id);
    const category = await createCategory(ds, user.id);
    const today = todayOf(user.timezone);
    const data = (overrides: Record<string, unknown> = {}) => ({
      type: 'expense',
      source: 'manual',
      accountId: account.id,
      toAccountId: null,
      categoryId: category.id,
      amount: 25_000,
      occurredOn: today,
      occurredAt: '2026-12-21T12:30:00+07:00',
      note: '  makan siang ',
      ...overrides,
    });
    const create = (
      overrides: Record<string, unknown> = {},
      id = randomUUID(),
    ) => ({
      clientId: randomUUID(),
      id,
      baseVersion: null,
      data: data(overrides),
    });
    return { user, account, category, today, data, create };
  }

  describe('create', () => {
    it('menulis baris: version 1, syncSeq terisi, note di-trim, waktu tersimpan sebagai instan', async () => {
      const { user, account, category, today, create } = await seed();
      const operation = create();

      const result = await run(user.id, operation);

      expect(result.status).toBe('created');
      expect(result.errors).toBeNull();
      expect(result.transaction).toMatchObject({
        id: operation.id,
        userId: user.id,
        clientId: operation.clientId,
        version: 1,
        accountId: account.id,
        categoryId: category.id,
        toAccountId: null,
        amount: 25_000,
        occurredOn: today,
        note: 'makan siang',
        deletedAt: null,
      });
      expect(result.transaction?.syncSeq).toBeGreaterThan(0);
      const stored = await row(operation.id);
      expect(stored.occurredAt.toISOString()).toBe('2026-12-21T05:30:00.000Z');
    });

    it('syncSeq naik di setiap tulis (create, update, hapus)', async () => {
      const { user, create } = await seed();
      const first = create();
      const second = create();
      const a = await run(user.id, first);
      const b = await run(user.id, second);
      const updated = await run(user.id, {
        clientId: randomUUID(),
        id: first.id,
        baseVersion: 1,
        data: { ...first.data, amount: 1 },
      });
      const deleted = await run(user.id, {
        clientId: randomUUID(),
        id: second.id,
        baseVersion: null,
        deleted: true,
      });

      const seqs = [
        a.transaction?.syncSeq,
        b.transaction?.syncSeq,
        updated.transaction?.syncSeq,
        deleted.transaction?.syncSeq,
      ] as number[];
      expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
      expect(new Set(seqs).size).toBe(4);
    });

    it('id sudah ada milik pengguna ini → conflict + baris server, tanpa menimpa', async () => {
      const { user, create } = await seed();
      const original = create({ amount: 111 });
      await run(user.id, original);

      const result = await run(user.id, {
        ...create({ amount: 999 }, original.id),
      });

      expect(result.status).toBe('conflict');
      expect(result.transaction).toMatchObject({
        id: original.id,
        amount: 111,
      });
      expect((await row(original.id)).amount).toBe(111);
    });

    it('id milik pengguna lain → rejected idConflict tanpa membocorkan baris', async () => {
      const mine = await seed();
      const theirs = await seed();
      const victim = theirs.create({ amount: 777 });
      await run(theirs.user.id, victim);

      const result = await run(mine.user.id, mine.create({}, victim.id));

      expect(result.status).toBe('rejected');
      expect(result.transaction).toBeNull();
      expect(result.errors).toEqual([
        expect.objectContaining({ code: 'idConflict', attr: 'id' }),
      ]);
      expect(await row(victim.id)).toMatchObject({
        userId: theirs.user.id,
        amount: 777,
      });
    });

    it('clientId sudah dipakai transaksi lain → rejected, dan transaksi DB pemanggil tetap bisa dipakai (savepoint)', async () => {
      const { user, create } = await seed();
      const first = create();
      await run(user.id, first);
      const clash = { ...create(), clientId: first.clientId };
      const next = create();

      const [rejected, created] = await ds.transaction(async (manager) => {
        await lockUserWrites(manager, user.id);
        const a = await writer.apply(manager, user.id, clash);
        const b = await writer.apply(manager, user.id, next);
        return [a, b];
      });

      expect(rejected.status).toBe('rejected');
      expect(rejected.errors).toEqual([
        expect.objectContaining({ code: 'idConflict', attr: 'clientId' }),
      ]);
      expect(await countRows(clash.id)).toBe(0);
      expect(created.status).toBe('created');
    });

    it('akun yang hilang di antara pemeriksaan dan tulis (23503) → rejected accountNotFound, bukan 500', async () => {
      const { user, create } = await seed();
      const spy = jest
        .spyOn(
          writer as unknown as { checkOwnership: () => Promise<null> },
          'checkOwnership',
        )
        .mockResolvedValue(null);
      try {
        const ghost = create({ accountId: randomUUID() });
        const next = create();
        const [first, second] = await ds.transaction(async (manager) => {
          await lockUserWrites(manager, user.id);
          return [
            await writer.apply(manager, user.id, ghost),
            await writer.apply(manager, user.id, next),
          ];
        });

        expect(first.status).toBe('rejected');
        expect(first.errors).toEqual([
          expect.objectContaining({
            code: 'accountNotFound',
            attr: 'accountId',
          }),
        ]);
        expect(second.status).toBe('created');
      } finally {
        spy.mockRestore();
      }
    });

    it('kategori yang hilang di antara pemeriksaan dan tulis (23503) → rejected categoryNotFound', async () => {
      const { user, create } = await seed();
      const spy = jest
        .spyOn(
          writer as unknown as { checkOwnership: () => Promise<null> },
          'checkOwnership',
        )
        .mockResolvedValue(null);
      try {
        const result = await run(user.id, create({ categoryId: randomUUID() }));
        expect(result.errors).toEqual([
          expect.objectContaining({
            code: 'categoryNotFound',
            attr: 'categoryId',
          }),
        ]);
      } finally {
        spy.mockRestore();
      }
    });

    it('menerima akun dan kategori yang diarsip (A-16)', async () => {
      const { user, account, category, create } = await seed();
      await ds.query(`UPDATE accounts SET "archivedAt" = now() WHERE id = $1`, [
        account.id,
      ]);
      await ds.query(
        `UPDATE categories SET "archivedAt" = now() WHERE id = $1`,
        [category.id],
      );

      expect((await run(user.id, create())).status).toBe('created');
    });
  });

  describe('konkurensi query pada manager transaksi', () => {
    type Callback = (...result: unknown[]) => void;
    type PgClient = { query: (...args: unknown[]) => unknown };
    const isCallback = (value: unknown): value is Callback =>
      typeof value === 'function';

    /** Maks query yang berjalan bersamaan pada koneksi transaksi, dan total query. */
    const measure = (run: (manager: EntityManager) => Promise<unknown>) =>
      ds.transaction(async (manager) => {
        // `connect()` bertipe `any`; yang dipakai hanya `query` milik koneksi pg.
        const client = (await manager.queryRunner!.connect()) as PgClient;
        const original = client.query.bind(client);
        let inFlight = 0;
        let max = 0;
        let total = 0;
        client.query = (...args: unknown[]) => {
          total++;
          max = Math.max(max, ++inFlight);
          const done = args.at(-1);
          if (isCallback(done)) {
            return original(...args.slice(0, -1), (...result: unknown[]) => {
              inFlight--;
              done(...result);
            });
          }
          const pending = original(...args) as Promise<unknown>;
          const release = () => void inFlight--;
          void pending.then(release, release);
          return pending;
        };
        try {
          await run(manager);
        } finally {
          client.query = original;
        }
        return { max, total };
      });

    it('apply tidak mengirim query paralel ke satu koneksi (create, update, hapus, rejected)', async () => {
      const { user, account, category, create, data } = await seed();
      const other = await createAccount(ds, user.id);
      const operation = create();

      // Kontrol: pengukur memang mendeteksi query paralel pada koneksi yang sama.
      const control = await measure((manager) =>
        Promise.all([manager.find(Account), manager.find(Account)]),
      );
      expect(control.max).toBe(2);

      const apply = (op: unknown) =>
        measure(async (manager) => {
          await lockUserWrites(manager, user.id);
          return writer.apply(manager, user.id, op);
        });
      const runs = [
        // create: cek akun + kategori
        operation,
        // transfer: dua akun, tanpa kategori
        create({ type: 'transfer', categoryId: null, toAccountId: other.id }),
        // update: baris lama + cek akun + kategori
        {
          clientId: randomUUID(),
          id: operation.id,
          baseVersion: 1,
          data: data({ accountId: account.id, categoryId: category.id }),
        },
        // rejected karena kepemilikan: kedua query tetap berurutan
        create({ accountId: randomUUID(), categoryId: randomUUID() }),
        {
          clientId: randomUUID(),
          id: operation.id,
          baseVersion: null,
          deleted: true,
        },
      ];
      for (const op of runs) {
        const { max, total } = await apply(op);
        expect(max).toBe(1);
        expect(total).toBeGreaterThanOrEqual(2);
      }
    });

    it('flexibleSpent dengan manager transaksi memakai satu query', async () => {
      const user = await createUser(ds);

      const { max, total } = await measure((manager) =>
        service.flexibleSpent(
          user.id,
          { periodStart: '2026-12-01', today: '2026-12-21' },
          manager,
        ),
      );

      expect({ max, total }).toEqual({ max: 1, total: 1 });
    });
  });

  describe('IDOR akun dan kategori', () => {
    it('create dengan akun/akun tujuan/kategori milik pengguna lain → rejected, tidak ada baris', async () => {
      const mine = await seed();
      const theirs = await seed();
      const foreignAccount = await createAccount(ds, theirs.user.id);

      const cases: [string, Record<string, unknown>, string, string][] = [
        [
          'accountId',
          { accountId: theirs.account.id },
          'accountNotFound',
          'accountId',
        ],
        [
          'categoryId',
          { categoryId: theirs.category.id },
          'categoryNotFound',
          'categoryId',
        ],
        [
          'toAccountId',
          {
            type: 'transfer',
            categoryId: null,
            toAccountId: foreignAccount.id,
          },
          'accountNotFound',
          'toAccountId',
        ],
      ];
      for (const [, overrides, code, attr] of cases) {
        const operation = mine.create(overrides);
        const result = await run(mine.user.id, operation);

        expect(result.status).toBe('rejected');
        expect(result.transaction).toBeNull();
        expect(result.errors).toEqual([
          expect.objectContaining({ code, attr }),
        ]);
        expect(await countRows(operation.id)).toBe(0);
      }
    });

    it('update ke kategori milik pengguna lain → rejected, baris tidak berubah', async () => {
      const mine = await seed();
      const theirs = await seed();
      const operation = mine.create();
      await run(mine.user.id, operation);

      const result = await run(mine.user.id, {
        clientId: randomUUID(),
        id: operation.id,
        baseVersion: 1,
        data: mine.data({ categoryId: theirs.category.id }),
      });

      expect(result.status).toBe('rejected');
      expect(result.errors?.[0]).toMatchObject({ code: 'categoryNotFound' });
      expect(result.transaction).toMatchObject({
        id: operation.id,
        version: 1,
      });
      expect(await row(operation.id)).toMatchObject({
        version: 1,
        categoryId: mine.category.id,
      });
    });
  });

  describe('update', () => {
    it('keadaan penuh diganti, version + 1, clientId create tetap', async () => {
      const { user, create, data } = await seed();
      const operation = create();
      await run(user.id, operation);
      const other = await createAccount(ds, user.id);

      const result = await run(user.id, {
        clientId: randomUUID(),
        id: operation.id,
        baseVersion: 1,
        data: data({ accountId: other.id, amount: 5_000, note: '' }),
      });

      expect(result.status).toBe('updated');
      expect(result.transaction).toMatchObject({
        version: 2,
        accountId: other.id,
        amount: 5_000,
        note: null,
        clientId: operation.clientId,
      });
    });

    it('baseVersion usang → conflict + baris server (server menang), tidak menimpa', async () => {
      const { user, create, data } = await seed();
      const operation = create({ amount: 100 });
      await run(user.id, operation);
      await run(user.id, {
        clientId: randomUUID(),
        id: operation.id,
        baseVersion: 1,
        data: data({ amount: 200 }),
      });

      const result = await run(user.id, {
        clientId: randomUUID(),
        id: operation.id,
        baseVersion: 1,
        data: data({ amount: 300 }),
      });

      expect(result.status).toBe('conflict');
      expect(result.transaction).toMatchObject({ version: 2, amount: 200 });
      expect((await row(operation.id)).amount).toBe(200);
    });

    it('baris sudah dihapus → conflict + tombstone (hapus menang), tidak dihidupkan', async () => {
      const { user, create, data } = await seed();
      const operation = create();
      await run(user.id, operation);
      await run(user.id, {
        clientId: randomUUID(),
        id: operation.id,
        baseVersion: null,
        deleted: true,
      });

      const result = await run(user.id, {
        clientId: randomUUID(),
        id: operation.id,
        baseVersion: 2,
        data: data({ amount: 1 }),
      });

      expect(result.status).toBe('conflict');
      expect(result.transaction?.deletedAt).toBeInstanceOf(Date);
      expect((await row(operation.id)).deletedAt).not.toBeNull();
      expect((await row(operation.id)).amount).toBe(25_000);
    });

    it('baris tidak ada atau milik pengguna lain → rejected notFound yang sama (tanpa bocor)', async () => {
      const mine = await seed();
      const theirs = await seed();
      const victim = theirs.create({ amount: 555 });
      await run(theirs.user.id, victim);

      const missing = await run(mine.user.id, {
        clientId: randomUUID(),
        id: randomUUID(),
        baseVersion: 1,
        data: mine.data(),
      });
      const foreign = await run(mine.user.id, {
        clientId: randomUUID(),
        id: victim.id,
        baseVersion: 1,
        data: mine.data({ amount: 1 }),
      });

      for (const result of [missing, foreign]) {
        expect(result.status).toBe('rejected');
        expect(result.transaction).toBeNull();
        expect(result.errors).toEqual([
          expect.objectContaining({ code: 'notFound' }),
        ]);
      }
      expect(await row(victim.id)).toMatchObject({ amount: 555, version: 1 });
    });

    it('data tidak valid pada update → rejected, version tetap, baris server dikembalikan', async () => {
      const { user, create, data } = await seed();
      const operation = create();
      await run(user.id, operation);

      const result = await run(user.id, {
        clientId: randomUUID(),
        id: operation.id,
        baseVersion: 1,
        data: data({ amount: 0 }),
      });

      expect(result.status).toBe('rejected');
      expect(result.errors?.[0]).toMatchObject({ attr: 'amount' });
      expect(result.transaction?.version).toBe(1);
      expect((await row(operation.id)).amount).toBe(25_000);
    });
  });

  describe('delete', () => {
    it('soft delete: deletedAt terisi, version + 1, syncSeq baru; baseVersion diabaikan', async () => {
      const { user, create } = await seed();
      const operation = create();
      const created = await run(user.id, operation);

      const result = await run(user.id, {
        clientId: randomUUID(),
        id: operation.id,
        baseVersion: 99,
        deleted: true,
      });

      expect(result.status).toBe('deleted');
      expect(result.transaction?.deletedAt).toBeInstanceOf(Date);
      expect(result.transaction?.version).toBe(2);
      expect(result.transaction?.syncSeq).toBeGreaterThan(
        created.transaction?.syncSeq as number,
      );
    });

    it('idempoten: hapus ulang tidak menaikkan version maupun syncSeq', async () => {
      const { user, create } = await seed();
      const operation = create();
      await run(user.id, operation);
      const hapus = () =>
        run(user.id, {
          clientId: randomUUID(),
          id: operation.id,
          baseVersion: null,
          deleted: true,
        });
      const first = await hapus();
      const second = await hapus();

      expect(second.status).toBe('deleted');
      expect(second.transaction?.version).toBe(first.transaction?.version);
      expect(second.transaction?.syncSeq).toBe(first.transaction?.syncSeq);
    });

    it('tidak ada atau milik pengguna lain → rejected notFound, baris orang lain utuh', async () => {
      const mine = await seed();
      const theirs = await seed();
      const victim = theirs.create();
      await run(theirs.user.id, victim);

      const foreign = await run(mine.user.id, {
        clientId: randomUUID(),
        id: victim.id,
        baseVersion: null,
        deleted: true,
      });
      const missing = await run(mine.user.id, {
        clientId: randomUUID(),
        id: randomUUID(),
        baseVersion: null,
        deleted: true,
      });

      expect(foreign.status).toBe('rejected');
      expect(missing.status).toBe('rejected');
      expect(foreign.transaction).toBeNull();
      expect(await row(victim.id)).toMatchObject({
        deletedAt: null,
        version: 1,
      });
    });
  });

  describe('validasi data', () => {
    it('occurredOn hari ini + 1 diterima, hari ini + 2 ditolak (zona waktu pengguna)', async () => {
      const { user, today, create } = await seed();

      const tomorrow = await run(
        user.id,
        create({ occurredOn: addDays(today, 1) }),
      );
      const farFuture = create({ occurredOn: addDays(today, 2) });
      const rejected = await run(user.id, farFuture);

      expect(tomorrow.status).toBe('created');
      expect(rejected.status).toBe('rejected');
      expect(rejected.errors).toEqual([
        expect.objectContaining({
          code: 'occurredOnInFuture',
          attr: 'occurredOn',
        }),
      ]);
      expect(await countRows(farFuture.id)).toBe(0);
    });

    it('"hari ini" mengikuti timezone pengguna, bukan UTC', async () => {
      const user = await createUser(ds, { timezone: 'Pacific/Kiritimati' });
      const account = await createAccount(ds, user.id);
      const category = await createCategory(ds, user.id);
      const today = todayOf('Pacific/Kiritimati');
      const operation = {
        clientId: randomUUID(),
        id: randomUUID(),
        baseVersion: null,
        data: {
          type: 'expense',
          source: 'manual',
          accountId: account.id,
          toAccountId: null,
          categoryId: category.id,
          amount: 1,
          occurredAt: '2026-12-21T12:30:00+14:00',
          note: null,
          occurredOn: addDays(today, 1),
        },
      };

      expect((await run(user.id, operation)).status).toBe('created');
      operation.id = randomUUID();
      operation.data.occurredOn = addDays(today, 2);
      expect((await run(user.id, operation)).status).toBe('rejected');
    });

    it.each([
      [
        'sebelum 2000-01-01',
        { occurredOn: '1999-12-31' },
        'occurredOn',
        'minDate',
      ],
      [
        'tanggal kalender tidak ada',
        { occurredOn: '2026-02-30' },
        'occurredOn',
        'isDateString',
      ],
      [
        'occurredAt tanpa offset',
        { occurredAt: '2026-12-21T12:30:00' },
        'occurredAt',
        'matches',
      ],
      ['amount 0', { amount: 0 }, 'amount', 'min'],
      ['amount pecahan', { amount: 10.5 }, 'amount', 'isInt'],
      [
        'amount di atas MAX_SAFE_INTEGER',
        { amount: Number.MAX_SAFE_INTEGER + 1 },
        'amount',
        'max',
      ],
      ['note > 200', { note: 'x'.repeat(201) }, 'note', 'maxLength'],
      ['type tidak dikenal', { type: 'refund' }, 'type', 'isIn'],
      ['source tidak dikenal', { source: 'imported' }, 'source', 'isIn'],
      [
        'properti asing userId',
        { userId: randomUUID() },
        'userId',
        'whitelistValidation',
      ],
      [
        'properti asing version',
        { version: 9 },
        'version',
        'whitelistValidation',
      ],
      ['field wajib hilang (note)', { note: undefined }, 'note', 'isString'],
    ])('%s → rejected', async (_label, overrides, attr, code) => {
      const { user, create } = await seed();
      const operation = create(overrides);

      const result = await run(user.id, operation);

      expect(result.status).toBe('rejected');
      expect(result.errors).toEqual([expect.objectContaining({ code, attr })]);
      expect(await countRows(operation.id)).toBe(0);
    });

    it.each([
      ['expense tanpa kategori', { categoryId: null }, 'categoryRequired'],
      ['income dengan kategori', { type: 'income' }, 'categoryNotAllowed'],
      [
        'transfer tanpa akun tujuan',
        { type: 'transfer', categoryId: null },
        'transferInvalid',
      ],
      [
        'expense dengan akun tujuan',
        { toAccountId: 'ACCOUNT' },
        'transferInvalid',
      ],
      [
        'transfer ke akun yang sama',
        { type: 'transfer', categoryId: null, toAccountId: 'SAME' },
        'transferInvalid',
      ],
      [
        'transfer dengan kategori',
        { type: 'transfer', toAccountId: 'ACCOUNT' },
        'categoryNotAllowed',
      ],
      [
        'penyesuaian bertipe transfer',
        {
          source: 'adjustment',
          type: 'transfer',
          categoryId: null,
          toAccountId: 'ACCOUNT',
        },
        'adjustmentInvalid',
      ],
      [
        'penyesuaian dengan kategori',
        { source: 'adjustment' },
        'adjustmentInvalid',
      ],
    ])('%s → rejected', async (_label, overrides, code) => {
      const { user, account, create } = await seed();
      const other = await createAccount(ds, user.id);
      const resolved = Object.fromEntries(
        Object.entries(overrides).map(([key, value]) => [
          key,
          value === 'ACCOUNT'
            ? other.id
            : value === 'SAME'
              ? account.id
              : value,
        ]),
      );
      const operation = create(resolved);

      const result = await run(user.id, operation);

      expect(result.status).toBe('rejected');
      expect(result.errors?.map((e) => e.code)).toContain(code);
      expect(await countRows(operation.id)).toBe(0);
    });

    it('bentuk sah: income tanpa kategori, transfer, penyesuaian income/expense', async () => {
      const { user, create } = await seed();
      const other = await createAccount(ds, user.id);

      const results = await Promise.all(
        [
          { type: 'income', categoryId: null },
          { type: 'transfer', categoryId: null, toAccountId: other.id },
          { source: 'adjustment', type: 'income', categoryId: null },
          { source: 'adjustment', type: 'expense', categoryId: null },
        ].map((overrides) => run(user.id, create(overrides))),
      );

      expect(results.map((r) => r.status)).toEqual([
        'created',
        'created',
        'created',
        'created',
      ]);
    });

    it.each([
      ['bukan objek', 'create'],
      [
        'clientId bukan UUID',
        { clientId: 'x', id: randomUUID(), baseVersion: null, deleted: true },
      ],
      [
        'id bukan UUID',
        { clientId: randomUUID(), id: 'x', baseVersion: null, deleted: true },
      ],
      [
        'tanpa data dan deleted',
        { clientId: randomUUID(), id: randomUUID(), baseVersion: null },
      ],
      [
        'data dan deleted bersamaan',
        {
          clientId: randomUUID(),
          id: randomUUID(),
          baseVersion: null,
          data: {},
          deleted: true,
        },
      ],
      [
        'deleted bukan true',
        {
          clientId: randomUUID(),
          id: randomUUID(),
          baseVersion: null,
          deleted: false,
        },
      ],
      [
        'baseVersion 0',
        { clientId: randomUUID(), id: randomUUID(), baseVersion: 0, data: {} },
      ],
      [
        'baseVersion hilang',
        { clientId: randomUUID(), id: randomUUID(), data: {} },
      ],
      [
        'data bukan objek',
        {
          clientId: randomUUID(),
          id: randomUUID(),
          baseVersion: null,
          data: [],
        },
      ],
    ])(
      'amplop operasi rusak (%s) → rejected, tidak melempar',
      async (_label, operation) => {
        const { user } = await seed();

        const result = await run(user.id, operation);

        expect(result.status).toBe('rejected');
        expect(result.transaction).toBeNull();
        expect(result.errors?.length).toBeGreaterThan(0);
      },
    );
  });

  describe('sumber transaksi dari sinkron (kontrak S3 §4)', () => {
    it('create source recurring → rejected sourceNotAllowed (attr source), tanpa baris', async () => {
      const { user, create } = await seed();
      const operation = create({ source: 'recurring' });

      const result = await run(user.id, operation);

      expect(result).toMatchObject({ status: 'rejected', transaction: null });
      expect(result.errors).toEqual([
        expect.objectContaining({ code: 'sourceNotAllowed', attr: 'source' }),
      ]);
      expect(await countRows(operation.id)).toBe(0);
    });

    it.each([
      ['manual → recurring', 'manual', 'recurring'],
      ['recurring → manual', 'recurring', 'manual'],
      ['adjustment → recurring', 'adjustment', 'recurring'],
      ['manual → adjustment', 'manual', 'adjustment'],
    ])(
      'update %s → rejected sourceImmutable, baris dan version tetap',
      async (_label, from, to) => {
        const { user, create, data } = await seed();
        // Penyesuaian tanpa kategori; recurring/manual expense berkategori (bentuk sah).
        const shape = (source: string) =>
          source === 'adjustment' ? { source, categoryId: null } : { source };
        const operation = create(shape(from));
        expect((await runSystem(user.id, operation)).status).toBe('created');
        const before = await row(operation.id);

        const result = await run(user.id, {
          clientId: randomUUID(),
          id: operation.id,
          baseVersion: 1,
          data: data(shape(to)),
        });

        expect(result.status).toBe('rejected');
        expect(result.errors).toEqual([
          expect.objectContaining({ code: 'sourceImmutable', attr: 'source' }),
        ]);
        expect(result.transaction).toMatchObject({
          id: operation.id,
          version: 1,
        });
        expect(await row(operation.id)).toMatchObject({
          source: from,
          version: 1,
          syncSeq: before.syncSeq,
        });
      },
    );

    it('baris recurring: update dengan source sama → updated; hapus → deleted', async () => {
      const { user, create, data } = await seed();
      const operation = create({ source: 'recurring', amount: 100_000 });
      await runSystem(user.id, operation);

      const updated = await run(user.id, {
        clientId: randomUUID(),
        id: operation.id,
        baseVersion: 1,
        data: data({ source: 'recurring', amount: 90_000, note: 'listrik' }),
      });
      expect(updated.status).toBe('updated');
      expect(updated.transaction).toMatchObject({
        source: TransactionSource.RECURRING,
        amount: 90_000,
        note: 'listrik',
        version: 2,
      });

      const deleted = await run(user.id, {
        clientId: randomUUID(),
        id: operation.id,
        baseVersion: 2,
        deleted: true,
      });
      expect(deleted.status).toBe('deleted');
      expect(deleted.transaction).toMatchObject({
        source: TransactionSource.RECURRING,
        version: 3,
      });
      expect(deleted.transaction?.deletedAt).toBeInstanceOf(Date);
    });
  });

  describe('jalur internal origin system (worker transaksi berulang, S3 §3.1)', () => {
    it('create recurring → created, version 1, syncSeq setelah tulis sebelumnya', async () => {
      const { user, account, category, create } = await seed();
      const earlier = await run(user.id, create());
      const operation = create({ source: 'recurring', note: 'Sewa' });

      const result = await runSystem(user.id, operation);

      expect(result.status).toBe('created');
      expect(result.errors).toBeNull();
      expect(result.transaction).toMatchObject({
        id: operation.id,
        clientId: operation.clientId,
        userId: user.id,
        source: TransactionSource.RECURRING,
        type: TransactionType.EXPENSE,
        accountId: account.id,
        categoryId: category.id,
        note: 'Sewa',
        version: 1,
      });
      expect(result.transaction?.syncSeq).toBeGreaterThan(
        earlier.transaction?.syncSeq as number,
      );
    });

    it('income recurring tanpa kategori → created', async () => {
      const { user, create } = await seed();
      const result = await runSystem(
        user.id,
        create({ source: 'recurring', type: 'income', categoryId: null }),
      );
      expect(result.status).toBe('created');
    });

    it('idempoten: operasi sama diproses ulang → duplicate tanpa tulis, termasuk setelah pengguna menghapusnya', async () => {
      const { user, create } = await seed();
      const operation = create({ source: 'recurring' });
      await runSystem(user.id, operation);
      const first = await row(operation.id);

      const again = await runSystem(user.id, operation);
      expect(again.status).toBe('duplicate');
      expect(again.errors).toBeNull();
      expect(again.transaction).toMatchObject({
        id: operation.id,
        version: 1,
        syncSeq: first.syncSeq,
      });

      await run(user.id, {
        clientId: randomUUID(),
        id: operation.id,
        baseVersion: 1,
        deleted: true,
      });
      const tombstone = await row(operation.id);
      const afterDelete = await runSystem(user.id, operation);
      expect(afterDelete.status).toBe('duplicate');
      expect(afterDelete.transaction?.deletedAt).toBeInstanceOf(Date);
      expect(await row(operation.id)).toMatchObject({
        version: tombstone.version,
        syncSeq: tombstone.syncSeq,
      });
      expect(await countRows(operation.id)).toBe(1);
    });

    it('id sama dengan clientId berbeda → conflict (bukan duplicate), tidak menimpa', async () => {
      const { user, create } = await seed();
      const operation = create({ source: 'recurring', amount: 1_000 });
      await runSystem(user.id, operation);

      const result = await runSystem(user.id, {
        ...create({ source: 'recurring', amount: 2_000 }, operation.id),
      });

      expect(result.status).toBe('conflict');
      expect((await row(operation.id)).amount).toBe(1_000);
    });

    it('jalur sinkron tidak memberi duplicate untuk id + clientId yang sama (tetap conflict)', async () => {
      const { user, create } = await seed();
      const operation = create();
      await run(user.id, operation);

      expect((await run(user.id, operation)).status).toBe('conflict');
    });

    it.each([
      [
        'expense tanpa kategori',
        { categoryId: null },
        'categoryRequired',
        'categoryId',
      ],
      [
        'income dengan kategori',
        { type: 'income' },
        'categoryNotAllowed',
        'categoryId',
      ],
      [
        'transfer',
        { type: 'transfer', categoryId: null, toAccountId: 'ACCOUNT' },
        'transferInvalid',
        'type',
      ],
    ])('recurring %s → rejected %s', async (_label, overrides, code, attr) => {
      const { user, create } = await seed();
      const other = await createAccount(ds, user.id);
      const resolved = Object.fromEntries(
        Object.entries(overrides).map(([key, value]) => [
          key,
          value === 'ACCOUNT' ? other.id : value,
        ]),
      );
      const operation = create({ source: 'recurring', ...resolved });

      const result = await runSystem(user.id, operation);

      expect(result.status).toBe('rejected');
      expect(result.errors).toEqual([expect.objectContaining({ code, attr })]);
      expect(await countRows(operation.id)).toBe(0);
    });

    it('tanggal > hari ini + 1 tetap ditolak occurredOnInFuture', async () => {
      const { user, create, today } = await seed();
      const operation = create({
        source: 'recurring',
        occurredOn: addDays(today, 2),
      });

      const result = await runSystem(user.id, operation);

      expect(result.errors).toEqual([
        expect.objectContaining({
          code: 'occurredOnInFuture',
          attr: 'occurredOn',
        }),
      ]);
    });

    it('IDOR: akun/kategori milik pengguna lain → rejected, tanpa baris', async () => {
      const mine = await seed();
      const theirs = await seed();

      for (const [overrides, code, attr] of [
        [{ accountId: theirs.account.id }, 'accountNotFound', 'accountId'],
        [{ categoryId: theirs.category.id }, 'categoryNotFound', 'categoryId'],
      ] as const) {
        const operation = mine.create({ source: 'recurring', ...overrides });
        const result = await runSystem(mine.user.id, operation);

        expect(result).toMatchObject({ status: 'rejected', transaction: null });
        expect(result.errors).toEqual([
          expect.objectContaining({ code, attr }),
        ]);
        expect(await countRows(operation.id)).toBe(0);
      }
    });

    it('id milik pengguna lain → rejected idConflict, bukan duplicate', async () => {
      const mine = await seed();
      const theirs = await seed();
      const victim = theirs.create({ source: 'recurring' });
      await runSystem(theirs.user.id, victim);

      const result = await runSystem(mine.user.id, {
        ...mine.create({ source: 'recurring' }, victim.id),
        clientId: victim.clientId,
      });

      expect(result).toMatchObject({ status: 'rejected', transaction: null });
      expect(result.errors).toEqual([
        expect.objectContaining({ code: 'idConflict', attr: 'id' }),
      ]);
    });

    it('update lewat jalur internal juga tidak bisa mengganti sumber', async () => {
      const { user, create, data } = await seed();
      const operation = create();
      await run(user.id, operation);

      const result = await runSystem(user.id, {
        clientId: randomUUID(),
        id: operation.id,
        baseVersion: 1,
        data: data({ source: 'recurring' }),
      });

      expect(result.errors).toEqual([
        expect.objectContaining({ code: 'sourceImmutable', attr: 'source' }),
      ]);
    });
  });

  describe('flexibleSpent (F06-2, BR-2)', () => {
    const PERIOD_START = '2026-12-01';
    const TODAY = '2026-12-21';

    it('tanpa transaksi → nol', async () => {
      const user = await createUser(ds);
      await expect(
        service.flexibleSpent(user.id, {
          periodStart: PERIOD_START,
          today: TODAY,
        }),
      ).resolves.toEqual({ spentBeforeToday: 0, spentToday: 0 });
    });

    it('hanya pengeluaran manual kategori fleksibel yang hidup; tetap, transfer, income, tombstone, di luar rentang, dan pengguna lain tidak dihitung', async () => {
      const user = await createUser(ds);
      const other = await createUser(ds);
      const account = await createAccount(ds, user.id);
      const flexible = await createCategory(ds, user.id, {
        kind: CategoryKind.FLEXIBLE,
      });
      const archivedFlexible = await createCategory(ds, user.id, {
        kind: CategoryKind.FLEXIBLE,
        archivedAt: new Date(),
      });
      const fixed = await createCategory(ds, user.id, {
        kind: CategoryKind.FIXED,
      });
      const base = { accountId: account.id, categoryId: flexible.id };
      const big = 3_000_000_000; // melewati int32: SUM bigint tidak boleh terpotong

      await createTransaction(ds, user.id, {
        ...base,
        amount: big,
        occurredOn: PERIOD_START,
      });
      await createTransaction(ds, user.id, {
        ...base,
        amount: 20_000,
        occurredOn: '2026-12-20',
      });
      await createTransaction(ds, user.id, {
        accountId: account.id,
        categoryId: archivedFlexible.id,
        amount: 5_000,
        occurredOn: '2026-12-10',
      });
      await createTransaction(ds, user.id, {
        ...base,
        amount: 7_000,
        occurredOn: TODAY,
      });
      await createTransaction(ds, user.id, {
        ...base,
        amount: 3_000,
        occurredOn: TODAY,
      });
      // tidak dihitung:
      await createTransaction(ds, user.id, {
        ...base,
        amount: 1,
        occurredOn: '2026-11-30',
      });
      await createTransaction(ds, user.id, {
        ...base,
        amount: 2,
        occurredOn: '2026-12-22',
      });
      await createTransaction(ds, user.id, {
        ...base,
        amount: 4,
        occurredOn: '2026-12-15',
        deletedAt: new Date(),
      });
      await createTransaction(ds, user.id, {
        accountId: account.id,
        categoryId: fixed.id,
        amount: 8,
        occurredOn: '2026-12-15',
      });
      await createTransaction(ds, user.id, {
        accountId: account.id,
        type: TransactionType.INCOME,
        categoryId: null,
        amount: 16,
        occurredOn: '2026-12-15',
      });
      await createTransaction(ds, user.id, {
        accountId: account.id,
        type: TransactionType.TRANSFER,
        amount: 32,
        occurredOn: '2026-12-15',
      });
      await createTransaction(ds, user.id, {
        accountId: account.id,
        type: TransactionType.EXPENSE,
        source: TransactionSource.ADJUSTMENT,
        categoryId: null,
        amount: 64,
        occurredOn: '2026-12-15',
      });
      const otherAccount = await createAccount(ds, other.id);
      const otherCategory = await createCategory(ds, other.id);
      await createTransaction(ds, other.id, {
        accountId: otherAccount.id,
        categoryId: otherCategory.id,
        amount: 128,
        occurredOn: '2026-12-15',
      });

      const spent = await service.flexibleSpent(user.id, {
        periodStart: PERIOD_START,
        today: TODAY,
      });

      expect(spent).toEqual({
        spentBeforeToday: big + 20_000 + 5_000,
        spentToday: 10_000,
      });
    });

    it('recurring expense kategori fleksibel dihitung; recurring kategori tetap dan recurring income tidak (BR-2)', async () => {
      const user = await createUser(ds);
      const account = await createAccount(ds, user.id);
      const flexible = await createCategory(ds, user.id, {
        kind: CategoryKind.FLEXIBLE,
      });
      const fixed = await createCategory(ds, user.id, {
        kind: CategoryKind.FIXED,
      });
      const recurring = {
        accountId: account.id,
        source: TransactionSource.RECURRING,
      };

      await createTransaction(ds, user.id, {
        ...recurring,
        categoryId: flexible.id,
        amount: 40_000,
        occurredOn: '2026-12-10',
      });
      await createTransaction(ds, user.id, {
        ...recurring,
        categoryId: flexible.id,
        amount: 6_000,
        occurredOn: TODAY,
      });
      await createTransaction(ds, user.id, {
        accountId: account.id,
        categoryId: flexible.id,
        amount: 1_000,
        occurredOn: TODAY,
      });
      // tidak dihitung: tagihan tetap dan pemasukan berulang
      await createTransaction(ds, user.id, {
        ...recurring,
        categoryId: fixed.id,
        amount: 1_500_000,
        occurredOn: '2026-12-10',
      });
      await createTransaction(ds, user.id, {
        ...recurring,
        type: TransactionType.INCOME,
        categoryId: null,
        amount: 5_000_000,
        occurredOn: TODAY,
      });

      await expect(
        service.flexibleSpent(user.id, {
          periodStart: PERIOD_START,
          today: TODAY,
        }),
      ).resolves.toEqual({ spentBeforeToday: 40_000, spentToday: 7_000 });
    });

    it('kind kategori yang berlaku sekarang dipakai untuk seluruh periode (A-17)', async () => {
      const user = await createUser(ds);
      const account = await createAccount(ds, user.id);
      const category = await createCategory(ds, user.id, {
        kind: CategoryKind.FLEXIBLE,
      });
      await createTransaction(ds, user.id, {
        accountId: account.id,
        categoryId: category.id,
        amount: 9_000,
        occurredOn: '2026-12-05',
      });
      const input = { periodStart: PERIOD_START, today: TODAY };

      expect(
        (await service.flexibleSpent(user.id, input)).spentBeforeToday,
      ).toBe(9_000);
      await ds.query(`UPDATE categories SET kind = 'fixed' WHERE id = $1`, [
        category.id,
      ]);
      expect(
        (await service.flexibleSpent(user.id, input)).spentBeforeToday,
      ).toBe(0);
    });

    it('hari ini sebelum awal periode → nol (rentang kosong)', async () => {
      const user = await createUser(ds);
      const account = await createAccount(ds, user.id);
      const category = await createCategory(ds, user.id);
      await createTransaction(ds, user.id, {
        accountId: account.id,
        categoryId: category.id,
        amount: 9_000,
        occurredOn: '2026-12-05',
      });

      await expect(
        service.flexibleSpent(user.id, {
          periodStart: '2026-12-10',
          today: '2026-12-09',
        }),
      ).resolves.toEqual({ spentBeforeToday: 0, spentToday: 0 });
    });
  });
});
