import { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { Goal } from 'src/modules/goals/entities/goal.entity';
import { GoalType } from 'src/modules/goals/enums/goal-type.enum';
import { GoalsModule } from 'src/modules/goals/goals.module';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { TransactionSource } from 'src/modules/transactions/enums/transaction-source.enum';
import { TransactionType } from 'src/modules/transactions/enums/transaction-type.enum';
import { User } from 'src/modules/users/entities/user.entity';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import {
  createAccount,
  createCategory,
  createTransaction,
  createUser,
} from './utils/factories';
import { createGoal } from './utils/planning-factories';

interface GoalBody {
  id: string;
  type: GoalType;
  name: string;
  targetAmount: number;
  savedAmount: number;
  deadline: string | null;
  isPrimary: boolean;
  monthlyNeed: number | null;
  progressPercent: number;
  estimatedDate: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface BudgetBody {
  savingsTarget: number;
  primaryGoalId: string | null;
  flexibleFund: number | null;
  maxRealistic: number | null;
}

interface ErrorBody {
  type: string;
  errors: {
    code: string;
    detail: string;
    attr: string | null;
    meta?: Record<string, number | string>;
  }[];
}

const ANY_STRING: unknown = expect.any(String);

/**
 * Jam dibekukan: 2027-03-15 12:00 WIB (Asia/Jakarta). Hanya `Date` yang dipalsukan, supaya
 * timer driver DB tetap nyata. Periode default (`periodStartDay = 1`) = 2027-03-01..2027-03-31.
 */
const NOW = new Date('2027-03-15T05:00:00Z');
const TODAY = '2027-03-15';

// DB uji dipakai bersama proses lain; tes serentak mengantre di advisory lock. Satu tes yang
// terlambat tidak boleh menjatuhkan tes sesudahnya (timeout bawaan 5 dtk).
jest.setTimeout(30_000);

describe('Target F03 (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;
  let alice: User;
  let bob: User;
  let aliceAuth: string;
  let bobAuth: string;

  const authOf = (user: User) =>
    `Bearer ${signAccessToken({ id: user.id, email: user.email })}`;

  const list = (auth: string, query = '') =>
    request(http).get(`/api/v1/goals${query}`).set('Authorization', auth);

  const post = (auth: string, body: object) =>
    request(http).post('/api/v1/goals').set('Authorization', auth).send(body);

  const patch = (auth: string, id: string, body: object) =>
    request(http)
      .patch(`/api/v1/goals/${id}`)
      .set('Authorization', auth)
      .send(body);

  const del = (auth: string, id: string) =>
    request(http).delete(`/api/v1/goals/${id}`).set('Authorization', auth);

  const putBudget = (auth: string, body: object) =>
    request(http)
      .put('/api/v1/budgets/current')
      .set('Authorization', auth)
      .send(body);

  const getBudget = async (auth: string): Promise<BudgetBody> => {
    const res = await request(http)
      .get('/api/v1/budgets/current')
      .set('Authorization', auth);
    return (res.body as { data: BudgetBody }).data;
  };

  const goalOf = (res: request.Response, status = 200): GoalBody => {
    expect(res.status).toBe(status);
    return (res.body as { data: GoalBody }).data;
  };

  const goalsOf = (res: request.Response): GoalBody[] => {
    expect(res.status).toBe(200);
    return (res.body as { data: GoalBody[] }).data;
  };

  const errorsOf = (res: request.Response) => (res.body as ErrorBody).errors;

  /** 12 juta s.d. 2027-12-31: Maret–Desember = 10 periode → S = 1.200.000. */
  const savings = (over: object = {}) => ({
    type: 'savings',
    name: 'Laptop',
    targetAmount: 12_000_000,
    deadline: '2027-12-31',
    ...over,
  });

  const cap = (over: object = {}) => ({
    type: 'spending_cap',
    name: 'Batas jajan',
    targetAmount: 800_000,
    ...over,
  });

  /** Pengguna baru per tes: tiap tes mulai dari "belum ada target". */
  const newUser = async () => {
    const user = await createUser(ds);
    return { user, auth: authOf(user) };
  };

  const rowOf = (id: string) => ds.getRepository(Goal).findOneByOrFail({ id });

  const primariesOf = async (userId: string) =>
    (
      await ds.getRepository(Goal).find({
        where: { userId },
        order: { createdAt: 'ASC' },
      })
    ).filter((g) => g.isPrimary && g.archivedAt === null);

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
    app = await createTestApp({ imports: [GoalsModule] });
    http = app.getHttpServer();
    ds = app.get(DataSource);
    alice = await createUser(ds);
    bob = await createUser(ds);
    aliceAuth = authOf(alice);
    bobAuth = authOf(bob);
  });

  afterAll(async () => {
    await app.close();
    jest.useRealTimers();
  });

  it('semua rute butuh Bearer token; token akun yang sudah dihapus → tokenInvalid', async () => {
    const id = randomUUID();
    const calls = [
      request(http).get('/api/v1/goals'),
      request(http).post('/api/v1/goals').send(savings()),
      request(http).patch(`/api/v1/goals/${id}`).send({}),
      request(http).delete(`/api/v1/goals/${id}`),
    ];
    for (const call of calls) expect((await call).status).toBe(401);

    const ghost = `Bearer ${signAccessToken({ id: randomUUID(), email: 'ghost@example.test' })}`;
    const res = await post(ghost, savings());
    expect(res.status).toBe(401);
    expect(errorsOf(res)[0].code).toBe('tokenInvalid');
  });

  describe('POST /goals', () => {
    it('target aktif pertama otomatis utama (walau isPrimary: false); kedua bukan; bentuk GoalDto penuh', async () => {
      const { auth } = await newUser();

      const first = await post(auth, savings({ isPrimary: false }));
      expect(first.status).toBe(201);
      expect(first.body).toEqual({
        data: {
          id: ANY_STRING,
          type: 'savings',
          name: 'Laptop',
          targetAmount: 12_000_000,
          savedAmount: 0,
          deadline: '2027-12-31',
          isPrimary: true,
          monthlyNeed: 1_200_000,
          progressPercent: 0,
          estimatedDate: null,
          archivedAt: null,
          createdAt: ANY_STRING,
          updatedAt: ANY_STRING,
        },
      });

      const second = goalOf(await post(auth, savings({ name: 'Motor' })), 201);
      expect(second.isPrimary).toBe(false);
    });

    it('batas belanja: tanpa deadline, savedAmount 0, monthlyNeed null; nama di-trim', async () => {
      const { auth } = await newUser();

      const goal = goalOf(await post(auth, cap({ name: '  Jajan  ' })), 201);

      expect(goal).toMatchObject({
        type: 'spending_cap',
        name: 'Jajan',
        targetAmount: 800_000,
        savedAmount: 0,
        deadline: null,
        monthlyNeed: null,
        progressPercent: 0,
        estimatedDate: null,
        isPrimary: true,
      });
      // `deadline: null` dan `savedAmount: 0` eksplisit juga diterima.
      const again = await post(auth, cap({ deadline: null, savedAmount: 0 }));
      expect(again.status).toBe(201);
    });

    it('isPrimary: true mengambil alih utama: tepat satu utama di DB', async () => {
      const { user, auth } = await newUser();
      const a = goalOf(await post(auth, savings({ name: 'A' })), 201);
      const b = goalOf(
        await post(auth, savings({ name: 'B', isPrimary: true })),
        201,
      );

      expect(b.isPrimary).toBe(true);
      expect((await rowOf(a.id)).isPrimary).toBe(false);
      expect((await primariesOf(user.id)).map((g) => g.id)).toEqual([b.id]);
    });

    it('target ke-4 → 409 goalLimitReached; yang diarsip tidak dihitung', async () => {
      const { user, auth } = await newUser();
      const created: GoalBody[] = [];
      for (const name of ['A', 'B', 'C']) {
        created.push(goalOf(await post(auth, savings({ name })), 201));
      }

      const fourth = await post(auth, savings({ name: 'D' }));
      expect(fourth.status).toBe(409);
      expect(errorsOf(fourth)[0].code).toBe('goalLimitReached');
      expect(await ds.getRepository(Goal).countBy({ userId: user.id })).toBe(3);

      await patch(auth, created[1].id, { archived: true });
      expect((await post(auth, savings({ name: 'D' }))).status).toBe(201);
      expect((await post(auth, savings({ name: 'E' }))).status).toBe(409);
    });

    // Serentak = dua permintaan (tiap permintaan menahan satu koneksi sambil mengantre di
    // `lockUserWrites`); derajat lebih tinggi tidak menambah cakupan, hanya beban DB bersama.
    it('dua POST serentak saat sudah 2 aktif: tepat satu berhasil, satu 409 goalLimitReached', async () => {
      const { user, auth } = await newUser();
      await post(auth, savings({ name: 'A' }));
      await post(auth, savings({ name: 'B' }));

      const results = await Promise.all(
        [1, 2].map((n) => post(auth, savings({ name: `T${n}` }))),
      );

      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await ds.getRepository(Goal).countBy({ userId: user.id })).toBe(3);
      expect(await primariesOf(user.id)).toHaveLength(1);
    });

    it('dua POST serentak tanpa target: keduanya berhasil dan tepat satu utama', async () => {
      const { user, auth } = await newUser();

      const results = await Promise.all(
        [1, 2].map((n) => post(auth, savings({ name: `T${n}` }))),
      );

      expect(results.map((r) => r.status)).toEqual([201, 201]);
      expect(await primariesOf(user.id)).toHaveLength(1);
    });

    it.each([
      ['type salah', { type: 'lainnya' }, 'isIn', 'type'],
      ['type hilang', { type: undefined }, 'isNotEmpty', 'type'],
      ['name kosong setelah trim', { name: '   ' }, 'isNotEmpty', 'name'],
      ['name 51 karakter', { name: 'x'.repeat(51) }, 'maxLength', 'name'],
      ['targetAmount 0', { targetAmount: 0 }, 'min', 'targetAmount'],
      ['targetAmount pecahan', { targetAmount: 1.5 }, 'isInt', 'targetAmount'],
      [
        'targetAmount di atas MAX_SAFE_INTEGER',
        { targetAmount: Number.MAX_SAFE_INTEGER + 2 },
        'max',
        'targetAmount',
      ],
      ['savedAmount negatif', { savedAmount: -1 }, 'min', 'savedAmount'],
      ['savedAmount null', { savedAmount: null }, 'isNotEmpty', 'savedAmount'],
      [
        'deadline bukan tanggal',
        { deadline: '2027-13-45' },
        'isDateString',
        'deadline',
      ],
      [
        'deadline dengan jam',
        { deadline: '2027-12-31T10:00:00Z' },
        'matches',
        'deadline',
      ],
      [
        'deadline sebelum 2000',
        { deadline: '1999-12-31' },
        'minDate',
        'deadline',
      ],
      [
        'isPrimary bukan boolean',
        { isPrimary: 'ya' },
        'isBoolean',
        'isPrimary',
      ],
      [
        'properti asing',
        { userId: randomUUID() },
        'whitelistValidation',
        'userId',
      ],
      [
        'archivedAt dari klien',
        { archivedAt: '2027-01-01' },
        'whitelistValidation',
        'archivedAt',
      ],
    ])('400 untuk %s', async (_label, override, code, attr) => {
      const { auth } = await newUser();

      const res = await post(auth, savings(override));

      expect(res.status).toBe(400);
      expect(errorsOf(res)).toContainEqual(
        expect.objectContaining({ code, attr }),
      );
    });

    it('aturan per tipe: tabungan wajib deadline; batas belanja tanpa deadline dan savedAmount', async () => {
      const { auth } = await newUser();

      const noDeadline = await post(auth, savings({ deadline: undefined }));
      expect(noDeadline.status).toBe(400);
      expect(errorsOf(noDeadline)[0]).toMatchObject({
        code: 'isNotEmpty',
        attr: 'deadline',
      });

      const nullDeadline = await post(auth, savings({ deadline: null }));
      expect(nullDeadline.status).toBe(400);
      expect(errorsOf(nullDeadline)[0].attr).toBe('deadline');

      const capDeadline = await post(auth, cap({ deadline: '2027-12-31' }));
      expect(capDeadline.status).toBe(400);
      expect(errorsOf(capDeadline)[0]).toMatchObject({
        code: 'deadlineNotAllowed',
        attr: 'deadline',
      });

      const capSaved = await post(auth, cap({ savedAmount: 1 }));
      expect(capSaved.status).toBe(400);
      expect(errorsOf(capSaved)[0]).toMatchObject({
        code: 'savedAmountNotAllowed',
        attr: 'savedAmount',
      });
    });

    it('deadline: hari ini lolos, kemarin → deadlineInPast (zona waktu pengguna)', async () => {
      const { auth } = await newUser();

      expect((await post(auth, savings({ deadline: TODAY }))).status).toBe(201);

      const past = await post(auth, savings({ deadline: '2027-03-14' }));
      expect(past.status).toBe(400);
      expect(errorsOf(past)[0]).toMatchObject({
        code: 'deadlineInPast',
        attr: 'deadline',
      });
    });

    it('deadline hari ini = bulan terakhir: monthlyNeed menanggung seluruh sisa (monthsLeft 1)', async () => {
      const { auth } = await newUser();
      const goal = goalOf(
        await post(auth, savings({ deadline: TODAY, savedAmount: 2_000_000 })),
        201,
      );
      expect(goal.monthlyNeed).toBe(10_000_000);
      expect(goal.progressPercent).toBe(16);
    });

    it('validasi gagal tidak membuat baris dan tidak mengubah utama', async () => {
      const { user, auth } = await newUser();
      const a = goalOf(await post(auth, savings({ name: 'A' })), 201);

      const res = await post(
        auth,
        savings({ isPrimary: true, deadline: '2020-01-01' }),
      );

      expect(res.status).toBe(400);
      expect(await ds.getRepository(Goal).countBy({ userId: user.id })).toBe(1);
      expect((await primariesOf(user.id))[0].id).toBe(a.id);
    });

    it('startSavedAmount = savedAmount saat dibuat', async () => {
      const { auth } = await newUser();
      const goal = goalOf(
        await post(auth, savings({ savedAmount: 3_000_000 })),
        201,
      );
      expect((await rowOf(goal.id)).startSavedAmount).toBe(3_000_000);
    });
  });

  describe('BR-5: target tak realistis', () => {
    /** P − T = 5.000.000 − 3.000.000 = 2.000.000. */
    const withBudget = async () => {
      const ctx = await newUser();
      const res = await putBudget(ctx.auth, {
        income: 5_000_000,
        fixedItems: [
          { name: 'Sewa', amount: 3_000_000, categoryId: null, dueDay: 1 },
        ],
      });
      expect(res.status).toBe(200);
      return ctx;
    };

    it('S > P − T → 400 goalUnrealistic pada targetAmount dengan meta.maxRealistic = BudgetDto.maxRealistic; tidak ada baris', async () => {
      const { user, auth } = await withBudget();

      const res = await post(auth, savings({ targetAmount: 20_000_010 }));

      expect(res.status).toBe(400);
      expect(errorsOf(res)).toEqual([
        {
          code: 'goalUnrealistic',
          detail: ANY_STRING,
          attr: 'targetAmount',
          meta: { maxRealistic: 2_000_000 },
        },
      ]);
      expect(errorsOf(res)[0].meta?.maxRealistic).toBe(
        (await getBudget(auth)).maxRealistic,
      );
      expect(await ds.getRepository(Goal).countBy({ userId: user.id })).toBe(0);
    });

    it('P − T negatif → meta.maxRealistic 0, sama dengan BudgetDto.maxRealistic', async () => {
      const { auth } = await newUser();
      const budget = await putBudget(auth, {
        income: 1_000_000,
        fixedItems: [
          { name: 'Sewa', amount: 3_000_000, categoryId: null, dueDay: 1 },
        ],
      });
      expect(budget.status).toBe(200);

      const res = await post(auth, savings());

      expect(res.status).toBe(400);
      expect(errorsOf(res)[0]).toMatchObject({
        code: 'goalUnrealistic',
        meta: { maxRealistic: 0 },
      });
      expect((await getBudget(auth)).maxRealistic).toBe(0);
    });

    it('error 400 lain tidak membawa key `meta`', async () => {
      const { auth } = await withBudget();

      const res = await post(auth, savings({ deadline: '2020-01-01' }));

      expect(res.status).toBe(400);
      expect(errorsOf(res)).not.toHaveLength(0);
      for (const error of errorsOf(res)) {
        expect(error).not.toHaveProperty('meta');
      }
    });

    it('batas tepat: S = P − T lolos', async () => {
      const { auth } = await withBudget();
      // 20.000.000 / 10 periode = 2.000.000 = P − T.
      const goal = goalOf(
        await post(auth, savings({ targetAmount: 20_000_000 })),
        201,
      );
      expect(goal.monthlyNeed).toBe(2_000_000);
    });

    it('berlaku untuk target non-utama (A-20), tetapi tidak untuk batas belanja', async () => {
      const { auth } = await withBudget();
      await post(auth, savings({ name: 'Utama' }));

      const res = await post(
        auth,
        savings({ name: 'Mahal', targetAmount: 50_000_000 }),
      );
      expect(res.status).toBe(400);
      expect(errorsOf(res)[0].code).toBe('goalUnrealistic');

      expect((await post(auth, cap({ targetAmount: 99_000_000 }))).status).toBe(
        201,
      );
    });

    it('dilewati bila income belum diisi (A-20)', async () => {
      const { auth } = await newUser();
      await putBudget(auth, {});

      const res = await post(auth, savings({ targetAmount: 900_000_000 }));
      expect(res.status).toBe(201);
    });

    it('PATCH targetAmount/deadline dicek; savedAmount saja dan target yang tidak berubah tidak', async () => {
      const { auth } = await withBudget();
      const goal = goalOf(
        await post(auth, savings({ targetAmount: 20_000_000 })),
        201,
      );

      const raise = await patch(auth, goal.id, { targetAmount: 20_000_100 });
      expect(raise.status).toBe(400);
      expect(errorsOf(raise)[0]).toMatchObject({
        code: 'goalUnrealistic',
        attr: 'targetAmount',
      });

      const sooner = await patch(auth, goal.id, { deadline: '2027-06-30' });
      expect(sooner.status).toBe(400);
      expect(errorsOf(sooner)[0].code).toBe('goalUnrealistic');

      // Kirim ulang formulir utuh dengan nilai yang sama: tidak dicek ulang.
      const same = await patch(auth, goal.id, {
        name: 'Laptop 2',
        targetAmount: 20_000_000,
        deadline: '2027-12-31',
        savedAmount: 1_000_000,
      });
      expect(goalOf(same).savedAmount).toBe(1_000_000);

      const saved = await patch(auth, goal.id, { savedAmount: 0 });
      expect(saved.status).toBe(200);
    });

    it('membuka arsip target yang kini tak realistis → 400', async () => {
      const { auth } = await withBudget();
      const goal = goalOf(
        await post(auth, savings({ targetAmount: 20_000_000 })),
        201,
      );
      await patch(auth, goal.id, { archived: true });
      await putBudget(auth, { income: 4_000_000 });

      const res = await patch(auth, goal.id, { archived: false });

      expect(res.status).toBe(400);
      expect(errorsOf(res)[0].code).toBe('goalUnrealistic');
      expect((await rowOf(goal.id)).archivedAt).not.toBeNull();
    });
  });

  describe('S di anggaran (D-31, K-6)', () => {
    it('S mengikuti definisi target utama dan tidak berubah saat savedAmount diubah', async () => {
      const { auth } = await newUser();
      await putBudget(auth, { income: 10_000_000 });

      // A: 12 juta / 10 periode = 1.200.000. B: 6 juta / 3 periode (Mar–Mei) = 2.000.000.
      const a = goalOf(await post(auth, savings({ name: 'A' })), 201);
      expect(await getBudget(auth)).toMatchObject({
        savingsTarget: 1_200_000,
        primaryGoalId: a.id,
        flexibleFund: 8_800_000,
      });

      const b = goalOf(
        await post(
          auth,
          savings({
            name: 'B',
            targetAmount: 6_000_000,
            deadline: '2027-05-31',
          }),
        ),
        201,
      );
      expect((await getBudget(auth)).savingsTarget).toBe(1_200_000);

      // Ganti utama → S dihitung ulang dari B.
      expect(
        goalOf(await patch(auth, b.id, { isPrimary: true })).isPrimary,
      ).toBe(true);
      expect(await getBudget(auth)).toMatchObject({
        savingsTarget: 2_000_000,
        primaryGoalId: b.id,
      });
      expect((await rowOf(a.id)).isPrimary).toBe(false);

      // savedAmount saja: S terkunci; kebutuhan "hari ini" pada GoalDto mengikuti saldo terkini.
      const saved = goalOf(await patch(auth, b.id, { savedAmount: 3_000_000 }));
      expect(saved.monthlyNeed).toBe(1_000_000);
      expect((await getBudget(auth)).savingsTarget).toBe(2_000_000);

      // Formulir utuh dengan targetAmount/deadline yang sama bukan perubahan definisi.
      await patch(auth, b.id, {
        targetAmount: 6_000_000,
        deadline: '2027-05-31',
        savedAmount: 4_000_000,
      });
      expect((await getBudget(auth)).savingsTarget).toBe(2_000_000);

      // targetAmount berubah → dihitung ulang dengan savedAmount saat itu: (7 − 4) juta / 3.
      await patch(auth, b.id, { targetAmount: 7_000_000 });
      expect((await getBudget(auth)).savingsTarget).toBe(1_000_000);

      // deadline berubah → monthsLeft 1: sisa 3 juta.
      await patch(auth, b.id, { deadline: '2027-03-31' });
      expect((await getBudget(auth)).savingsTarget).toBe(3_000_000);

      // Mengubah target non-utama tidak menyentuh S.
      await patch(auth, a.id, { targetAmount: 24_000_000 });
      expect((await getBudget(auth)).savingsTarget).toBe(3_000_000);
    });

    it('arsip dan hapus target utama: S mengikuti penggantinya; tanpa target → 0', async () => {
      const { auth } = await newUser();
      await putBudget(auth, { income: 10_000_000 });
      const a = goalOf(await post(auth, savings({ name: 'A' })), 201);
      const b = goalOf(
        await post(
          auth,
          savings({
            name: 'B',
            targetAmount: 6_000_000,
            deadline: '2027-05-31',
          }),
        ),
        201,
      );
      await patch(auth, b.id, { isPrimary: true });
      expect((await getBudget(auth)).savingsTarget).toBe(2_000_000);

      // Arsip utama (B) → A, aktif tertua, naik dan S = kebutuhan A.
      expect(
        goalOf(await patch(auth, b.id, { archived: true })).isPrimary,
      ).toBe(false);
      expect(await getBudget(auth)).toMatchObject({
        savingsTarget: 1_200_000,
        primaryGoalId: a.id,
      });

      // Hapus utama terakhir → tanpa utama, S = 0.
      expect((await del(auth, a.id)).status).toBe(204);
      expect(await getBudget(auth)).toMatchObject({
        savingsTarget: 0,
        primaryGoalId: null,
      });
    });

    it('target batas belanja utama: S = 0 dan F = min(C, P − T); kembali tabungan → S terhitung', async () => {
      const { auth } = await newUser();
      await putBudget(auth, { income: 10_000_000 });
      const savingsGoal = goalOf(await post(auth, savings()), 201);
      expect((await getBudget(auth)).savingsTarget).toBe(1_200_000);

      const capGoal = goalOf(await post(auth, cap({ isPrimary: true })), 201);
      expect(await getBudget(auth)).toMatchObject({
        savingsTarget: 0,
        primaryGoalId: capGoal.id,
        flexibleFund: 800_000,
      });

      await patch(auth, savingsGoal.id, { isPrimary: true });
      expect((await getBudget(auth)).savingsTarget).toBe(1_200_000);
    });

    it('tanpa anggaran periode berjalan: tidak ada yang dihitung dan tidak ada yang dibuat', async () => {
      const { auth } = await newUser();
      expect((await post(auth, savings())).status).toBe(201);
      const res = await request(http)
        .get('/api/v1/budgets/current')
        .set('Authorization', auth);
      expect((res.body as { data: unknown }).data).toBeNull();
    });

    it('target pengguna lain tidak memengaruhi S', async () => {
      const { auth } = await newUser();
      await putBudget(auth, { income: 10_000_000 });
      await post(bobAuth, savings({ name: 'Punya Bob' }));
      expect((await getBudget(auth)).savingsTarget).toBe(0);
    });
  });

  describe('PATCH /goals/:id', () => {
    it('ganti utama atomik: dua penggantian serentak menyisakan tepat satu utama', async () => {
      const { user, auth } = await newUser();
      await post(auth, savings({ name: 'A' }));
      const b = goalOf(await post(auth, savings({ name: 'B' })), 201);
      const c = goalOf(await post(auth, savings({ name: 'C' })), 201);

      const results = await Promise.all([
        patch(auth, b.id, { isPrimary: true }),
        patch(auth, c.id, { isPrimary: true }),
      ]);

      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect(await primariesOf(user.id)).toHaveLength(1);
    });

    it('isPrimary: true pada yang sudah utama tidak berbuat apa-apa; false ditolak', async () => {
      const { auth } = await newUser();
      const a = goalOf(await post(auth, savings()), 201);

      expect(
        goalOf(await patch(auth, a.id, { isPrimary: true })).isPrimary,
      ).toBe(true);

      const off = await patch(auth, a.id, { isPrimary: false });
      expect(off.status).toBe(400);
      expect(errorsOf(off)[0]).toMatchObject({
        code: 'isIn',
        attr: 'isPrimary',
      });
    });

    it('body kosong → 200 tanpa perubahan; type tidak bisa diubah', async () => {
      const { auth } = await newUser();
      const a = goalOf(await post(auth, savings()), 201);

      const same = goalOf(await patch(auth, a.id, {}));
      expect(same).toEqual(a);

      const type = await patch(auth, a.id, { type: 'spending_cap' });
      expect(type.status).toBe(400);
      expect(errorsOf(type)[0].code).toBe('whitelistValidation');
    });

    it('mengubah nama, nominal, deadline, dan jumlah tertabung', async () => {
      const { auth } = await newUser();
      const a = goalOf(await post(auth, savings()), 201);

      const res = goalOf(
        await patch(auth, a.id, {
          name: '  Laptop gaming ',
          targetAmount: 15_000_000,
          savedAmount: 5_000_000,
          deadline: '2027-06-30',
        }),
      );

      expect(res).toMatchObject({
        name: 'Laptop gaming',
        targetAmount: 15_000_000,
        savedAmount: 5_000_000,
        deadline: '2027-06-30',
        // Maret–Juni = 4 periode: (15 − 5) juta / 4 dibulatkan ke atas (D-04).
        monthlyNeed: 2_500_000,
        progressPercent: 33,
      });
    });

    it('deadline: yang tidak berubah boleh sudah lampau; diubah ke tanggal lampau → deadlineInPast', async () => {
      const { user, auth } = await newUser();
      const old = await createGoal(ds, {
        userId: user.id,
        isPrimary: true,
        deadline: '2027-01-31',
      });

      const rename = await patch(auth, old.id, {
        name: 'Masih berjalan',
        deadline: '2027-01-31',
      });
      expect(goalOf(rename)).toMatchObject({
        name: 'Masih berjalan',
        // D-04: deadline lewat → monthsLeft 1.
        monthlyNeed: 12_000_000,
      });

      const res = await patch(auth, old.id, { deadline: '2027-03-14' });
      expect(res.status).toBe(400);
      expect(errorsOf(res)[0].code).toBe('deadlineInPast');
      expect((await rowOf(old.id)).deadline).toBe('2027-01-31');
    });

    it('aturan per tipe: deadline tabungan tidak boleh null; batas belanja tidak punya deadline/savedAmount', async () => {
      const { auth } = await newUser();
      const s = goalOf(await post(auth, savings()), 201);
      const c = goalOf(await post(auth, cap()), 201);

      const nullDeadline = await patch(auth, s.id, { deadline: null });
      expect(nullDeadline.status).toBe(400);
      expect(errorsOf(nullDeadline)[0]).toMatchObject({
        code: 'isNotEmpty',
        attr: 'deadline',
      });

      const capDeadline = await patch(auth, c.id, { deadline: '2027-12-31' });
      expect(errorsOf(capDeadline)[0].code).toBe('deadlineNotAllowed');

      const capSaved = await patch(auth, c.id, { savedAmount: 10 });
      expect(capSaved.status).toBe(400);
      expect(errorsOf(capSaved)[0].code).toBe('savedAmountNotAllowed');

      // Nilai netral (0 / null) dari formulir utuh diterima.
      const neutral = await patch(auth, c.id, {
        savedAmount: 0,
        deadline: null,
        targetAmount: 900_000,
      });
      expect(goalOf(neutral)).toMatchObject({
        targetAmount: 900_000,
        savedAmount: 0,
      });
    });

    it('savedAmount dikoreksi turun menjepit startSavedAmount (setoran tidak negatif)', async () => {
      const { auth } = await newUser();
      const a = goalOf(
        await post(auth, savings({ savedAmount: 5_000_000 })),
        201,
      );

      await patch(auth, a.id, { savedAmount: 3_000_000 });
      expect((await rowOf(a.id)).startSavedAmount).toBe(3_000_000);

      await patch(auth, a.id, { savedAmount: 4_000_000 });
      expect((await rowOf(a.id)).startSavedAmount).toBe(3_000_000);
    });

    it('target pengguna lain atau tidak ada → 404; ID bukan UUID → 400; milik orang lain tidak berubah', async () => {
      const { auth } = await newUser();
      const mine = goalOf(await post(auth, savings({ name: 'Milikku' })), 201);

      const idor = await patch(bobAuth, mine.id, {
        name: 'Dibajak',
        isPrimary: true,
        archived: true,
      });
      expect(idor.status).toBe(404);
      expect(errorsOf(idor)[0].code).toBe('notFound');
      expect((await rowOf(mine.id)).name).toBe('Milikku');
      expect((await rowOf(mine.id)).archivedAt).toBeNull();

      expect((await patch(auth, randomUUID(), {})).status).toBe(404);
      expect((await patch(auth, 'bukan-uuid', {})).status).toBe(400);
    });
  });

  describe('arsip dan buka arsip', () => {
    it('arsip target utama → target aktif tertua naik; archivedAt terisi dan idempoten', async () => {
      const { user, auth } = await newUser();
      const a = await createGoal(ds, {
        userId: user.id,
        isPrimary: true,
        createdAt: new Date('2027-01-01T00:00:00Z'),
      });
      const c = await createGoal(ds, {
        userId: user.id,
        createdAt: new Date('2027-01-03T00:00:00Z'),
      });
      const b = await createGoal(ds, {
        userId: user.id,
        createdAt: new Date('2027-01-02T00:00:00Z'),
      });

      const archived = goalOf(await patch(auth, a.id, { archived: true }));
      expect(archived.isPrimary).toBe(false);
      expect(archived.archivedAt).toEqual(ANY_STRING);
      expect((await primariesOf(user.id)).map((g) => g.id)).toEqual([b.id]);
      expect((await rowOf(c.id)).isPrimary).toBe(false);

      const again = goalOf(await patch(auth, a.id, { archived: true }));
      expect(again.archivedAt).toBe(archived.archivedAt);
      expect((await primariesOf(user.id)).map((g) => g.id)).toEqual([b.id]);
    });

    it('arsip target non-utama tidak mengubah utama', async () => {
      const { user, auth } = await newUser();
      const a = goalOf(await post(auth, savings({ name: 'A' })), 201);
      const b = goalOf(await post(auth, savings({ name: 'B' })), 201);

      await patch(auth, b.id, { archived: true });

      expect((await primariesOf(user.id)).map((g) => g.id)).toEqual([a.id]);
    });

    it('buka arsip: ditolak bila sudah 3 aktif; bila tidak, kembali sebagai non-utama', async () => {
      const { user, auth } = await newUser();
      const a = goalOf(await post(auth, savings({ name: 'A' })), 201);
      const b = goalOf(await post(auth, savings({ name: 'B' })), 201);
      await post(auth, savings({ name: 'C' }));
      await patch(auth, b.id, { archived: true });
      await post(auth, savings({ name: 'D' }));

      const full = await patch(auth, b.id, { archived: false });
      expect(full.status).toBe(409);
      expect(errorsOf(full)[0].code).toBe('goalLimitReached');
      expect((await rowOf(b.id)).archivedAt).not.toBeNull();

      await patch(auth, a.id, { archived: true });
      const reopened = goalOf(await patch(auth, b.id, { archived: false }));
      expect(reopened.archivedAt).toBeNull();
      expect(reopened.isPrimary).toBe(false);
      expect(await primariesOf(user.id)).toHaveLength(1);
    });

    it('buka arsip tanpa target aktif lain → langsung utama; dengan isPrimary: true → mengambil alih', async () => {
      const { user, auth } = await newUser();
      await putBudget(auth, { income: 10_000_000 });
      const a = goalOf(await post(auth, savings({ name: 'A' })), 201);
      await patch(auth, a.id, { archived: true });
      expect(await primariesOf(user.id)).toHaveLength(0);
      expect(await getBudget(auth)).toMatchObject({
        savingsTarget: 0,
        primaryGoalId: null,
      });

      expect(
        goalOf(await patch(auth, a.id, { archived: false })).isPrimary,
      ).toBe(true);
      expect((await getBudget(auth)).savingsTarget).toBe(1_200_000);

      const b = goalOf(await post(auth, savings({ name: 'B' })), 201);
      await patch(auth, b.id, { archived: true });
      const back = goalOf(
        await patch(auth, b.id, { archived: false, isPrimary: true }),
      );
      expect(back.isPrimary).toBe(true);
      expect((await primariesOf(user.id)).map((g) => g.id)).toEqual([b.id]);
    });

    it('arsip + isPrimary: true dalam satu permintaan → 400 goalArchived', async () => {
      const { auth } = await newUser();
      const a = goalOf(await post(auth, savings()), 201);
      const b = goalOf(await post(auth, savings({ name: 'B' })), 201);

      const res = await patch(auth, b.id, { archived: true, isPrimary: true });
      expect(res.status).toBe(400);
      expect(errorsOf(res)[0]).toMatchObject({
        code: 'goalArchived',
        attr: 'isPrimary',
      });
      expect((await rowOf(b.id)).archivedAt).toBeNull();
      expect((await rowOf(a.id)).isPrimary).toBe(true);
    });

    it('target yang diarsip tidak ada di daftar default tetapi ada di status=archived', async () => {
      const { auth } = await newUser();
      const a = goalOf(await post(auth, savings({ name: 'A' })), 201);
      const b = goalOf(await post(auth, savings({ name: 'B' })), 201);
      await patch(auth, b.id, { archived: true });

      expect(goalsOf(await list(auth)).map((g) => g.id)).toEqual([a.id]);
      expect(
        goalsOf(await list(auth, '?status=archived')).map((g) => g.id),
      ).toEqual([b.id]);
      expect(goalsOf(await list(auth, '?status=all'))).toHaveLength(2);
    });
  });

  describe('DELETE /goals/:id', () => {
    it('hapus → 204 tanpa body; baris hilang; hapus lagi → 404', async () => {
      const { auth } = await newUser();
      const a = goalOf(await post(auth, savings()), 201);

      const res = await del(auth, a.id);
      expect(res.status).toBe(204);
      expect(res.text).toBe('');
      expect(await ds.getRepository(Goal).countBy({ id: a.id })).toBe(0);
      expect((await del(auth, a.id)).status).toBe(404);
    });

    it('hapus utama → target aktif tertua naik; hapus non-utama atau yang diarsip tidak mengubah utama', async () => {
      const { user, auth } = await newUser();
      const a = await createGoal(ds, {
        userId: user.id,
        isPrimary: true,
        createdAt: new Date('2027-01-01T00:00:00Z'),
      });
      const c = await createGoal(ds, {
        userId: user.id,
        createdAt: new Date('2027-01-03T00:00:00Z'),
      });
      const b = await createGoal(ds, {
        userId: user.id,
        createdAt: new Date('2027-01-02T00:00:00Z'),
      });
      const old = await createGoal(ds, {
        userId: user.id,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        archivedAt: new Date('2027-01-05T00:00:00Z'),
      });

      expect((await del(auth, a.id)).status).toBe(204);
      // Yang diarsip (lebih tua) tidak dipromosikan.
      expect((await primariesOf(user.id)).map((g) => g.id)).toEqual([b.id]);

      expect((await del(auth, c.id)).status).toBe(204);
      expect((await del(auth, old.id)).status).toBe(204);
      expect((await primariesOf(user.id)).map((g) => g.id)).toEqual([b.id]);
    });

    it('hapus membebaskan slot: setelah 3 aktif, hapus satu lalu buat lagi', async () => {
      const { auth } = await newUser();
      const ids: string[] = [];
      for (const name of ['A', 'B', 'C']) {
        ids.push(goalOf(await post(auth, savings({ name })), 201).id);
      }
      expect((await post(auth, savings({ name: 'D' }))).status).toBe(409);

      await del(auth, ids[2]);

      expect((await post(auth, savings({ name: 'D' }))).status).toBe(201);
    });

    it('target pengguna lain → 404 dan tidak terhapus', async () => {
      const { auth } = await newUser();
      const mine = goalOf(await post(auth, savings()), 201);

      const res = await del(bobAuth, mine.id);

      expect(res.status).toBe(404);
      expect(await ds.getRepository(Goal).countBy({ id: mine.id })).toBe(1);
    });
  });

  describe('GET /goals', () => {
    it('default status=active; paginasi dan urutan; milik pengguna lain tidak terlihat', async () => {
      const { auth } = await newUser();
      const names = ['Cadangan', 'Altar', 'Buku'];
      for (const name of names) await post(auth, savings({ name }));
      await post(bobAuth, savings({ name: 'Punya Bob' }));

      const byName = await list(auth, '?orderBy=name:ASC');
      expect(goalsOf(byName).map((g) => g.name)).toEqual([
        'Altar',
        'Buku',
        'Cadangan',
      ]);

      const newest = await list(auth);
      expect(goalsOf(newest).map((g) => g.name)).toEqual([
        'Buku',
        'Altar',
        'Cadangan',
      ]);

      const page = await list(auth, '?orderBy=name:ASC&limit=2&page=2');
      expect(goalsOf(page).map((g) => g.name)).toEqual(['Cadangan']);
      expect((page.body as { meta: unknown }).meta).toEqual({
        page: 2,
        totalPage: 2,
        totalData: 3,
      });

      const all = await list(auth, '?isPaginate=false&limit=1');
      expect(goalsOf(all)).toHaveLength(3);
      expect((all.body as { meta: unknown }).meta).toEqual({
        page: 1,
        totalPage: 1,
        totalData: 3,
      });
    });

    it('pengguna tanpa target → daftar kosong', async () => {
      const { auth } = await newUser();
      const res = await list(auth);
      expect(res.status).toBe(200);
      expect(goalsOf(res)).toEqual([]);
    });

    it.each([
      ['status tidak dikenal', '?status=semua', 'isIn'],
      ['orderBy di luar createdAt/name', '?orderBy=targetAmount:ASC', 'isIn'],
      ['search tidak didukung', '?search=laptop', 'whitelistValidation'],
    ])('400 untuk %s', async (_label, query, code) => {
      const res = await list(aliceAuth, query);
      expect(res.status).toBe(400);
      expect(errorsOf(res)[0].code).toBe(code);
    });
  });

  describe('kemajuan (F03-4)', () => {
    it('tabungan: floor(saved·100/target), dijepit 100', async () => {
      const { auth } = await newUser();
      const a = goalOf(
        await post(
          auth,
          savings({ targetAmount: 10_000_000, savedAmount: 2_599_999 }),
        ),
        201,
      );
      expect(a.progressPercent).toBe(25);

      const done = goalOf(await patch(auth, a.id, { savedAmount: 15_000_000 }));
      expect(done.progressPercent).toBe(100);
      expect(done.monthlyNeed).toBe(0);
      // Sudah tercapai → perkiraan = hari ini.
      expect(done.estimatedDate).toBe(TODAY);
    });

    it('batas belanja: pengeluaran fleksibel periode berjalan / C, boleh > 100 (A-27)', async () => {
      const { user, auth } = await newUser();
      const other = await createUser(ds);
      const account = await createAccount(ds, user.id);
      const flexible = await createCategory(ds, user.id, {
        kind: CategoryKind.FLEXIBLE,
      });
      const fixed = await createCategory(ds, user.id, {
        kind: CategoryKind.FIXED,
      });
      const expense = (
        occurredOn: string,
        amount: number,
        categoryId: string | null,
        over = {},
      ) =>
        createTransaction(ds, user.id, {
          accountId: account.id,
          categoryId,
          occurredOn,
          amount,
          ...over,
        });

      await expense('2027-03-05', 600_000, flexible.id); // U_prev
      await expense(TODAY, 400_000, flexible.id); // s
      await expense('2027-02-28', 5_000_000, flexible.id); // periode lalu
      await expense('2027-03-10', 3_000_000, fixed.id); // kategori tetap
      await expense('2027-03-10', 700_000, flexible.id, {
        deletedAt: new Date(),
      }); // tombstone
      await expense('2027-03-10', 777_000, null, {
        source: TransactionSource.ADJUSTMENT,
      });
      await createTransaction(ds, user.id, {
        accountId: account.id,
        type: TransactionType.INCOME,
        occurredOn: '2027-03-10',
        amount: 2_000_000,
      });
      await createTransaction(ds, other.id, {
        occurredOn: '2027-03-10',
        amount: 9_000_000,
      });

      const goal = goalOf(
        await post(auth, cap({ targetAmount: 800_000 })),
        201,
      );
      expect(goal.progressPercent).toBe(125);

      const bigger = goalOf(
        await patch(auth, goal.id, { targetAmount: 1_000_001 }),
      );
      expect(bigger.progressPercent).toBe(99);
      expect(goalsOf(await list(auth))[0].progressPercent).toBe(99);
    });

    it('batas belanja tanpa pengeluaran → 0', async () => {
      const { auth } = await newUser();
      expect(goalOf(await post(auth, cap()), 201).progressPercent).toBe(0);
    });

    it('estimatedDate: laju setoran per periode penuh sejak dibuat; null bila belum cukup data', async () => {
      const { user, auth } = await newUser();
      // Dibuat 10 Jan (periode Januari tidak penuh): Februari = 1 periode penuh.
      const established = await createGoal(ds, {
        userId: user.id,
        isPrimary: true,
        targetAmount: 12_000_000,
        savedAmount: 1_000_000,
        startSavedAmount: 0,
        createdAt: new Date('2027-01-10T05:00:00Z'),
      });
      const fresh = await createGoal(ds, {
        userId: user.id,
        targetAmount: 12_000_000,
        savedAmount: 1_000_000,
        startSavedAmount: 0,
        createdAt: new Date('2027-03-01T05:00:00Z'),
      });
      const noDeposit = await createGoal(ds, {
        userId: user.id,
        targetAmount: 12_000_000,
        savedAmount: 3_000_000,
        startSavedAmount: 3_000_000,
        createdAt: new Date('2027-01-10T05:00:00Z'),
      });

      const goals = goalsOf(await list(auth));
      const byId = (id: string) => goals.find((g) => g.id === id)!;

      // Sisa 11 juta dengan laju 1 juta/periode: 11 periode mulai Maret → akhir Januari 2028.
      expect(byId(established.id).estimatedDate).toBe('2028-01-31');
      expect(byId(fresh.id).estimatedDate).toBeNull();
      expect(byId(noDeposit.id).estimatedDate).toBeNull();
    });

    it('target diarsip: estimatedDate null', async () => {
      const { user, auth } = await newUser();
      await createGoal(ds, {
        userId: user.id,
        savedAmount: 1_000_000,
        createdAt: new Date('2027-01-10T05:00:00Z'),
        archivedAt: new Date('2027-02-10T05:00:00Z'),
      });

      const [goal] = goalsOf(await list(auth, '?status=archived'));
      expect(goal.estimatedDate).toBeNull();
      expect(goal.progressPercent).toBe(8);
    });
  });

  it('pengguna dengan zona waktu berbeda memakai "hari ini" miliknya (deadline)', async () => {
    // 2027-03-15 05:00Z = 2027-03-14 22:00 di Pacific/Honolulu → kemarin di sana bukan lampau.
    const honolulu = await createUser(ds, { timezone: 'Pacific/Honolulu' });
    const auth = authOf(honolulu);

    const yesterdayThere = await post(
      auth,
      savings({ deadline: '2027-03-14' }),
    );
    expect(yesterdayThere.status).toBe(201);

    const twoDaysAgo = await post(auth, savings({ deadline: '2027-03-13' }));
    expect(twoDaysAgo.status).toBe(400);
    expect(errorsOf(twoDaysAgo)[0].code).toBe('deadlineInPast');
  });
});
