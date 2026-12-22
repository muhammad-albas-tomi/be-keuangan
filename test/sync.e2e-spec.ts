import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { NestExpressApplication } from '@nestjs/platform-express';
import { lockUserWrites } from 'src/common/database/user-lock';
import { SyncModule } from 'src/modules/sync/sync.module';
import { SyncReceipt } from 'src/modules/sync/entities/sync-receipt.entity';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
import { TransactionWriter } from 'src/modules/transactions/transaction-writer.service';
import { User } from 'src/modules/users/entities/user.entity';
import { toLocalDate } from 'src/shared/budget-engine/budget-engine';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, DeepPartial } from 'typeorm';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import { createAccount, createCategory, createUser } from './utils/factories';

interface TransactionBody {
  id: string;
  clientId: string;
  source: string;
  accountId: string;
  amount: number;
  occurredAt: string;
  version: number;
  deletedAt: string | null;
  note: string | null;
}

interface ResultBody {
  clientId: string;
  id: string;
  status: string;
  transaction: TransactionBody | null;
  errors: { code: string; detail: string; attr: string | null }[] | null;
}

interface PullBody {
  data: (TransactionBody & { syncSeq?: unknown })[];
  meta: { nextCursor: string; hasMore: boolean };
}

interface ErrorBody {
  type: string;
  errors: { code: string; detail: string; attr: string | null }[];
}

interface Op {
  clientId: string;
  id: string;
  baseVersion: number | null;
  data?: Record<string, unknown>;
  deleted?: true;
}

/** `Promise.withResolvers` belum ada di lib ES2023 proyek. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

/** Galat per atribut dari body error (`supertest` mengetik body sebagai `any`). */
const errorsOf = (response: request.Response): ErrorBody['errors'] => {
  // `supertest` mengetik body sebagai `any`; bentuknya dijamin kontrak §3.
  const body = response.body as ErrorBody;
  return body.errors;
};

