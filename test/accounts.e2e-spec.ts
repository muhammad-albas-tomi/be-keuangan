import { NestExpressApplication } from '@nestjs/platform-express';
import { AccountsModule } from 'src/modules/accounts/accounts.module';
import { User } from 'src/modules/users/entities/user.entity';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import { createUser } from './utils/factories';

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
    ]);
    for (const res of responses) {
      expectError(res, 401, 'notAuthenticated', null);
    }
  });

  it('tidak ada rute DELETE di Sprint 1 (K-3)', async () => {
    const account = await createAccount(tokenA);
    const res = await request(http)
      .delete(`/api/v1/accounts/${account.id}`)
      .set(auth(tokenA));
    expect(res.status).toBe(404);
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
