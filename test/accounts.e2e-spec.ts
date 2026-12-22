import { NestExpressApplication } from '@nestjs/platform-express';
import { AccountsModule } from 'src/modules/accounts/accounts.module';
import { User } from 'src/modules/users/entities/user.entity';
import request from 'supertest';
import { App } from 'supertest/types';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { TransactionSource } from 'src/modules/transactions/enums/transaction-source.enum';
import { TransactionType } from 'src/modules/transactions/enums/transaction-type.enum';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
import { RecurringRule } from 'src/modules/recurring/entities/recurring-rule.entity';
import { RecurringFrequency } from 'src/modules/recurring/enums/recurring-frequency.enum';
import { RecurringRuleType } from 'src/modules/recurring/enums/recurring-rule-type.enum';
import { DataSource, DeepPartial } from 'typeorm';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import {
  createAccount as createAccountRow,
  createCategory,
  createTransaction,
  createUser,
} from './utils/factories';
import { createRecurringRule } from './utils/sprint3-factories';

interface AccountBody {
  id: string;
  name: string;
  type: string;
  icon: string;
  openingBalance: number;
  balance: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ErrorBody {
  type: string;
  errors: { code: string; detail: string; attr: string | null }[];
}

const ANY_STRING: unknown = expect.any(String);
const ISO_DATE = expect.stringMatching(
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
) as unknown;
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

describe('Akun / dompet F04 (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;
  let userA: User;
  let userB: User;
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    app = await createTestApp({ imports: [AccountsModule] });
    http = app.getHttpServer();
    ds = app.get(DataSource);
    userA = await createUser(ds);
    userB = await createUser(ds);
    tokenA = signAccessToken(userA);
    tokenB = signAccessToken(userB);
  });

  afterAll(async () => {
    await app.close();
  });

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  const createAccount = async (
    token: string,
    body: Record<string, unknown> = {},
  ): Promise<AccountBody> => {
    const res = await request(http)
      .post('/api/v1/accounts')
      .set(auth(token))
      .send({
        name: `Akun ${Math.random().toString(36).slice(2, 10)}`,
        type: 'cash',
        icon: 'wallet',
        openingBalance: 0,
        ...body,
      });
    expect(res.status).toBe(201);
    return (res.body as { data: AccountBody }).data;
  };

  const expectError = (
    res: request.Response,
    status: number,
    code: string,
    attr: string | null,
  ) => {
    expect(res.status).toBe(status);
    expect((res.body as ErrorBody).errors).toEqual([
      { code, detail: ANY_STRING, attr },
    ]);
  };

  it('tanpa token → 401 notAuthenticated di semua rute', async () => {
    const responses = await Promise.all([
      request(http).get('/api/v1/accounts'),
      request(http).post('/api/v1/accounts').send({}),
      request(http).get(`/api/v1/accounts/${MISSING_ID}`),
      request(http).patch(`/api/v1/accounts/${MISSING_ID}`).send({}),
      request(http).delete(`/api/v1/accounts/${MISSING_ID}`),
    ]);
    for (const res of responses) {
      expectError(res, 401, 'notAuthenticated', null);
    }
  });

  describe('POST /accounts', () => {
    it('201 AccountDto; name di-trim; balance = openingBalance', async () => {
      const res = await request(http)
        .post('/api/v1/accounts')
        .set(auth(tokenA))
        .send({
          name: '  Rekening BCA ',
          type: 'bank',
          icon: 'bank-bca',
          openingBalance: 2500000,
        });

      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        data: {
          id: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
          name: 'Rekening BCA',
          type: 'bank',
          icon: 'bank-bca',
          openingBalance: 2500000,
          balance: 2500000,
          archivedAt: null,
          createdAt: ISO_DATE,
          updatedAt: ISO_DATE,
        },
      });
    });

    it('openingBalance = MAX_SAFE_INTEGER tersimpan utuh (bigint, D-13)', async () => {
      const account = await createAccount(tokenA, {
        openingBalance: Number.MAX_SAFE_INTEGER,
      });
      expect(account.openingBalance).toBe(Number.MAX_SAFE_INTEGER);
      expect(account.balance).toBe(Number.MAX_SAFE_INTEGER);

      const [row] = await ds.query<{ openingBalance: string }[]>(
        `SELECT "openingBalance" FROM accounts WHERE id = $1`,
        [account.id],
      );
      expect(row.openingBalance).toBe(String(Number.MAX_SAFE_INTEGER));
    });

    it.each(['9007199254740992', '1e21', '99999999999999999999'])(
      'openingBalance %s (> MAX_SAFE_INTEGER) → 400 max',
      async (raw) => {
        const res = await request(http)
          .post('/api/v1/accounts')
          .set(auth(tokenA))
          .set('Content-Type', 'application/json')
          .send(
            `{"name":"Besar","type":"cash","icon":"wallet","openingBalance":${raw}}`,
          );
        expectError(res, 400, 'max', 'openingBalance');
        expect((res.body as ErrorBody).type).toBe('validationError');
      },
    );

    it.each<[string, Record<string, unknown>, string, string]>([
      ['type di luar enum', { type: 'credit_card' }, 'isIn', 'type'],
      [
        'openingBalance negatif',
        { openingBalance: -1 },
        'min',
        'openingBalance',
      ],
      [
        'openingBalance pecahan',
        { openingBalance: 10.5 },
        'isInt',
        'openingBalance',
      ],
      ['icon tidak sesuai pola', { icon: 'Wallet!' }, 'matches', 'icon'],
      ['name > 50 karakter', { name: 'x'.repeat(51) }, 'maxLength', 'name'],
      [
        'userId di body',
        { userId: MISSING_ID },
        'whitelistValidation',
        'userId',
      ],
      [
        'archivedAt di body',
        { archivedAt: null },
        'whitelistValidation',
        'archivedAt',
      ],
    ])('%s → 400 %s', async (_label, patch, code, attr) => {
      const res = await request(http)
        .post('/api/v1/accounts')
        .set(auth(tokenA))
        .send({
          name: 'Valid',
          type: 'cash',
          icon: 'wallet',
          openingBalance: 0,
          ...patch,
        });
      expectError(res, 400, code, attr);
    });

    it('nama sama (beda huruf/spasi) milik sendiri → 409 accountNameTaken', async () => {
      await createAccount(tokenA, { name: 'Gopay' });
      const res = await request(http)
        .post('/api/v1/accounts')
        .set(auth(tokenA))
        .send({
          name: ' GOPAY ',
          type: 'ewallet',
          icon: 'gopay',
          openingBalance: 0,
        });

      expectError(res, 409, 'accountNameTaken', 'name');
      expect((res.body as ErrorBody).type).toBe('conflictError');
    });

    it('nama yang sama milik pengguna lain tetap boleh', async () => {
      await createAccount(tokenA, { name: 'Tunai' });
      const account = await createAccount(tokenB, { name: 'Tunai' });
      expect(account.name).toBe('Tunai');
    });

    it('nama akun yang diarsip tetap terpakai (A-2) → 409', async () => {
      const archived = await createAccount(tokenA, { name: 'OVO' });
      await request(http)
        .patch(`/api/v1/accounts/${archived.id}`)
        .set(auth(tokenA))
        .send({ archived: true })
        .expect(200);

      const res = await request(http)
        .post('/api/v1/accounts')
        .set(auth(tokenA))
        .send({ name: 'ovo', type: 'ewallet', icon: 'ovo', openingBalance: 0 });
      expectError(res, 409, 'accountNameTaken', 'name');
    });
  });

  describe('IDOR (D-15): akun pengguna lain = 404', () => {
    let accountA: AccountBody;

    beforeAll(async () => {
      accountA = await createAccount(tokenA, {
        name: 'Rahasia A',
        openingBalance: 777,
      });
    });

    it('GET /accounts/:id milik A oleh B → 404 notFound', async () => {
      const res = await request(http)
        .get(`/api/v1/accounts/${accountA.id}`)
        .set(auth(tokenB));
      expectError(res, 404, 'notFound', 'id');
    });

    it('404 milik orang lain identik dengan 404 id yang tidak ada', async () => {
      const [foreign, missing] = await Promise.all([
        request(http).get(`/api/v1/accounts/${accountA.id}`).set(auth(tokenB)),
        request(http).get(`/api/v1/accounts/${MISSING_ID}`).set(auth(tokenB)),
      ]);
      expect(foreign.status).toBe(missing.status);
      expect((foreign.body as ErrorBody).errors).toEqual(
        (missing.body as ErrorBody).errors,
      );
    });

    it('PATCH milik A oleh B → 404 dan data A tidak berubah', async () => {
      const res = await request(http)
        .patch(`/api/v1/accounts/${accountA.id}`)
        .set(auth(tokenB))
        .send({ name: 'Dibajak', openingBalance: 1, archived: true });
      expectError(res, 404, 'notFound', 'id');

      const check = await request(http)
        .get(`/api/v1/accounts/${accountA.id}`)
        .set(auth(tokenA));
      expect((check.body as { data: AccountBody }).data).toMatchObject({
        name: 'Rahasia A',
        openingBalance: 777,
        archivedAt: null,
      });
    });

    it('DELETE milik A oleh B → 404 dan akun A tetap ada', async () => {
      const res = await request(http)
        .delete(`/api/v1/accounts/${accountA.id}`)
        .set(auth(tokenB));
      expectError(res, 404, 'notFound', 'id');

      const check = await request(http)
        .get(`/api/v1/accounts/${accountA.id}`)
        .set(auth(tokenA));
      expect(check.status).toBe(200);
    });

    it('PATCH body kosong ke akun milik A oleh B → 404', async () => {
      const res = await request(http)
        .patch(`/api/v1/accounts/${accountA.id}`)
        .set(auth(tokenB))
        .send({});
      expectError(res, 404, 'notFound', 'id');
    });

    it('GET /accounts oleh B tidak memuat akun A (status=all)', async () => {
      const res = await request(http)
        .get('/api/v1/accounts?status=all&isPaginate=false')
        .set(auth(tokenB));
      expect(res.status).toBe(200);
      const ids = (res.body as { data: AccountBody[] }).data.map((a) => a.id);
      expect(ids).not.toContain(accountA.id);
    });

    it('PATCH dengan userId di body → 400 whitelistValidation', async () => {
      const res = await request(http)
        .patch(`/api/v1/accounts/${accountA.id}`)
        .set(auth(tokenA))
        .send({ userId: userB.id });
      expectError(res, 400, 'whitelistValidation', 'userId');
    });

    it('id bukan UUID → 400 isUuid', async () => {
      const res = await request(http)
        .get('/api/v1/accounts/123')
        .set(auth(tokenA));
      expectError(res, 400, 'isUuid', 'id');
    });
  });

  describe('PATCH /accounts/:id', () => {
    it('ubah field; balance mengikuti openingBalance', async () => {
      const account = await createAccount(tokenA, { openingBalance: 1000 });
      const res = await request(http)
        .patch(`/api/v1/accounts/${account.id}`)
        .set(auth(tokenA))
        .send({
          name: 'Dana Darurat',
          type: 'bank',
          icon: 'piggy-bank',
          openingBalance: 5000000,
        });

      expect(res.status).toBe(200);
      expect((res.body as { data: AccountBody }).data).toMatchObject({
        id: account.id,
        name: 'Dana Darurat',
        type: 'bank',
        icon: 'piggy-bank',
        openingBalance: 5000000,
        balance: 5000000,
        archivedAt: null,
      });
    });

    it('ganti huruf besar/kecil nama sendiri → 200', async () => {
      const account = await createAccount(tokenA, { name: 'jago' });
      const res = await request(http)
        .patch(`/api/v1/accounts/${account.id}`)
        .set(auth(tokenA))
        .send({ name: 'Jago' });
      expect(res.status).toBe(200);
      expect((res.body as { data: AccountBody }).data.name).toBe('Jago');
    });

    it('rename ke nama akun lain milik sendiri → 409 accountNameTaken', async () => {
      await createAccount(tokenA, { name: 'Mandiri' });
      const other = await createAccount(tokenA, { name: 'BNI' });
      const res = await request(http)
        .patch(`/api/v1/accounts/${other.id}`)
        .set(auth(tokenA))
        .send({ name: 'mandiri' });
      expectError(res, 409, 'accountNameTaken', 'name');
    });

    it.each<[Record<string, unknown>, string, string]>([
      [{ type: 'crypto' }, 'isIn', 'type'],
      [{ openingBalance: 9007199254740992 }, 'max', 'openingBalance'],
      [{ name: null }, 'isNotEmpty', 'name'],
      [{ archived: 'yes' }, 'isBoolean', 'archived'],
    ])('%p → 400 %s', async (body, code, attr) => {
      const account = await createAccount(tokenA);
      const res = await request(http)
        .patch(`/api/v1/accounts/${account.id}`)
        .set(auth(tokenA))
        .send(body);
      expectError(res, 400, code, attr);
    });

    it('arsip idempoten: archivedAt pertama dipertahankan; buka arsip → null', async () => {
      const account = await createAccount(tokenA);
      const patch = (archived: boolean) =>
        request(http)
          .patch(`/api/v1/accounts/${account.id}`)
          .set(auth(tokenA))
          .send({ archived });

      const first = await patch(true);
      expect(first.status).toBe(200);
      const archivedAt = (first.body as { data: AccountBody }).data.archivedAt;
      expect(archivedAt).toEqual(ISO_DATE);

      const second = await patch(true);
      expect(second.status).toBe(200);
      expect((second.body as { data: AccountBody }).data.archivedAt).toBe(
        archivedAt,
      );

      const unarchived = await patch(false);
      expect(unarchived.status).toBe(200);
      expect(
        (unarchived.body as { data: AccountBody }).data.archivedAt,
      ).toBeNull();

      const again = await patch(false);
      expect(again.status).toBe(200);
      expect((again.body as { data: AccountBody }).data.archivedAt).toBeNull();
    });
  });

  describe('saldo F04-4', () => {
    let user: User;
    let token: string;

    beforeAll(async () => {
      user = await createUser(ds);
      token = signAccessToken(user);
    });

    const tx = (
      accountId: string,
      overrides: DeepPartial<Transaction>,
      owner: string = user.id,
    ) => createTransaction(ds, owner, { accountId, ...overrides });

    const balanceOf = async (id: string) => {
      const res = await request(http)
        .get(`/api/v1/accounts/${id}`)
        .set(auth(token));
      expect(res.status).toBe(200);
      return (res.body as { data: AccountBody }).data.balance;
    };

    it('awal + pemasukan − pengeluaran ± transfer ± penyesuaian; tombstone diabaikan', async () => {
      const wallet = await createAccountRow(ds, user.id, {
        openingBalance: 100_000,
      });
      const bank = await createAccountRow(ds, user.id);
      const category = await createCategory(ds, user.id);
      const expense = { categoryId: category.id };

      await tx(wallet.id, { type: TransactionType.INCOME, amount: 50_000 });
      await tx(wallet.id, { ...expense, amount: 20_000 });
      // transfer keluar dari wallet dan transfer masuk ke wallet
      await tx(wallet.id, {
        type: TransactionType.TRANSFER,
        toAccountId: bank.id,
        amount: 10_000,
      });
      await tx(bank.id, {
        type: TransactionType.TRANSFER,
        toAccountId: wallet.id,
        amount: 5_000,
      });
      // penyesuaian saldo (D-10): income menambah, expense mengurangi
      await tx(wallet.id, {
        type: TransactionType.INCOME,
        source: TransactionSource.ADJUSTMENT,
        amount: 3_000,
      });
      await tx(wallet.id, {
        type: TransactionType.EXPENSE,
        source: TransactionSource.ADJUSTMENT,
        amount: 1_000,
      });
      // tombstone (semua bentuk) tidak dihitung
      const deletedAt = new Date();
      await tx(wallet.id, { ...expense, amount: 999_999, deletedAt });
      await tx(wallet.id, {
        type: TransactionType.INCOME,
        amount: 888_888,
        deletedAt,
      });
      await tx(wallet.id, {
        type: TransactionType.TRANSFER,
        toAccountId: bank.id,
        amount: 777_777,
        deletedAt,
      });
      await tx(bank.id, {
        type: TransactionType.TRANSFER,
        toAccountId: wallet.id,
        amount: 666_666,
        deletedAt,
      });

      // 100.000 + 50.000 − 20.000 − 10.000 + 5.000 + 3.000 − 1.000
      expect(await balanceOf(wallet.id)).toBe(127_000);
      // 0 + 10.000 (transfer masuk) − 5.000 (transfer keluar)
      expect(await balanceOf(bank.id)).toBe(5_000);
    });

    it('saldo boleh negatif; openingBalance yang di-PATCH menggeser saldo (K-9 a)', async () => {
      const account = await createAccountRow(ds, user.id, {
        openingBalance: 1_000,
      });
      await tx(account.id, {
        categoryId: (await createCategory(ds, user.id)).id,
        amount: 4_000,
      });
      expect(await balanceOf(account.id)).toBe(-3_000);

      const res = await request(http)
        .patch(`/api/v1/accounts/${account.id}`)
        .set(auth(token))
        .send({ openingBalance: 10_000 });
      expect(res.status).toBe(200);
      expect((res.body as { data: AccountBody }).data).toMatchObject({
        openingBalance: 10_000,
        balance: 6_000,
      });
    });

    it('transaksi pengguna lain tidak ikut terhitung', async () => {
      const account = await createAccountRow(ds, user.id, {
        openingBalance: 500,
      });
      await ds.getRepository(Transaction).save(
        ds.getRepository(Transaction).create({
          userId: userB.id,
          accountId: account.id,
          type: TransactionType.INCOME,
          source: TransactionSource.MANUAL,
          amount: 9_999,
          occurredOn: '2026-12-21',
          occurredAt: new Date('2026-12-21T05:00:00.000Z'),
          clientId: randomUUID(),
        }),
      );
      expect(await balanceOf(account.id)).toBe(500);
    });

    it('daftar: saldo tiap akun di halaman benar (satu agregat)', async () => {
      const listUser = await createUser(ds);
      const listToken = signAccessToken(listUser);
      const a = await createAccountRow(ds, listUser.id, {
        name: 'A',
        openingBalance: 1_000,
      });
      const b = await createAccountRow(ds, listUser.id, {
        name: 'B',
        openingBalance: 2_000,
      });
      const c = await createAccountRow(ds, listUser.id, { name: 'C' });
      await createTransaction(ds, listUser.id, {
        accountId: a.id,
        type: TransactionType.TRANSFER,
        toAccountId: b.id,
        amount: 300,
      });
      await createTransaction(ds, listUser.id, {
        accountId: b.id,
        type: TransactionType.INCOME,
        amount: 50,
      });

      const res = await request(http)
        .get('/api/v1/accounts?orderBy=name:ASC')
        .set(auth(listToken));
      expect(res.status).toBe(200);
      expect(
        (res.body as { data: AccountBody[] }).data.map((x) => [
          x.id,
          x.balance,
        ]),
      ).toEqual([
        [a.id, 700],
        [b.id, 2_350],
        [c.id, 0],
      ]);
    });
  });

  describe('DELETE /accounts/:id', () => {
    let user: User;
    let token: string;

    beforeAll(async () => {
      user = await createUser(ds);
      token = signAccessToken(user);
    });

    const del = (id: string) =>
      request(http).delete(`/api/v1/accounts/${id}`).set(auth(token));
    const get = (id: string) =>
      request(http).get(`/api/v1/accounts/${id}`).set(auth(token));

    it('akun tanpa transaksi → 204 tanpa body, lalu GET → 404 dan baris hilang', async () => {
      const account = await createAccount(token, { name: 'Sementara' });
      const res = await del(account.id);
      expect(res.status).toBe(204);
      expect(res.body).toEqual({});
      expectError(await get(account.id), 404, 'notFound', 'id');

      const rows = await ds.query<unknown[]>(
        `SELECT 1 FROM accounts WHERE id = $1`,
        [account.id],
      );
      expect(rows).toHaveLength(0);
      // nama bebas dipakai lagi (indeks unik ikut terlepas)
      await createAccount(token, { name: 'Sementara' });
    });

    it('akun diarsip tanpa transaksi tetap bisa dihapus', async () => {
      const account = await createAccount(token);
      await request(http)
        .patch(`/api/v1/accounts/${account.id}`)
        .set(auth(token))
        .send({ archived: true })
        .expect(200);
      expect((await del(account.id)).status).toBe(204);
    });

    it('hapus dua kali → 404 kedua kali; id tak dikenal → 404; bukan UUID → 400', async () => {
      const account = await createAccount(token);
      expect((await del(account.id)).status).toBe(204);
      expectError(await del(account.id), 404, 'notFound', 'id');
      expectError(await del(MISSING_ID), 404, 'notFound', 'id');
      expectError(
        await request(http).delete('/api/v1/accounts/123').set(auth(token)),
        400,
        'isUuid',
        'id',
      );
    });

    it.each<
      [string, (accountId: string, otherId: string) => DeepPartial<Transaction>]
    >([
      ['sebagai accountId (aktif)', (accountId) => ({ accountId })],
      [
        'hanya tombstone sebagai accountId',
        (accountId) => ({ accountId, deletedAt: new Date() }),
      ],
      [
        'hanya sebagai toAccountId (transfer masuk)',
        (toAccountId, accountId) => ({
          accountId,
          toAccountId,
          type: TransactionType.TRANSFER,
        }),
      ],
      [
        'hanya tombstone sebagai toAccountId',
        (toAccountId, accountId) => ({
          accountId,
          toAccountId,
          type: TransactionType.TRANSFER,
          deletedAt: new Date(),
        }),
      ],
    ])(
      '%s → 409 accountHasTransactions dan akun tetap ada',
      async (_label, build) => {
        const account = await createAccountRow(ds, user.id);
        const other = await createAccountRow(ds, user.id);
        await createTransaction(ds, user.id, build(account.id, other.id));

        const res = await del(account.id);
        expectError(res, 409, 'accountHasTransactions', 'id');
        expect((res.body as ErrorBody).type).toBe('conflictError');
        expect((await get(account.id)).status).toBe(200);
      },
    );

    it('arsip adalah jalan keluar dari 409: akun bertransaksi bisa diarsip', async () => {
      const account = await createAccountRow(ds, user.id);
      await createTransaction(ds, user.id, { accountId: account.id });
      expectError(await del(account.id), 409, 'accountHasTransactions', 'id');
      const res = await request(http)
        .patch(`/api/v1/accounts/${account.id}`)
        .set(auth(token))
        .send({ archived: true });
      expect(res.status).toBe(200);
    });

    it('balapan: insert transaksi yang belum commit menahan DELETE, lalu 23503 → 409 (B4)', async () => {
      const account = await createAccountRow(ds, user.id);
      const category = await createCategory(ds, user.id);
      const runner = ds.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      try {
        // Penulis tanpa `lockUserWrites`: FK memegang kunci pada baris akun hingga commit.
        await runner.manager.insert(Transaction, {
          userId: user.id,
          accountId: account.id,
          categoryId: category.id,
          type: TransactionType.EXPENSE,
          source: TransactionSource.MANUAL,
          amount: 1_000,
          occurredOn: '2026-12-21',
          occurredAt: new Date('2026-12-21T05:00:00.000Z'),
          clientId: randomUUID(),
        });

        const pending = del(account.id).then((res) => res);
        // DELETE sudah lolos cek EXISTS (baris belum terlihat) dan menunggu kunci baris akun.
        await sleep(500);
        await runner.commitTransaction();

        expectError(await pending, 409, 'accountHasTransactions', 'id');
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
      }
      expect((await get(account.id)).status).toBe(200);
    });

    describe('aturan berulang (kontrak S3 §3)', () => {
      it.each<[string, DeepPartial<RecurringRule>]>([
        ['aktif', {}],
        ['dijeda', { pausedAt: new Date(), nextRunOn: null }],
        ['pemasukan', { type: RecurringRuleType.INCOME }],
      ])(
        'akun dirujuk aturan %s → 409 accountHasRecurringRules dan akun tetap ada',
        async (_label, overrides) => {
          const account = await createAccountRow(ds, user.id);
          await createRecurringRule(ds, {
            userId: user.id,
            accountId: account.id,
            ...overrides,
          });

          const res = await del(account.id);
          expectError(res, 409, 'accountHasRecurringRules', 'id');
          expect((res.body as ErrorBody).type).toBe('conflictError');
          expect((await get(account.id)).status).toBe(200);
        },
      );

      it('akun tanpa aturan → 204 walau akun lain dirujuk aturan', async () => {
        const used = await createAccountRow(ds, user.id);
        await createRecurringRule(ds, { userId: user.id, accountId: used.id });
        const free = await createAccountRow(ds, user.id);

        expect((await del(free.id)).status).toBe(204);
        expect((await get(used.id)).status).toBe(200);
      });

      it('setelah aturan dihapus → 204', async () => {
        const account = await createAccountRow(ds, user.id);
        const rule = await createRecurringRule(ds, {
          userId: user.id,
          accountId: account.id,
        });
        expectError(
          await del(account.id),
          409,
          'accountHasRecurringRules',
          'id',
        );

        await ds.getRepository(RecurringRule).delete({ id: rule.id });

        expect((await del(account.id)).status).toBe(204);
        expectError(await get(account.id), 404, 'notFound', 'id');
      });

      it('transaksi dan aturan sekaligus → accountHasTransactions dicek lebih dulu', async () => {
        const account = await createAccountRow(ds, user.id);
        await createTransaction(ds, user.id, { accountId: account.id });
        await createRecurringRule(ds, {
          userId: user.id,
          accountId: account.id,
        });

        expectError(await del(account.id), 409, 'accountHasTransactions', 'id');
      });

      it('IDOR: akun pengguna lain yang dirujuk aturan → 404, bukan 409', async () => {
        const foreign = await createAccountRow(ds, userB.id);
        await createRecurringRule(ds, {
          userId: userB.id,
          accountId: foreign.id,
        });

        expectError(await del(foreign.id), 404, 'notFound', 'id');
        const rows = await ds.query<unknown[]>(
          `SELECT 1 FROM accounts WHERE id = $1`,
          [foreign.id],
        );
        expect(rows).toHaveLength(1);
      });

      it('balapan: insert aturan yang belum commit menahan DELETE, lalu 23503 → 409 (bukan 500)', async () => {
        const account = await createAccountRow(ds, user.id);
        const runner = ds.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
          // Penulis tanpa `lockUserWrites`: FK memegang kunci pada baris akun hingga commit.
          await runner.manager.insert(RecurringRule, {
            userId: user.id,
            name: 'Gaji',
            type: RecurringRuleType.INCOME,
            accountId: account.id,
            categoryId: null,
            amount: 1_000,
            frequency: RecurringFrequency.DAILY,
            dayOfWeek: null,
            dayOfMonth: null,
            startOn: '2027-01-01',
            nextRunOn: '2027-01-01',
          });

          const pending = del(account.id).then((res) => res);
          // DELETE sudah lolos cek EXISTS (baris belum terlihat) dan menunggu kunci baris akun.
          await sleep(500);
          await runner.commitTransaction();

          expectError(await pending, 409, 'accountHasRecurringRules', 'id');
        } finally {
          if (runner.isTransactionActive) await runner.rollbackTransaction();
          await runner.release();
        }
        expect((await get(account.id)).status).toBe(200);
      });
    });
  });

  describe('GET /accounts', () => {
    let user: User;
    let token: string;
    let active: AccountBody;
    let archived: AccountBody;

    beforeAll(async () => {
      user = await createUser(ds);
      token = signAccessToken(user);
      active = await createAccount(token, {
        name: 'Aktif',
        openingBalance: 10,
      });
      archived = await createAccount(token, { name: 'Lama' });
      await request(http)
        .patch(`/api/v1/accounts/${archived.id}`)
        .set(auth(token))
        .send({ archived: true })
        .expect(200);
    });

    const list = (query: string) =>
      request(http).get(`/api/v1/accounts${query}`).set(auth(token));
    const ids = (res: request.Response) =>
      (res.body as { data: AccountBody[] }).data.map((a) => a.id);

    it('default status=active; meta paginasi', async () => {
      const res = await list('');
      expect(res.status).toBe(200);
      expect(ids(res)).toEqual([active.id]);
      expect(res.body).toMatchObject({
        data: [{ balance: 10, openingBalance: 10 }],
        meta: { page: 1, totalPage: 1, totalData: 1 },
      });
    });

    it.each([
      ['archived', () => [archived.id]],
      ['all', () => [active.id, archived.id].sort()],
    ])('status=%s', async (status, expected) => {
      const res = await list(`?status=${status}&orderBy=name:ASC`);
      expect(res.status).toBe(200);
      expect([...ids(res)].sort()).toEqual(expected());
    });

    it('orderBy name:ASC + paginasi', async () => {
      const res = await list('?status=all&orderBy=name:ASC&limit=1&page=2');
      expect(res.status).toBe(200);
      expect(ids(res)).toEqual([archived.id]);
      expect(res.body).toMatchObject({
        meta: { page: 2, totalPage: 2, totalData: 2 },
      });
    });

    it('orderBy di luar whitelist → 400 isIn', async () => {
      const res = await list('?orderBy=balance:ASC');
      expect(res.status).toBe(400);
      // `.flat()`: UserScopedService (G1) saat ini menghasilkan `errors` bersarang; sudah dilaporkan.
      expect(((res.body as ErrorBody).errors as unknown[]).flat()).toEqual([
        { code: 'isIn', detail: ANY_STRING, attr: 'orderBy' },
      ]);
    });

    it.each<[string, string, string]>([
      ['?status=deleted', 'isIn', 'status'],
      ['?search=x', 'whitelistValidation', 'search'],
      ['?limit=101', 'max', 'limit'],
    ])('%s → 400 %s', async (query, code, attr) => {
      expectError(await list(query), 400, code, attr);
    });
  });
});