describe('Sinkron transaksi F05-6 (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;
  let writer: TransactionWriter;

  beforeAll(async () => {
    app = await createTestApp({ imports: [SyncModule] });
    http = app.getHttpServer();
    ds = app.get(DataSource);
    writer = app.get(TransactionWriter, { strict: false });
  });

  afterAll(async () => {
    await app.close();
  });

  const authOf = (user: Pick<User, 'id' | 'email'>) =>
    `Bearer ${signAccessToken({ id: user.id, email: user.email })}`;

  const push = (auth: string, operations: unknown) =>
    request(http)
      .post('/api/v1/sync/transactions')
      .set('Authorization', auth)
      .send({ operations });

  const pushOk = async (auth: string, operations: unknown[]) => {
    const response = await push(auth, operations).expect(200);
    // `supertest` mengetik body sebagai `any`; bentuknya dijamin kontrak §3.
    const body = response.body as { data: ResultBody[] };
    return body.data;
  };

  const pull = (auth: string, query: Record<string, string | number> = {}) =>
    request(http)
      .get('/api/v1/sync/transactions')
      .query(query)
      .set('Authorization', auth);

  const pullOk = async (
    auth: string,
    query: Record<string, string | number> = {},
  ): Promise<PullBody> => {
    const response = await pull(auth, query).expect(200);
    // `supertest` mengetik body sebagai `any`; bentuknya dijamin kontrak §3.
    const body = response.body as PullBody;
    return body;
  };

  /** Tarik semua halaman dari kursor awal; mengembalikan semua baris berurutan. */
  const pullAll = async (auth: string, limit: number, from?: string) => {
    const rows: PullBody['data'] = [];
    let cursor = from;
    for (let page = 0; page < 1000; page++) {
      const body = await pullOk(auth, cursor ? { cursor, limit } : { limit });
      rows.push(...body.data);
      cursor = body.meta.nextCursor;
      if (!body.meta.hasMore) return rows;
    }
    throw new Error('pull tidak berhenti');
  };

  const rowOf = (id: string) =>
    ds.getRepository(Transaction).findOneOrFail({
      where: { id },
      withDeleted: true,
    });
  const countRows = (userId: string) =>
    ds
      .getRepository(Transaction)
      .count({ where: { userId }, withDeleted: true });
  const countReceipts = (userId: string) =>
    ds.getRepository(SyncReceipt).count({ where: { userId } });

  async function seed(userOverrides: DeepPartial<User> = {}) {
    const user = await createUser(ds, userOverrides);
    const account = await createAccount(ds, user.id);
    const category = await createCategory(ds, user.id);
    const today = toLocalDate({
      instant: new Date().toISOString(),
      timeZone: user.timezone,
    });
    const data = (overrides: Record<string, unknown> = {}) => ({
      type: 'expense',
      source: 'manual',
      accountId: account.id,
      toAccountId: null,
      categoryId: category.id,
      amount: 25_000,
      occurredOn: today,
      occurredAt: '2026-12-21T12:30:00+07:00',
      note: null,
      ...overrides,
    });
    const create = (
      overrides: Record<string, unknown> = {},
      id: string = randomUUID(),
    ): Op => ({
      clientId: randomUUID(),
      id,
      baseVersion: null,
      data: data(overrides),
    });
    const update = (
      id: string,
      baseVersion: number,
      overrides: Record<string, unknown> = {},
    ): Op => ({
      clientId: randomUUID(),
      id,
      baseVersion,
      data: data(overrides),
    });
    const remove = (id: string, baseVersion: number | null = null): Op => ({
      clientId: randomUUID(),
      id,
      baseVersion,
      deleted: true,
    });
    return {
      user,
      account,
      category,
      auth: authOf(user),
      data,
      create,
      update,
      remove,
    };
  }

  /** Tunggu sampai ada sesi yang antre menunggu advisory lock (deterministik, tanpa tidur buta). */
  async function waitForLockWaiter() {
    for (let attempt = 0; attempt < 500; attempt++) {
      const [{ waiting }] = await ds.query<{ waiting: string }[]>(
        `SELECT count(*) AS waiting FROM pg_locks
         WHERE locktype = 'advisory' AND NOT granted`,
      );
      if (Number(waiting) > 0) return;
      await sleep(10);
    }
    throw new Error('tidak ada sesi yang menunggu kunci pengguna');
  }

  describe('push: status per operasi', () => {
    it('create → created (version 1, baris lengkap); update → updated (version + 1, keadaan penuh); hapus → deleted (tombstone)', async () => {
      const { auth, create, update, remove, account } = await seed();
      const first = create({ amount: 1_000, note: 'awal' });

      const [created] = await pushOk(auth, [first]);
      expect(created).toMatchObject({
        clientId: first.clientId,
        id: first.id,
        status: 'created',
        errors: null,
        transaction: {
          id: first.id,
          clientId: first.clientId,
          accountId: account.id,
          amount: 1_000,
          version: 1,
          deletedAt: null,
          note: 'awal',
        },
      });

      const [updated] = await pushOk(auth, [
        update(first.id, 1, { amount: 2_000, note: null }),
      ]);
      expect(updated.status).toBe('updated');
      expect(updated.transaction).toMatchObject({
        id: first.id,
        // clientId baris tetap clientId create (K-3: jaring pengaman unik per pengguna)
        clientId: first.clientId,
        amount: 2_000,
        version: 2,
        note: null,
      });

      const [deleted] = await pushOk(auth, [remove(first.id)]);
      expect(deleted.status).toBe('deleted');
      expect(deleted.transaction).toMatchObject({ version: 3 });
      expect(deleted.transaction?.deletedAt).toEqual(expect.any(String));
    });

    it('urutan hasil = urutan permintaan, termasuk operasi rusak di tengah yang tidak memblokir yang lain', async () => {
      const { user, auth, create, update } = await seed();
      const a = create();
      const b = create();
      const brokenWithClientId = {
        clientId: randomUUID(),
        id: 'bukan-uuid',
        baseVersion: null,
        data: {},
      };
      const missingRow = update(randomUUID(), 1);
      const c = create();

      const results = await pushOk(auth, [
        a,
        'bukan objek',
        null,
        {},
        brokenWithClientId,
        b,
        missingRow,
        c,
      ]);

      expect(results.map(({ status }) => status)).toEqual([
        'created',
        'rejected',
        'rejected',
        'rejected',
        'rejected',
        'created',
        'rejected',
        'created',
      ]);
      expect(results[0].clientId).toBe(a.clientId);
      expect(results[4]).toMatchObject({
        clientId: brokenWithClientId.clientId,
        id: 'bukan-uuid',
        transaction: null,
      });
      expect(results[4].errors?.length).toBeGreaterThan(0);
      expect(results[5].clientId).toBe(b.clientId);
      expect(results[6]).toMatchObject({
        clientId: missingRow.clientId,
        errors: [expect.objectContaining({ code: 'notFound', attr: 'id' })],
      });
      expect(results[7].clientId).toBe(c.clientId);
      expect(await countRows(user.id)).toBe(3);
    });

    it('syncSeq naik mengikuti urutan operasi dalam batch', async () => {
      const { user, auth, create } = await seed();
      const ops = [create(), create(), create()];

      await pushOk(auth, ops);

      const seqs = await Promise.all(
        ops.map(async ({ id }) => (await rowOf(id)).syncSeq),
      );
      expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
      expect(new Set(seqs).size).toBe(3);
      expect(await countRows(user.id)).toBe(3);
    });
  });

  describe('idempotensi: sync_receipts (K-3)', () => {
    it('kirim ulang batch yang sama → duplicate, tanpa baris baru, version dan syncSeq tidak bergeser', async () => {
      const { user, auth, create, update, remove } = await seed();
      const kept = create({ amount: 100 });
      const gone = create({ amount: 200 });
      const batch = [
        kept,
        gone,
        update(kept.id, 1, { amount: 150 }),
        remove(gone.id),
        update(randomUUID(), 1),
      ];

      const first = await pushOk(auth, batch);
      expect(first.map(({ status }) => status)).toEqual([
        'created',
        'created',
        'updated',
        'deleted',
        'rejected',
      ]);
      const before = await Promise.all(
        [kept.id, gone.id].map(async (id) => {
          const { version, syncSeq } = await rowOf(id);
          return { version, syncSeq };
        }),
      );

      const replay = await pushOk(auth, batch);

      expect(replay.map(({ status }) => status)).toEqual([
        'duplicate',
        'duplicate',
        'duplicate',
        'duplicate',
        'rejected',
      ]);
      // Baris yang dikembalikan = keadaan server terkini (bukan salinan hasil awal).
      expect(replay[0].transaction).toMatchObject({ amount: 150, version: 2 });
      expect(replay[3].transaction?.deletedAt).toEqual(expect.any(String));
      // Hasil `rejected` diulang apa adanya, termasuk errors.
      expect(replay[4].errors).toEqual(first[4].errors);
      expect(await countRows(user.id)).toBe(2);
      expect(await countReceipts(user.id)).toBe(5);
      const after = await Promise.all(
        [kept.id, gone.id].map(async (id) => {
          const { version, syncSeq } = await rowOf(id);
          return { version, syncSeq };
        }),
      );
      expect(after).toEqual(before);
    });

    it('update yang dikirim ulang setelah perubahan lain → duplicate + baris terkini, bukan konflik dan tidak diterapkan dua kali', async () => {
      const { auth, create, update } = await seed();
      const row = create({ amount: 10 });
      await pushOk(auth, [row]);
      const firstEdit = update(row.id, 1, { amount: 20 });
      await pushOk(auth, [firstEdit]);
      await pushOk(auth, [update(row.id, 2, { amount: 30 })]);

      const [replay] = await pushOk(auth, [firstEdit]);

      expect(replay.status).toBe('duplicate');
      expect(replay.transaction).toMatchObject({ amount: 30, version: 3 });
      expect((await rowOf(row.id)).version).toBe(3);
    });

    it('receipt untuk rejected: kirim ulang tetap rejected walau keadaan server sudah berubah', async () => {
      const { auth, create, update } = await seed();
      const rowId = randomUUID();
      const early = update(rowId, 1, { amount: 777 });
      const [rejected] = await pushOk(auth, [early]);
      expect(rejected).toMatchObject({
        status: 'rejected',
        transaction: null,
        errors: [expect.objectContaining({ code: 'notFound' })],
      });
      await pushOk(auth, [create({ amount: 5 }, rowId)]);

      const [replay] = await pushOk(auth, [early]);

      expect(replay).toMatchObject({
        status: 'rejected',
        errors: rejected.errors,
        transaction: null,
      });
      // Update lama tidak boleh diterapkan diam-diam ke baris yang baru ada.
      expect(await rowOf(rowId)).toMatchObject({ amount: 5, version: 1 });
    });

    it('receipt untuk conflict: hasil awal diulang, update tidak diterapkan belakangan', async () => {
      const { auth, create, update } = await seed();
      const row = create({ amount: 1 });
      await pushOk(auth, [row, update(row.id, 1, { amount: 2 })]);
      const stale = update(row.id, 1, { amount: 999 });
      const [conflict] = await pushOk(auth, [stale]);
      expect(conflict.status).toBe('conflict');

      const [replay] = await pushOk(auth, [stale]);

      expect(replay.status).toBe('conflict');
      expect(replay.transaction).toMatchObject({ amount: 2, version: 2 });
      expect((await rowOf(row.id)).amount).toBe(2);
    });

    it('clientId ganda dalam satu batch: yang kedua duplicate dan tidak membuat baris', async () => {
      const { user, auth, create } = await seed();
      const first = create({ amount: 11 });
      const second = { ...create({ amount: 22 }), clientId: first.clientId };

      const [a, b] = await pushOk(auth, [first, second]);

      expect(a.status).toBe('created');
      expect(b.status).toBe('duplicate');
      expect(b.transaction).toMatchObject({ id: first.id, amount: 11 });
      expect(await countRows(user.id)).toBe(1);
      expect(await countReceipts(user.id)).toBe(1);
    });
  });

  describe('konflik', () => {
    it('baseVersion basi → conflict + baris server (server menang), baris dan syncSeq tidak berubah', async () => {
      const { auth, create, update } = await seed();
      const row = create({ amount: 100 });
      await pushOk(auth, [row, update(row.id, 1, { amount: 200 })]);
      const before = await rowOf(row.id);

      const [conflict] = await pushOk(auth, [
        update(row.id, 1, { amount: 999 }),
      ]);

      expect(conflict.status).toBe('conflict');
      expect(conflict.transaction).toMatchObject({ amount: 200, version: 2 });
      const after = await rowOf(row.id);
      expect(after.amount).toBe(200);
      expect(after.syncSeq).toBe(before.syncSeq);
      // Dengan versi yang benar, perubahan berikutnya diterima.
      const [ok] = await pushOk(auth, [update(row.id, 2, { amount: 300 })]);
      expect(ok).toMatchObject({
        status: 'updated',
        transaction: { amount: 300, version: 3 },
      });
    });

    it('baseVersion di depan server juga conflict (bukan updated)', async () => {
      const { auth, create, update } = await seed();
      const row = create();
      await pushOk(auth, [row]);

      const [result] = await pushOk(auth, [update(row.id, 5)]);

      expect(result.status).toBe('conflict');
      expect((await rowOf(row.id)).version).toBe(1);
    });

    it('create dengan id yang sudah ada milik pengguna ini → conflict + baris server, tidak menimpa', async () => {
      const { user, auth, create } = await seed();
      const original = create({ amount: 111 });
      await pushOk(auth, [original]);

      const [result] = await pushOk(auth, [
        create({ amount: 999 }, original.id),
      ]);

      expect(result.status).toBe('conflict');
      expect(result.transaction).toMatchObject({
        id: original.id,
        clientId: original.clientId,
        amount: 111,
        version: 1,
      });
      expect(await countRows(user.id)).toBe(1);
    });

    it('hapus menang: update atas baris terhapus → conflict + tombstone, baris tetap terhapus', async () => {
      const { auth, create, update, remove } = await seed();
      const row = create({ amount: 100 });
      await pushOk(auth, [row, remove(row.id)]);

      // baseVersion cocok sekalipun (versi server 2): hapus tetap menang.
      const [stale, matching] = await pushOk(auth, [
        update(row.id, 1, { amount: 1 }),
        update(row.id, 2, { amount: 2 }),
      ]);

      for (const result of [stale, matching]) {
        expect(result.status).toBe('conflict');
        expect(result.transaction?.deletedAt).toEqual(expect.any(String));
        expect(result.transaction).toMatchObject({ amount: 100, version: 2 });
      }
      expect(await rowOf(row.id)).toMatchObject({ amount: 100, version: 2 });
    });

    it('edit vs hapus: hapus mengabaikan baseVersion basi dan menang atas edit yang lebih dulu', async () => {
      const { auth, create, update, remove } = await seed();
      const row = create();
      await pushOk(auth, [row, update(row.id, 1, { amount: 5 })]);

      const [deleted] = await pushOk(auth, [remove(row.id, 1)]);

      expect(deleted.status).toBe('deleted');
      expect(deleted.transaction).toMatchObject({ version: 3, amount: 5 });
    });

    it('hapus berulang (clientId baru) idempoten: version dan syncSeq tidak naik lagi; hapus baris tak ada → rejected', async () => {
      const { auth, create, remove } = await seed();
      const row = create();
      await pushOk(auth, [row, remove(row.id)]);
      const before = await rowOf(row.id);

      const [again, missing] = await pushOk(auth, [
        remove(row.id),
        remove(randomUUID()),
      ]);

      expect(again.status).toBe('deleted');
      expect(again.transaction?.version).toBe(2);
      const after = await rowOf(row.id);
      expect(after.syncSeq).toBe(before.syncSeq);
      expect(missing).toMatchObject({
        status: 'rejected',
        transaction: null,
        errors: [expect.objectContaining({ code: 'notFound' })],
      });
    });
  });

  describe('konkurensi', () => {
    it('dua push serentak dengan batch yang sama → tiap operasi created tepat sekali, sisanya duplicate', async () => {
      const { user, auth, create } = await seed();
      const batch = Array.from({ length: 12 }, () => create());

      const [a, b] = await Promise.all([
        pushOk(auth, batch),
        pushOk(auth, batch),
      ]);

      batch.forEach((_, index) => {
        expect([a[index].status, b[index].status].sort()).toEqual([
          'created',
          'duplicate',
        ]);
      });
      expect(await countRows(user.id)).toBe(batch.length);
      expect(await countReceipts(user.id)).toBe(batch.length);
      const rows = await ds
        .getRepository(Transaction)
        .find({ where: { userId: user.id } });
      expect(rows.every(({ version }) => version === 1)).toBe(true);
    });

    it('dua perangkat membuat id yang sama serentak (clientId berbeda) → satu created, satu conflict dengan baris pemenang', async () => {
      const { user, auth, create } = await seed();
      const id = randomUUID();
      const deviceA = create({ amount: 111 }, id);
      const deviceB = create({ amount: 222 }, id);

      const [[a], [b]] = await Promise.all([
        pushOk(auth, [deviceA]),
        pushOk(auth, [deviceB]),
      ]);

      expect([a.status, b.status].sort()).toEqual(['conflict', 'created']);
      const winner = a.status === 'created' ? a : b;
      const loser = a.status === 'created' ? b : a;
      expect(loser.transaction).toMatchObject({
        id,
        clientId: winner.clientId,
        amount: winner.transaction?.amount,
        version: 1,
      });
      expect(await countRows(user.id)).toBe(1);
      expect((await rowOf(id)).amount).toBe(winner.transaction?.amount);
    });

    it('dua push serentak dengan batch berbeda → semua baris masuk, syncSeq unik, pull berhalaman tidak melewatkan atau mengulang', async () => {
      const { user, auth, create } = await seed();
      const left = Array.from({ length: 25 }, () => create());
      const right = Array.from({ length: 25 }, () => create());

      const [a, b] = await Promise.all([
        pushOk(auth, left),
        pushOk(auth, right),
      ]);

      expect([...a, ...b].every(({ status }) => status === 'created')).toBe(
        true,
      );
      for (const batch of [left, right]) {
        const seqs = await Promise.all(
          batch.map(async ({ id }) => (await rowOf(id)).syncSeq),
        );
        expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
      }
      const rows = await pullAll(auth, 7);
      expect(rows).toHaveLength(50);
      expect(new Set(rows.map(({ id }) => id)).size).toBe(50);
      const stored = await ds
        .getRepository(Transaction)
        .find({ where: { userId: user.id }, order: { syncSeq: 'ASC' } });
      expect(rows.map(({ id }) => id)).toEqual(stored.map(({ id }) => id));
    });

    it('kursor pull tidak melewatkan baris saat commit bergantian: push yang antre di belakang kunci tidak terlihat sebelum yang di depannya commit', async () => {
      const { user, auth, create } = await seed();
      const baseline = create();
      await pushOk(auth, [baseline]);
      const { meta } = await pullOk(auth);
      const cursor = meta.nextCursor;

      // Transaksi A memegang kunci pengguna dan sudah mengambil syncSeq, tetapi belum commit.
      const held = create({ amount: 1 });
      const { promise: writtenSignal, resolve: written } = deferred();
      const { promise: releaseSignal, resolve: release } = deferred();
      const transactionA = ds.transaction(async (manager) => {
        await lockUserWrites(manager, user.id);
        await writer.apply(manager, user.id, held);
        written();
        await releaseSignal;
      });
      await writtenSignal;

      // B (push HTTP) harus antre di kunci yang sama, sehingga tidak bisa commit mendahului A.
      const queued = create({ amount: 2 });
      const transactionB = Promise.resolve(push(auth, [queued]));
      await waitForLockWaiter();

      const duringHold = await pullOk(auth, { cursor });
      expect(duringHold.data).toEqual([]);
      expect(duringHold.meta).toEqual({ nextCursor: cursor, hasMore: false });

      release();
      await transactionA;
      const response = await transactionB;
      expect(response.status).toBe(200);

      const afterBoth = await pullOk(auth, { cursor });
      expect(afterBoth.data.map(({ id }) => id)).toEqual([held.id, queued.id]);
      const [seqHeld, seqQueued] = await Promise.all([
        rowOf(held.id).then(({ syncSeq }) => syncSeq),
        rowOf(queued.id).then(({ syncSeq }) => syncSeq),
      ]);
      expect(seqHeld).toBeLessThan(seqQueued);
      expect(afterBoth.meta.nextCursor).toBe(String(seqQueued));
    });

    it('pengguna berbeda tidak saling memblokir', async () => {
      const alice = await seed();
      const bob = await seed();
      const { promise: writtenSignal, resolve: written } = deferred();
      const { promise: releaseSignal, resolve: release } = deferred();
      const hold = ds.transaction(async (manager) => {
        await lockUserWrites(manager, alice.user.id);
        written();
        await releaseSignal;
      });
      await writtenSignal;

      try {
        const [result] = await pushOk(bob.auth, [bob.create()]);
        expect(result.status).toBe('created');
      } finally {
        release();
        await hold;
      }
    });
  });

  describe('occurredAt respons ber-offset zona pengguna (users.timezone)', () => {
    it.each([
      // Asia/Jakarta: masukan +07:00 dan -05:00 (instan sama) sama-sama kembali +07:00.
      [
        'Asia/Jakarta',
        '2026-12-21T12:30:00+07:00',
        '2026-12-21T12:30:00.000+07:00',
      ],
      [
        'Asia/Jakarta',
        '2026-12-21T00:30:00-05:00',
        '2026-12-21T12:30:00.000+07:00',
      ],
      ['Asia/Jakarta', '2026-12-21T17:00:00Z', '2026-12-22T00:00:00.000+07:00'],
      [
        'Asia/Makassar',
        '2026-12-21T12:30:00+07:00',
        '2026-12-21T13:30:00.000+08:00',
      ],
      ['Asia/Kolkata', '2026-12-21T05:30:00Z', '2026-12-21T11:00:00.000+05:30'],
      // DST: offset zona pada instan itu, bukan offset saat ini.
      [
        'America/New_York',
        '2026-12-21T12:30:00+07:00',
        '2026-12-21T00:30:00.000-05:00',
      ],
      [
        'America/New_York',
        '2026-07-01T12:00:00Z',
        '2026-07-01T08:00:00.000-04:00',
      ],
    ])(
      '%s: masukan %s → %s di push, replay, dan pull (instan sama)',
      async (timezone, input, expected) => {
        const { auth, create } = await seed({ timezone });
        const operation = create({ occurredAt: input });

        const [pushed] = await pushOk(auth, [operation]);
        const [replayed] = await pushOk(auth, [operation]);
        const { data } = await pullOk(auth);

        expect(pushed.status).toBe('created');
        expect(replayed.status).toBe('duplicate');
        expect([
          pushed.transaction?.occurredAt,
          replayed.transaction?.occurredAt,
          data[0].occurredAt,
        ]).toEqual([expected, expected, expected]);
        expect(Date.parse(expected)).toBe(Date.parse(input));
      },
    );

    it('instan tersimpan tidak berubah; ganti zona profil hanya mengganti offset respons', async () => {
      const ctx = await seed();
      const operation = ctx.create({ occurredAt: '2026-12-21T00:30:00-05:00' });
      await pushOk(ctx.auth, [operation]);
      expect((await rowOf(operation.id)).occurredAt.toISOString()).toBe(
        '2026-12-21T05:30:00.000Z',
      );

      await ds
        .getRepository(User)
        .update({ id: ctx.user.id }, { timezone: 'Asia/Jayapura' });
      const [row] = (await pullOk(ctx.auth)).data;

      expect(row.occurredAt).toBe('2026-12-21T14:30:00.000+09:00');
    });

    it('token milik pengguna yang sudah dihapus → pull 401 tokenInvalid', async () => {
      const response = await pull(
        authOf({
          id: randomUUID(),
          email: `ghost_${randomUUID()}@example.test`,
        }),
      ).expect(401);

      expect(errorsOf(response)).toEqual([
        expect.objectContaining({ code: 'tokenInvalid' }),
      ]);
    });
  });

  describe('pull (K-2)', () => {
    it('berhalaman dengan tombstone, urut syncSeq; baris yang diubah muncul di posisi terbarunya sekali saja', async () => {
      const { auth, create, update, remove } = await seed();
      const a = create({ amount: 1 });
      const b = create({ amount: 2 });
      const c = create({ amount: 3 });
      await pushOk(auth, [a, b, c]);
      await pushOk(auth, [update(a.id, 1, { amount: 10 })]);
      await pushOk(auth, [remove(b.id)]);

      const first = await pullOk(auth, { limit: 2 });
      expect(first.data.map(({ id }) => id)).toEqual([c.id, a.id]);
      expect(first.meta.hasMore).toBe(true);

      const second = await pullOk(auth, {
        limit: 2,
        cursor: first.meta.nextCursor,
      });
      expect(second.data).toHaveLength(1);
      expect(second.data[0]).toMatchObject({ id: b.id, version: 2 });
      expect(second.data[0].deletedAt).toEqual(expect.any(String));
      // jumlah baris = limit? tidak: 1 < 2.
      expect(second.meta.hasMore).toBe(false);
      expect(second.data[0]).not.toHaveProperty('userId');
      expect(second.data[0]).not.toHaveProperty('syncSeq');

      const all = await pullAll(auth, 500);
      expect(all.map(({ id }) => id)).toEqual([c.id, a.id, b.id]);
      expect(all[1]).toMatchObject({ amount: 10, version: 2 });
    });

    it('tombstone sampai ke klien yang kursornya sudah melewati create-nya', async () => {
      const { auth, create, remove } = await seed();
      const row = create();
      await pushOk(auth, [row]);
      const { meta } = await pullOk(auth);
      await pushOk(auth, [remove(row.id)]);

      const next = await pullOk(auth, { cursor: meta.nextCursor });

      expect(next.data).toHaveLength(1);
      expect(next.data[0]).toMatchObject({ id: row.id, version: 2 });
      expect(next.data[0].deletedAt).toEqual(expect.any(String));
    });

    it('halaman kosong mengembalikan kursor masukan; tanpa kursor dan tanpa baris → kursor awal "0"', async () => {
      const { auth, create } = await seed();
      const empty = await pullOk(auth);
      expect(empty).toEqual({
        data: [],
        meta: { nextCursor: '0', hasMore: false },
      });

      await pushOk(auth, [create()]);
      const { meta } = await pullOk(auth);
      const beyond = await pullOk(auth, { cursor: meta.nextCursor });
      expect(beyond.data).toEqual([]);
      expect(beyond.meta).toEqual({
        nextCursor: meta.nextCursor,
        hasMore: false,
      });
      // `?cursor=` kosong = dari awal.
      const fromStart = await pullOk(auth, { cursor: '' });
      expect(fromStart.data).toHaveLength(1);
    });

    it.each(['abc', '-1', '1.5', '01', '1e3', ' 1', '9'.repeat(19), '0x10'])(
      'kursor %j → 400 cursorInvalid',
      async (cursor) => {
        const { auth } = await seed();

        const response = await pull(auth, { cursor }).expect(400);

        expect(errorsOf(response)).toEqual([
          expect.objectContaining({ code: 'cursorInvalid', attr: 'cursor' }),
        ]);
      },
    );

    it('kursor berulang (array) → 400 cursorInvalid', async () => {
      const { auth } = await seed();

      const response = await request(http)
        .get('/api/v1/sync/transactions?cursor=1&cursor=2')
        .set('Authorization', auth)
        .expect(400);

      expect(errorsOf(response)[0]).toMatchObject({
        code: 'cursorInvalid',
      });
    });

    it.each(['0', '501', 'x', '1.5'])(
      'limit %j → 400 pada limit',
      async (limit) => {
        const { auth } = await seed();

        const response = await pull(auth, { limit }).expect(400);

        expect(errorsOf(response)[0]).toMatchObject({
          attr: 'limit',
        });
      },
    );

    it('limit 500 diterima', async () => {
      const { auth } = await seed();
      await pull(auth, { limit: 500 }).expect(200);
    });
  });

  describe('batas dan amplop', () => {
    it('tepat 100 operasi diproses semua; 101 → 400 arrayMaxSize dan tidak ada yang tertulis', async () => {
      const { user, auth, create } = await seed();

      const tooMany = await push(
        auth,
        Array.from({ length: 101 }, () => create()),
      ).expect(400);
      expect(errorsOf(tooMany)).toEqual([
        expect.objectContaining({
          code: 'arrayMaxSize',
          attr: 'operations',
        }),
      ]);
      expect(await countRows(user.id)).toBe(0);
      expect(await countReceipts(user.id)).toBe(0);

      const results = await pushOk(
        auth,
        Array.from({ length: 100 }, () => create()),
      );
      expect(results).toHaveLength(100);
      expect(results.every(({ status }) => status === 'created')).toBe(true);
      expect(await countRows(user.id)).toBe(100);
    }, 60_000);

    it.each([
      ['kosong', [], 'arrayMinSize'],
      ['bukan array', { clientId: 'x' }, 'isArray'],
      ['string', 'x', 'isArray'],
    ])('operations %s → 400 %s', async (_label, operations, code) => {
      const { auth } = await seed();

      const response = await push(auth, operations).expect(400);

      expect(errorsOf(response)).toEqual([
        expect.objectContaining({ code, attr: 'operations' }),
      ]);
    });

    it('operations hilang dan properti asing → 400', async () => {
      const { auth } = await seed();

      const missing = await request(http)
        .post('/api/v1/sync/transactions')
        .set('Authorization', auth)
        .send({})
        .expect(400);
      expect(errorsOf(missing)[0]).toMatchObject({
        code: 'isArray',
        attr: 'operations',
      });

      await request(http)
        .post('/api/v1/sync/transactions')
        .set('Authorization', auth)
        .send({ operations: [], userId: randomUUID() })
        .expect(400);
    });
  });

  describe('sumber transaksi dan jalur internal worker (kontrak S3 §3.1, §4)', () => {
    /** Tulis lewat jalur internal worker: transaksi DB + kunci pengguna, `origin: 'system'`. */
    const applySystem = (userId: string, operation: Op) =>
      ds.transaction(async (manager) => {
        await lockUserWrites(manager, userId);
        return writer.apply(manager, userId, operation, { origin: 'system' });
      });

    it('push create recurring → rejected sourceNotAllowed (juga saat dikirim ulang); payload tidak bisa mengaktifkan jalur internal', async () => {
      const { user, auth, create } = await seed();
      const plain = create({ source: 'recurring' });
      const smuggledEnvelope = {
        ...create({ source: 'recurring' }),
        origin: 'system',
      };
      const smuggledData = create({ source: 'recurring', origin: 'system' });

      const results = await pushOk(auth, [
        plain,
        smuggledEnvelope,
        smuggledData,
      ]);
      const [replay] = await pushOk(auth, [plain]);

      expect(results.map(({ status }) => status)).toEqual([
        'rejected',
        'rejected',
        'rejected',
      ]);
      expect(results[0].errors).toEqual([
        expect.objectContaining({ code: 'sourceNotAllowed', attr: 'source' }),
      ]);
      expect(results[1].errors).toEqual([
        expect.objectContaining({ code: 'sourceNotAllowed', attr: 'source' }),
      ]);
      expect(results[2].errors).toEqual([
        expect.objectContaining({
          code: 'whitelistValidation',
          attr: 'origin',
        }),
      ]);
      expect(replay).toMatchObject({
        status: 'rejected',
        errors: results[0].errors,
      });
      expect(await countRows(user.id)).toBe(0);
    });

    it('jalur internal: created version 1, syncSeq naik, muncul di pull dengan source recurring; proses ulang → duplicate', async () => {
      const { user, auth, create } = await seed();
      const manual = create();
      await pushOk(auth, [manual]);
      const { nextCursor } = (await pullOk(auth)).meta;
      const occurrence = create({ source: 'recurring', amount: 150_000 });

      const result = await applySystem(user.id, occurrence);
      const again = await applySystem(user.id, occurrence);

      expect(result.status).toBe('created');
      expect(result.transaction).toMatchObject({ version: 1 });
      expect(result.transaction?.syncSeq).toBeGreaterThan(
        (await rowOf(manual.id)).syncSeq,
      );
      expect(again.status).toBe('duplicate');
      expect(await countRows(user.id)).toBe(2);

      const page = await pullOk(auth, { cursor: nextCursor });
      expect(page.data).toEqual([
        expect.objectContaining({
          id: occurrence.id,
          clientId: occurrence.clientId,
          source: 'recurring',
          amount: 150_000,
          version: 1,
          deletedAt: null,
        }),
      ]);
    });

    it('baris recurring dari worker: push update dengan source sama → updated, ganti source → sourceImmutable, hapus → deleted', async () => {
      const { user, auth, create, update, remove } = await seed();
      const occurrence = create({ source: 'recurring' });
      await applySystem(user.id, occurrence);

      const [edited] = await pushOk(auth, [
        update(occurrence.id, 1, { source: 'recurring', amount: 90_000 }),
      ]);
      const [switched] = await pushOk(auth, [
        update(occurrence.id, 2, { source: 'manual' }),
      ]);
      const [deleted] = await pushOk(auth, [remove(occurrence.id)]);

      expect(edited).toMatchObject({
        status: 'updated',
        transaction: { source: 'recurring', amount: 90_000, version: 2 },
      });
      expect(switched).toMatchObject({
        status: 'rejected',
        transaction: { source: 'recurring', version: 2 },
        errors: [
          expect.objectContaining({ code: 'sourceImmutable', attr: 'source' }),
        ],
      });
      expect(deleted).toMatchObject({
        status: 'deleted',
        transaction: { source: 'recurring', version: 3 },
      });
    });

    it('push update manual → recurring → rejected sourceImmutable, baris tetap', async () => {
      const { auth, create, update } = await seed();
      const manual = create();
      await pushOk(auth, [manual]);

      const [result] = await pushOk(auth, [
        update(manual.id, 1, { source: 'recurring' }),
      ]);

      expect(result.errors).toEqual([
        expect.objectContaining({ code: 'sourceImmutable', attr: 'source' }),
      ]);
      expect(await rowOf(manual.id)).toMatchObject({
        source: 'manual',
        version: 1,
      });
    });
  });

  describe('isolasi antar pengguna dan autentikasi (D-15)', () => {
    it('pull hanya mengembalikan baris sendiri', async () => {
      const alice = await seed();
      const bob = await seed();
      const mine = alice.create();
      const theirs = bob.create();
      await pushOk(alice.auth, [mine]);
      await pushOk(bob.auth, [theirs]);

      const aliceRows = await pullAll(alice.auth, 500);
      const bobRows = await pullAll(bob.auth, 500);

      expect(aliceRows.map(({ id }) => id)).toEqual([mine.id]);
      expect(bobRows.map(({ id }) => id)).toEqual([theirs.id]);
    });

    it('operasi atas id milik pengguna lain: create → idConflict, update/hapus → notFound; tanpa baris dan tanpa efek', async () => {
      const alice = await seed();
      const bob = await seed();
      const victim = alice.create({ amount: 777 });
      await pushOk(alice.auth, [victim]);
      const before = await rowOf(victim.id);

      const results = await pushOk(bob.auth, [
        bob.create({}, victim.id),
        bob.update(victim.id, 1, { amount: 1 }),
        bob.remove(victim.id),
      ]);

      expect(results.map(({ status }) => status)).toEqual([
        'rejected',
        'rejected',
        'rejected',
      ]);
      expect(results.map(({ transaction }) => transaction)).toEqual([
        null,
        null,
        null,
      ]);
      expect(results[0].errors).toEqual([
        expect.objectContaining({ code: 'idConflict' }),
      ]);
      expect(results[1].errors).toEqual([
        expect.objectContaining({ code: 'notFound' }),
      ]);
      expect(results[2].errors).toEqual([
        expect.objectContaining({ code: 'notFound' }),
      ]);
      const after = await rowOf(victim.id);
      expect(after).toMatchObject({
        userId: alice.user.id,
        amount: 777,
        version: 1,
        deletedAt: null,
      });
      expect(after.syncSeq).toBe(before.syncSeq);
    });

    it('clientId milik pengguna lain tidak membocorkan hasilnya: diproses normal sebagai operasi pengguna ini', async () => {
      const alice = await seed();
      const bob = await seed();
      const original = alice.create({ amount: 777 });
      await pushOk(alice.auth, [original]);
      const reuse: Op = {
        ...bob.create({ amount: 5 }),
        clientId: original.clientId,
      };

      const [result] = await pushOk(bob.auth, [reuse]);

      expect(result.status).toBe('created');
      expect(result.transaction).toMatchObject({ id: reuse.id, amount: 5 });
      expect(await countReceipts(alice.user.id)).toBe(1);
      expect(await countReceipts(bob.user.id)).toBe(1);
    });

    it('akun milik pengguna lain → rejected accountNotFound, dan hasilnya tetap rejected saat dikirim ulang', async () => {
      const alice = await seed();
      const bob = await seed();
      const attack = bob.create({ accountId: alice.account.id });

      const [first] = await pushOk(bob.auth, [attack]);
      const [replay] = await pushOk(bob.auth, [attack]);

      expect(first).toMatchObject({
        status: 'rejected',
        transaction: null,
        errors: [
          expect.objectContaining({
            code: 'accountNotFound',
            attr: 'accountId',
          }),
        ],
      });
      expect(replay).toMatchObject({
        status: 'rejected',
        errors: first.errors,
      });
      expect(await countRows(bob.user.id)).toBe(0);
    });

    it('tanpa token → 401 di kedua rute', async () => {
      await request(http)
        .post('/api/v1/sync/transactions')
        .send({ operations: [] })
        .expect(401);
      await request(http).get('/api/v1/sync/transactions').expect(401);
    });

    it('FK lain pada receipt (transactionId) tetap 500, bukan 401 tokenInvalid, dan tidak meninggalkan receipt', async () => {
      const { user, auth, create } = await seed();
      const operation = create();
      const apply = jest.spyOn(writer, 'apply').mockResolvedValueOnce({
        status: 'created',
        transaction: { id: randomUUID() } as Transaction,
        errors: null,
      });

      try {
        const response = await push(auth, [operation]).expect(500);

        expect(errorsOf(response)).toEqual([
          expect.objectContaining({ code: 'internalServerError' }),
        ]);
      } finally {
        apply.mockRestore();
      }
      expect(await countReceipts(user.id)).toBe(0);
      // Tidak ada receipt yang tersangkut: operasi yang sama diproses normal pada percobaan berikutnya.
      const [retry] = await pushOk(auth, [operation]);
      expect(retry.status).toBe('created');
    });

    it('token milik pengguna yang sudah dihapus → 401 (bukan 500), termasuk untuk operasi rusak yang akan menyimpan receipt', async () => {
      const ghost = {
        id: randomUUID(),
        email: `ghost_${randomUUID()}@example.test`,
      };
      const { create } = await seed();
      const auth = authOf(ghost);

      await push(auth, [create()]).expect(401);
      const malformed = { clientId: randomUUID(), id: 'x', baseVersion: null };
      const response = await push(auth, [malformed]).expect(401);

      expect(errorsOf(response)).toEqual([
        expect.objectContaining({ code: 'tokenInvalid' }),
      ]);
      expect(await countReceipts(ghost.id)).toBe(0);
    });
  });
});
