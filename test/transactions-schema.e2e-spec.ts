import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { NestExpressApplication } from '@nestjs/platform-express';
import { lockUserWrites } from 'src/common/database/user-lock';
import { SyncReceipt } from 'src/modules/sync/entities/sync-receipt.entity';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
import { TransactionSource } from 'src/modules/transactions/enums/transaction-source.enum';
import { TransactionType } from 'src/modules/transactions/enums/transaction-type.enum';
import { DataSource, DeepPartial, QueryFailedError } from 'typeorm';
import { createTestApp } from './utils/app';
import {
  createAccount,
  createCategory,
  createTransaction,
  createUser,
} from './utils/factories';

interface PgError {
  code?: string;
  constraint?: string;
}

/** Galat Postgres di balik `QueryFailedError` (kode SQLSTATE + nama constraint). */
async function pgError(promise: Promise<unknown>): Promise<PgError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof QueryFailedError) {
      return error.driverError as PgError;
    }
    throw error;
  }
  throw new Error('DB seharusnya menolak operasi ini');
}

const CHECK_VIOLATION = '23514';
const FOREIGN_KEY_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';

describe('Skema transaksi (e2e)', () => {
  let app: NestExpressApplication;
  let ds: DataSource;

  beforeAll(async () => {
    app = await createTestApp();
    ds = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('CHECK constraint D-09, D-10, K-8', () => {
    it('bentuk yang sah diterima', async () => {
      const user = await createUser(ds);
      const account = await createAccount(ds, user.id);
      const other = await createAccount(ds, user.id);
      const category = await createCategory(ds, user.id);
      const valid: DeepPartial<Transaction>[] = [
        {
          type: TransactionType.EXPENSE,
          accountId: account.id,
          categoryId: category.id,
        },
        { type: TransactionType.INCOME, accountId: account.id },
        {
          type: TransactionType.TRANSFER,
          accountId: account.id,
          toAccountId: other.id,
        },
        {
          type: TransactionType.INCOME,
          source: TransactionSource.ADJUSTMENT,
          accountId: account.id,
        },
        {
          type: TransactionType.EXPENSE,
          source: TransactionSource.ADJUSTMENT,
          accountId: account.id,
        },
      ];

      for (const overrides of valid) {
        await expect(
          createTransaction(ds, user.id, overrides),
        ).resolves.toMatchObject({ id: expect.any(String) as unknown });
      }
    });

    const cases: [string, string, DeepPartial<Transaction>][] = [
      ['nominal nol', 'CHK_transactions_amount', { amount: 0 }],
      ['nominal negatif', 'CHK_transactions_amount', { amount: -5 }],
      [
        'type di luar daftar',
        'CHK_transactions_type',
        { type: 'refund' as TransactionType },
      ],
      [
        'source di luar daftar',
        'CHK_transactions_source',
        { source: 'imported' as TransactionSource, categoryId: randomUUID() },
      ],
      [
        'transfer tanpa akun tujuan',
        'CHK_transactions_transfer_target',
        { type: TransactionType.TRANSFER, toAccountId: null },
      ],
      [
        'akun tujuan pada bukan-transfer (income)',
        'CHK_transactions_transfer_target',
        { type: TransactionType.INCOME, toAccountId: randomUUID() },
      ],
      [
        'transfer berkategori',
        'CHK_transactions_transfer_shape',
        { type: TransactionType.TRANSFER, categoryId: randomUUID() },
      ],
      [
        // Dilanggar dua CHECK sekaligus; Postgres melaporkan yang pertama menurut urutan nama.
        'transfer bersumber penyesuaian',
        'CHK_transactions_adjustment_shape',
        {
          type: TransactionType.TRANSFER,
          source: TransactionSource.ADJUSTMENT,
        },
      ],
      [
        'pengeluaran manual tanpa kategori',
        'CHK_transactions_expense_category',
        { type: TransactionType.EXPENSE, categoryId: null },
      ],
      [
        'pemasukan berkategori (K-8)',
        'CHK_transactions_income_category',
        { type: TransactionType.INCOME, categoryId: randomUUID() },
      ],
      [
        'penyesuaian berkategori',
        'CHK_transactions_adjustment_shape',
        {
          type: TransactionType.EXPENSE,
          source: TransactionSource.ADJUSTMENT,
          categoryId: randomUUID(),
        },
      ],
    ];

    it.each(cases)('%s ditolak %s', async (_label, constraint, overrides) => {
      const user = await createUser(ds);
      // FK diperiksa setelah CHECK, jadi id acak di atas aman: CHECK selalu gagal lebih dulu.
      const error = await pgError(createTransaction(ds, user.id, overrides));

      expect(error).toMatchObject({ code: CHECK_VIOLATION, constraint });
    });

    it('transfer ke akun yang sama ditolak', async () => {
      const user = await createUser(ds);
      const account = await createAccount(ds, user.id);

      const error = await pgError(
        createTransaction(ds, user.id, {
          type: TransactionType.TRANSFER,
          accountId: account.id,
          toAccountId: account.id,
        }),
      );

      expect(error).toMatchObject({
        code: CHECK_VIOLATION,
        constraint: 'CHK_transactions_transfer_distinct',
      });
    });

    it('catatan lebih dari 200 karakter ditolak (varchar(200))', async () => {
      const user = await createUser(ds);

      const error = await pgError(
        createTransaction(ds, user.id, { note: 'x'.repeat(201) }),
      );

      expect(error.code).toBe('22001');
    });

    it('nominal terbesar yang aman (MAX_SAFE_INTEGER) utuh pulang-pergi (D-13)', async () => {
      const user = await createUser(ds);
      const saved = await createTransaction(ds, user.id, {
        amount: Number.MAX_SAFE_INTEGER,
      });

      const reloaded = await ds
        .getRepository(Transaction)
        .findOneByOrFail({ id: saved.id });

      expect(reloaded.amount).toBe(Number.MAX_SAFE_INTEGER);
    });
  });

  describe('FK NO ACTION akun/kategori (D-30, F04-5)', () => {
    it('menghapus akun asal yang masih dirujuk → 23503', async () => {
      const user = await createUser(ds);
      const tx = await createTransaction(ds, user.id);

      const error = await pgError(
        ds.query('DELETE FROM "accounts" WHERE "id" = $1', [tx.accountId]),
      );

      expect(error).toMatchObject({
        code: FOREIGN_KEY_VIOLATION,
        constraint: 'FK_transactions_accountId',
      });
    });

    it('menghapus akun tujuan transfer yang masih dirujuk → 23503', async () => {
      const user = await createUser(ds);
      const tx = await createTransaction(ds, user.id, {
        type: TransactionType.TRANSFER,
      });

      const error = await pgError(
        ds.query('DELETE FROM "accounts" WHERE "id" = $1', [tx.toAccountId]),
      );

      expect(error).toMatchObject({
        code: FOREIGN_KEY_VIOLATION,
        constraint: 'FK_transactions_toAccountId',
      });
    });

    it('menghapus kategori yang masih dirujuk → 23503', async () => {
      const user = await createUser(ds);
      const tx = await createTransaction(ds, user.id);

      const error = await pgError(
        ds.query('DELETE FROM "categories" WHERE "id" = $1', [tx.categoryId]),
      );

      expect(error).toMatchObject({
        code: FOREIGN_KEY_VIOLATION,
        constraint: 'FK_transactions_categoryId',
      });
    });

    it('tombstone (deletedAt terisi) tetap memblokir hapus akun (A-23)', async () => {
      const user = await createUser(ds);
      const tx = await createTransaction(ds, user.id, {
        deletedAt: new Date(),
      });

      const error = await pgError(
        ds.query('DELETE FROM "accounts" WHERE "id" = $1', [tx.accountId]),
      );

      expect(error.code).toBe(FOREIGN_KEY_VIOLATION);
    });

    it('akun tanpa transaksi bisa dihapus', async () => {
      const user = await createUser(ds);
      const account = await createAccount(ds, user.id);

      await ds.query('DELETE FROM "accounts" WHERE "id" = $1', [account.id]);

      const rows = await ds.query<unknown[]>(
        'SELECT 1 FROM "accounts" WHERE "id" = $1',
        [account.id],
      );
      expect(rows).toEqual([]);
    });

    it('transaksi ke akun/kategori yang tidak ada → 23503', async () => {
      const user = await createUser(ds);

      const error = await pgError(
        createTransaction(ds, user.id, { accountId: randomUUID() }),
      );

      expect(error.code).toBe(FOREIGN_KEY_VIOLATION);
    });
  });

  describe('keunikan clientId (K-3)', () => {
    it('clientId sama pada pengguna yang sama → 23505', async () => {
      const user = await createUser(ds);
      const first = await createTransaction(ds, user.id);

      const error = await pgError(
        createTransaction(ds, user.id, { clientId: first.clientId }),
      );

      expect(error).toMatchObject({
        code: UNIQUE_VIOLATION,
        constraint: 'UQ_transactions_userId_clientId',
      });
    });

    it('clientId sama pada pengguna berbeda diperbolehkan', async () => {
      const [a, b] = [await createUser(ds), await createUser(ds)];
      const clientId = randomUUID();

      await createTransaction(ds, a.id, { clientId });

      await expect(
        createTransaction(ds, b.id, { clientId }),
      ).resolves.toMatchObject({ clientId });
    });

    it('sync_receipts: clientId unik per pengguna, status dibatasi, bukan per transaksi', async () => {
      const user = await createUser(ds);
      const receipts = ds.getRepository(SyncReceipt);
      const clientId = randomUUID();
      await receipts.save(
        receipts.create({
          userId: user.id,
          clientId,
          status: 'rejected',
          transactionId: null,
          errors: [{ code: 'notFound', detail: 'x', attr: null }],
        }),
      );

      const duplicate = await pgError(
        receipts.save(
          receipts.create({
            userId: user.id,
            clientId,
            status: 'created',
            transactionId: null,
            errors: null,
          }),
        ),
      );
      const badStatus = await pgError(
        receipts.save(
          receipts.create({
            userId: user.id,
            clientId: randomUUID(),
            status: 'ok' as 'created',
            transactionId: null,
            errors: null,
          }),
        ),
      );

      expect(duplicate).toMatchObject({
        code: UNIQUE_VIOLATION,
        constraint: 'UQ_sync_receipts_userId_clientId',
      });
      expect(badStatus).toMatchObject({
        code: CHECK_VIOLATION,
        constraint: 'CHK_sync_receipts_status',
      });
      const stored = await receipts.findOneByOrFail({ clientId });
      expect(stored.errors).toEqual([
        { code: 'notFound', detail: 'x', attr: null },
      ]);
    });
  });

  describe('syncSeq (K-2, D-27)', () => {
    it('terisi otomatis, naik monoton, dan unik lintas pengguna', async () => {
      const [a, b] = [await createUser(ds), await createUser(ds)];

      const seqs: number[] = [];
      for (const userId of [a.id, b.id, a.id, b.id]) {
        seqs.push((await createTransaction(ds, userId)).syncSeq);
      }

      expect(seqs.every((seq) => Number.isSafeInteger(seq))).toBe(true);
      expect([...seqs].sort((x, y) => x - y)).toEqual(seqs);
      expect(new Set(seqs).size).toBe(seqs.length);
    });

    it('nilai yang sama tidak bisa dipakai dua baris milik pengguna yang sama', async () => {
      const user = await createUser(ds);
      const first = await createTransaction(ds, user.id);

      const error = await pgError(
        createTransaction(ds, user.id, { syncSeq: first.syncSeq }),
      );

      expect(error).toMatchObject({
        code: UNIQUE_VIOLATION,
        constraint: 'UQ_transactions_userId_syncSeq',
      });
    });
  });

  describe('lockUserWrites', () => {
    it('menunda tulis pengguna yang sama sampai transaksi pemegang kunci selesai, tidak memblokir pengguna lain', async () => {
      const [owner, other] = [await createUser(ds), await createUser(ds)];
      const holder = ds.createQueryRunner();
      const sameUser = ds.createQueryRunner();
      const otherUser = ds.createQueryRunner();
      await Promise.all([
        holder.connect(),
        sameUser.connect(),
        otherUser.connect(),
      ]);
      await holder.startTransaction();
      await lockUserWrites(holder.manager, owner.id);

      await otherUser.startTransaction();
      await lockUserWrites(otherUser.manager, other.id);

      await sameUser.startTransaction();
      let acquired = false;
      const waiting = lockUserWrites(sameUser.manager, owner.id).then(() => {
        acquired = true;
      });
      await setTimeout(250);
      const acquiredWhileHeld = acquired;

      await holder.commitTransaction();
      await waiting;

      expect(acquiredWhileHeld).toBe(false);
      expect(acquired).toBe(true);
      await sameUser.commitTransaction();
      await otherUser.commitTransaction();
      await Promise.all([
        holder.release(),
        sameUser.release(),
        otherUser.release(),
      ]);
    });
  });

  describe('sync_receipts → transactions', () => {
    it('menghapus baris transaksi ikut menghapus receipt-nya (cascade)', async () => {
      const user = await createUser(ds);
      const tx = await createTransaction(ds, user.id);
      const receipts = ds.getRepository(SyncReceipt);
      await receipts.save(
        receipts.create({
          userId: user.id,
          clientId: tx.clientId,
          transactionId: tx.id,
          status: 'created',
          errors: null,
        }),
      );

      await ds.query('DELETE FROM "transactions" WHERE "id" = $1', [tx.id]);

      await expect(receipts.countBy({ userId: user.id })).resolves.toBe(0);
    });
  });
});
