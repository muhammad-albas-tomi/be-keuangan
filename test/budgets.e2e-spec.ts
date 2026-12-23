import { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { BudgetsModule } from 'src/modules/budgets/budgets.module';
import { BudgetsService } from 'src/modules/budgets/budgets.service';
import { Budget } from 'src/modules/budgets/entities/budget.entity';
import { BudgetFixedItem } from 'src/modules/budgets/entities/budget-fixed-item.entity';
import { CategoryAllocation } from 'src/modules/budgets/entities/category-allocation.entity';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { Goal } from 'src/modules/goals/entities/goal.entity';
import { GoalType } from 'src/modules/goals/enums/goal-type.enum';
import { User } from 'src/modules/users/entities/user.entity';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, EntityManager } from 'typeorm';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import { createAccount, createCategory, createUser } from './utils/factories';
import {
  createAllocation,
  createBudget,
  createFixedItem,
  createGoal,
} from './utils/planning-factories';

interface BudgetBody {
  id: string;
  periodStart: string;
  periodEnd: string;
  totalDays: number;
  income: number | null;
  fixedTotal: number;
  fixedItems: {
    id: string;
    name: string;
    amount: number;
    categoryId: string | null;
    dueDay: number | null;
  }[];
  savingsTarget: number;
  primaryGoalId: string | null;
  flexibleFund: number | null;
  maxRealistic: number | null;
  savingsRejected: boolean;
  allocations: { categoryId: string; amount: number }[];
  allocationTotal: number;
  overAllocated: boolean;
  createdAt: string;
  updatedAt: string;
}

interface ErrorBody {
  type: string;
  errors: { code: string; detail: string; attr: string | null }[];
}

const ANY_STRING: unknown = expect.any(String);

/**
 * Jam dibekukan: 2027-03-15 12:00 WIB (Asia/Jakarta). Hanya `Date` yang dipalsukan, supaya
 * timer driver DB tetap nyata. Periode default (`periodStartDay = 1`) = 2027-03-01..2027-03-31.
 */
const NOW = new Date('2027-03-15T05:00:00Z');

describe('Anggaran F02 (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;
  let alice: User;
  let bob: User;
  let aliceAuth: string;
  let bobAuth: string;

  const authOf = (user: User) =>
    `Bearer ${signAccessToken({ id: user.id, email: user.email })}`;

  const getCurrent = (auth: string) =>
    request(http).get('/api/v1/budgets/current').set('Authorization', auth);

  const putCurrent = (auth: string, body: object) =>
    request(http)
      .put('/api/v1/budgets/current')
      .set('Authorization', auth)
      .send(body);

  const dataOf = (res: request.Response) =>
    (res.body as { data: BudgetBody | null }).data;

  const okBudget = (res: request.Response): BudgetBody => {
    expect(res.status).toBe(200);
    return dataOf(res)!;
  };

  const errorsOf = (res: request.Response) => (res.body as ErrorBody).errors;

  /** Pengguna baru per tes: tiap tes mulai dari "belum ada anggaran". */
  const newUser = async (overrides: Partial<User> = {}) => {
    const user = await createUser(ds, overrides);
    return { user, auth: authOf(user) };
  };

  const budgetsOf = (userId: string) =>
    ds.getRepository(Budget).find({
      where: { userId },
      order: { periodStart: 'ASC' },
    });

  /** Menggeser anggaran ke masa lalu lewat DB (jam server tidak dimanipulasi). */
  const moveBudget = (id: string, start: string, end: string) =>
    ds.query(
      `UPDATE budgets SET "periodStart" = $2, "periodEnd" = $3 WHERE id = $1`,
      [id, start, end],
    );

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
    app = await createTestApp({ imports: [BudgetsModule] });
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
    const noToken = await request(http).get('/api/v1/budgets/current');
    expect(noToken.status).toBe(401);
    const noTokenPut = await request(http)
      .put('/api/v1/budgets/current')
      .send({});
    expect(noTokenPut.status).toBe(401);

    const ghost = `Bearer ${signAccessToken({ id: randomUUID(), email: 'ghost@example.test' })}`;
    const res = await getCurrent(ghost);
    expect(res.status).toBe(401);
    expect(errorsOf(res)[0].code).toBe('tokenInvalid');
  });

  describe('GET /budgets/current', () => {
    it('belum pernah ada anggaran → data null dan tidak ada baris dibuat', async () => {
      const { user, auth } = await newUser();

      const res = await getCurrent(auth);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ data: null });
      expect(await budgetsOf(user.id)).toHaveLength(0);
    });

    it('anggaran milik pengguna lain tidak terlihat', async () => {
      const { auth } = await newUser();
      await putCurrent(aliceAuth, { income: 1_000_000 });

      expect(dataOf(await getCurrent(auth))).toBeNull();
      expect(dataOf(await getCurrent(bobAuth))).toBeNull();
      expect(dataOf(await getCurrent(aliceAuth))!.income).toBe(1_000_000);
    });
  });

  describe('PUT /budgets/current', () => {
    it('membuat periode berjalan (periodFor) dengan bentuk BudgetDto penuh', async () => {
      const { auth } = await newUser();

      const res = await putCurrent(auth, {});

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: {
          id: ANY_STRING,
          periodStart: '2027-03-01',
          periodEnd: '2027-03-31',
          totalDays: 31,
          income: null,
          fixedTotal: 0,
          fixedItems: [],
          savingsTarget: 0,
          primaryGoalId: null,
          flexibleFund: null,
          maxRealistic: null,
          savingsRejected: false,
          allocations: [],
          allocationTotal: 0,
          overAllocated: false,
          createdAt: ANY_STRING,
          updatedAt: ANY_STRING,
        },
      });
    });

    it('periode mengikuti periodStartDay dan zona waktu pengguna', async () => {
      // 15 Maret 12:00 WIB; hari mulai 25 → periode 25 Feb..24 Mar (28 hari: 2027 bukan kabisat).
      const { auth } = await newUser({ periodStartDay: 25 });
      const early = await putCurrent(auth, {});
      expect(okBudget(early)).toMatchObject({
        periodStart: '2027-02-25',
        periodEnd: '2027-03-24',
        totalDays: 28,
      });

      // Honolulu (UTC−10): saat itu masih 14 Maret 19:00, jadi periode 15 Feb..14 Mar.
      const pacific = await newUser({
        timezone: 'Pacific/Honolulu',
        periodStartDay: 15,
      });
      expect(okBudget(await putCurrent(pacific.auth, {}))).toMatchObject({
        periodStart: '2027-02-15',
        periodEnd: '2027-03-14',
      });
    });

    it('contoh PRD: P 8 jt, T 3 jt, S 1,5 jt → F 3,5 jt', async () => {
      const { user, auth } = await newUser();
      const goal = await createGoal(ds, {
        userId: user.id,
        type: GoalType.SAVINGS,
        targetAmount: 18_000_000,
        savedAmount: 0,
        deadline: '2028-02-28', // Mar 2027..Feb 2028 = 12 periode → 1,5 jt/periode
        isPrimary: true,
      });

      const res = await putCurrent(auth, {
        income: 8_000_000,
        fixedItems: [
          { name: 'Sewa kos', amount: 2_000_000, dueDay: 5 },
          { name: 'Listrik', amount: 1_000_000 },
        ],
      });

      expect(okBudget(res)).toMatchObject({
        income: 8_000_000,
        fixedTotal: 3_000_000,
        savingsTarget: 1_500_000,
        primaryGoalId: goal.id,
        flexibleFund: 3_500_000,
        maxRealistic: 5_000_000,
        savingsRejected: false,
      });
    });

    it('P/T turun sehingga S > P − T → savingsRejected, F negatif, maxRealistic = P − T', async () => {
      const { user, auth } = await newUser();
      await createGoal(ds, {
        userId: user.id,
        targetAmount: 18_000_000,
        deadline: '2028-02-28',
        isPrimary: true,
      });
      await putCurrent(auth, { income: 8_000_000 });

      const res = await putCurrent(auth, {
        income: 4_000_000,
        fixedItems: [{ name: 'Cicilan', amount: 3_000_000 }],
      });

      expect(okBudget(res)).toMatchObject({
        savingsTarget: 1_500_000,
        flexibleFund: -500_000,
        maxRealistic: 1_000_000,
        savingsRejected: true,
      });
    });

    it('target batas belanja utama → S 0 dan F = min(C, P − T)', async () => {
      const { user, auth } = await newUser();
      const cap = await createGoal(ds, {
        userId: user.id,
        type: GoalType.SPENDING_CAP,
        targetAmount: 2_000_000,
        isPrimary: true,
      });
      const fixedItems = [{ name: 'Sewa', amount: 3_000_000 }];

      const small = okBudget(
        await putCurrent(auth, { income: 8_000_000, fixedItems }),
      );
      expect(small).toMatchObject({
        savingsTarget: 0,
        primaryGoalId: cap.id,
        flexibleFund: 2_000_000,
        savingsRejected: false,
      });

      await ds.getRepository(Goal).update(cap.id, { targetAmount: 9_000_000 });
      const large = okBudget(await putCurrent(auth, {}));
      expect(large.flexibleFund).toBe(5_000_000);
    });

    it('target non-utama dan target yang diarsip tidak memengaruhi F', async () => {
      const { user, auth } = await newUser();
      await createGoal(ds, {
        userId: user.id,
        targetAmount: 18_000_000,
        deadline: '2028-02-28',
        isPrimary: false,
      });
      await createGoal(ds, {
        userId: user.id,
        type: GoalType.SPENDING_CAP,
        targetAmount: 1_000_000,
        isPrimary: true,
        archivedAt: new Date(),
      });

      const res = await putCurrent(auth, { income: 5_000_000 });

      expect(okBudget(res)).toMatchObject({
        savingsTarget: 0,
        primaryGoalId: null,
        flexibleFund: 5_000_000,
      });
    });

    it('income null mengosongkan P: tanpa F, maxRealistic, dan savingsRejected', async () => {
      const { auth } = await newUser();
      await putCurrent(auth, { income: 8_000_000 });

      const res = await putCurrent(auth, { income: null });

      expect(okBudget(res)).toMatchObject({
        income: null,
        flexibleFund: null,
        maxRealistic: null,
        savingsRejected: false,
        overAllocated: false,
      });
    });

    it('fixedItems mengganti semua butir; tanpa fixedItems butir dipertahankan', async () => {
      const { auth } = await newUser();
      await putCurrent(auth, {
        fixedItems: [
          { name: 'A', amount: 100 },
          { name: 'B', amount: 200 },
        ],
      });

      const incomeOnly = okBudget(await putCurrent(auth, { income: 1_000 }));
      expect(incomeOnly.fixedItems.map((i) => i.name)).toEqual(['A', 'B']);
      expect(incomeOnly.fixedTotal).toBe(300);

      const replaced = okBudget(
        await putCurrent(auth, { fixedItems: [{ name: ' C ', amount: 50 }] }),
      );
      expect(replaced.fixedItems).toEqual([
        {
          id: ANY_STRING,
          name: 'C',
          amount: 50,
          categoryId: null,
          dueDay: null,
        },
      ]);
      expect(replaced.fixedTotal).toBe(50);
      expect(replaced.income).toBe(1_000);

      const cleared = okBudget(await putCurrent(auth, { fixedItems: [] }));
      expect(cleared.fixedItems).toEqual([]);
      expect(cleared.fixedTotal).toBe(0);
    });

    it('butir diurutkan menurut jatuh tempo (tanpa jatuh tempo terakhir), lalu nama', async () => {
      const { auth } = await newUser();

      const res = await putCurrent(auth, {
        fixedItems: [
          { name: 'Zeta', amount: 1 },
          { name: 'Beta', amount: 1, dueDay: 20 },
          { name: 'Alfa', amount: 1, dueDay: 20 },
          { name: 'Gamma', amount: 1, dueDay: 3 },
        ],
      });

      expect(okBudget(res).fixedItems.map((i) => i.name)).toEqual([
        'Gamma',
        'Alfa',
        'Beta',
        'Zeta',
      ]);
    });

    it('kategori butir fixed milik sendiri diterima (termasuk yang diarsip)', async () => {
      const { user, auth } = await newUser();
      const rent = await createCategory(ds, user.id, {
        kind: CategoryKind.FIXED,
      });
      const old = await createCategory(ds, user.id, {
        kind: CategoryKind.FIXED,
        archivedAt: new Date(),
      });

      const res = await putCurrent(auth, {
        fixedItems: [
          { name: 'Sewa', amount: 10, categoryId: rent.id },
          { name: 'Lama', amount: 20, categoryId: old.id },
        ],
      });

      const items = okBudget(res).fixedItems;
      expect(items.map((i) => i.categoryId).sort()).toEqual(
        [rent.id, old.id].sort(),
      );
    });

    it('kategori butir bukan fixed / milik pengguna lain / tak ada → 400 fixedItemCategoryInvalid per butir, tanpa efek samping', async () => {
      const { user, auth } = await newUser();
      const flexible = await createCategory(ds, user.id);
      const fixed = await createCategory(ds, user.id, {
        kind: CategoryKind.FIXED,
      });
      const bobFixed = await createCategory(ds, bob.id, {
        kind: CategoryKind.FIXED,
      });

      const res = await putCurrent(auth, {
        income: 5_000_000,
        fixedItems: [
          { name: 'Ok', amount: 1, categoryId: fixed.id },
          { name: 'Fleksibel', amount: 1, categoryId: flexible.id },
          { name: 'Milik bob', amount: 1, categoryId: bobFixed.id },
          { name: 'Hantu', amount: 1, categoryId: randomUUID() },
        ],
      });

      expect(res.status).toBe(400);
      expect((res.body as ErrorBody).type).toBe('validationError');
      expect(errorsOf(res)).toEqual(
        [1, 2, 3].map((index) => ({
          code: 'fixedItemCategoryInvalid',
          detail: ANY_STRING,
          attr: `fixedItems[${index}].categoryId`,
        })),
      );
      // Transaksi dibatalkan: periode yang akan dibuat PUT ini tidak tersisa.
      expect(await budgetsOf(user.id)).toHaveLength(0);
    });

    it('validasi: setiap pelanggaran dilaporkan dengan attr berindeks', async () => {
      const { auth } = await newUser();

      const res = await putCurrent(auth, {
        fixedItems: [
          { name: '   ', amount: 1 },
          { name: 'x', amount: 0 },
          { name: 'x', amount: 1.5 },
          { name: 'x', amount: 1, dueDay: 32 },
          { name: 'x', amount: 1, categoryId: 'bukan-uuid' },
          { name: 'x'.repeat(51), amount: 1 },
          { name: 'x', amount: 1, extra: true },
          'bukan objek',
        ],
      });

      expect(res.status).toBe(400);
      expect(errorsOf(res).map(({ code, attr }) => ({ code, attr }))).toEqual([
        { code: 'isNotEmpty', attr: 'fixedItems[0].name' },
        { code: 'min', attr: 'fixedItems[1].amount' },
        { code: 'isInt', attr: 'fixedItems[2].amount' },
        { code: 'max', attr: 'fixedItems[3].dueDay' },
        { code: 'isUuid', attr: 'fixedItems[4].categoryId' },
        { code: 'maxLength', attr: 'fixedItems[5].name' },
        { code: 'whitelistValidation', attr: 'fixedItems[6].extra' },
        { code: 'isObject', attr: 'fixedItems[7]' },
      ]);
    });

    it('validasi amplop: income, fixedItems, dan properti asing', async () => {
      const { auth } = await newUser();
      const code = async (body: object) => {
        const res = await putCurrent(auth, body);
        expect(res.status).toBe(400);
        const [first] = errorsOf(res);
        return `${first.code}@${first.attr}`;
      };

      expect(await code({ income: -1 })).toBe('min@income');
      expect(await code({ income: 1.5 })).toBe('isInt@income');
      expect(await code({ income: '100' })).toBe('isInt@income');
      expect(await code({ income: Number.MAX_SAFE_INTEGER + 1 })).toBe(
        'max@income',
      );
      expect(await code({ fixedItems: null })).toBe('isArray@fixedItems');
      expect(await code({ fixedItems: {} })).toBe('isArray@fixedItems');
      expect(
        await code({
          fixedItems: Array.from({ length: 51 }, () => ({
            name: 'x',
            amount: 1,
          })),
        }),
      ).toBe('arrayMaxSize@fixedItems');
      expect(await code({ periodStart: '2027-01-01' })).toBe(
        'whitelistValidation@periodStart',
      );
    });

    it('Σ tagihan di atas safe integer ditolak 400 (bukan 500)', async () => {
      const { auth } = await newUser();

      const res = await putCurrent(auth, {
        fixedItems: [
          { name: 'A', amount: Number.MAX_SAFE_INTEGER },
          { name: 'B', amount: 1 },
        ],
      });

      expect(res.status).toBe(400);
      expect(errorsOf(res)).toEqual([
        { code: 'max', detail: ANY_STRING, attr: 'fixedItems' },
      ]);
    });

    it('50 butir dan nominal MAX_SAFE_INTEGER sebagai P diterima', async () => {
      const { auth } = await newUser();

      const res = await putCurrent(auth, {
        income: Number.MAX_SAFE_INTEGER,
        fixedItems: Array.from({ length: 50 }, (_, i) => ({
          name: `Butir ${i}`,
          amount: 1_000,
        })),
      });

      const body = okBudget(res);
      expect(body.fixedItems).toHaveLength(50);
      expect(body.fixedTotal).toBe(50_000);
      expect(body.flexibleFund).toBe(Number.MAX_SAFE_INTEGER - 50_000);
    });

    it('dua PUT serentak tidak menggandakan butir (baris anggaran dikunci)', async () => {
      const { user, auth } = await newUser();
      await putCurrent(auth, {});
      const items = [
        { name: 'A', amount: 100 },
        { name: 'B', amount: 200 },
      ];

      const results = await Promise.all([
        putCurrent(auth, { fixedItems: items }),
        putCurrent(auth, { fixedItems: items }),
      ]);

      expect(results.map((r) => r.status)).toEqual([200, 200]);
      const [budget] = await budgetsOf(user.id);
      const rows = await ds
        .getRepository(BudgetFixedItem)
        .find({ where: { budgetId: budget.id, userId: user.id } });
      expect(rows).toHaveLength(2);
      expect(budget.fixedTotal).toBe(300);
    });
  });

  describe('jatah awal (D-11)', () => {
    it('dibuat dari monthlyLimit kategori fleksibel aktif saja', async () => {
      const { user, auth } = await newUser();
      const food = await createCategory(ds, user.id, {
        monthlyLimit: 1_500_000,
      });
      const noLimit = await createCategory(ds, user.id);
      await createCategory(ds, user.id, {
        kind: CategoryKind.FIXED,
        monthlyLimit: 700_000,
      });
      await createCategory(ds, user.id, {
        monthlyLimit: 900_000,
        archivedAt: new Date(),
      });
      await createCategory(ds, bob.id, { monthlyLimit: 123_000 });

      const res = await putCurrent(auth, { income: 8_000_000 });

      const body = okBudget(res);
      expect(body.allocations).toEqual([
        { categoryId: food.id, amount: 1_500_000 },
      ]);
      expect(body.allocations.map((a) => a.categoryId)).not.toContain(
        noLimit.id,
      );
      expect(body.allocationTotal).toBe(1_500_000);
      expect(body.overAllocated).toBe(false);
    });

    it('overAllocated bila Σ jatah > F; tidak ada jatah → tidak pernah overAllocated', async () => {
      const { user, auth } = await newUser();
      await createCategory(ds, user.id, { monthlyLimit: 3_000_000 });
      await createCategory(ds, user.id, { monthlyLimit: 3_000_000 });

      // F = 5 jt < 6 jt.
      const over = okBudget(
        await putCurrent(auth, {
          income: 8_000_000,
          fixedItems: [{ name: 'Sewa', amount: 3_000_000 }],
        }),
      );
      expect(over).toMatchObject({
        allocationTotal: 6_000_000,
        flexibleFund: 5_000_000,
        overAllocated: true,
      });

      // F = 6 jt = Σ: pas, bukan melebihi.
      expect(
        okBudget(await putCurrent(auth, { fixedItems: [] })).overAllocated,
      ).toBe(false);
      expect(
        okBudget(await putCurrent(auth, { income: 5_999_999 })).overAllocated,
      ).toBe(true);

      // F negatif dan tidak ada jatah sama sekali.
      const empty = await newUser();
      const negative = okBudget(
        await putCurrent(empty.auth, {
          income: 1_000,
          fixedItems: [{ name: 'Sewa', amount: 5_000 }],
        }),
      );
      expect(negative).toMatchObject({
        flexibleFund: -4_000,
        allocationTotal: 0,
        overAllocated: false,
      });
    });
  });

  describe('salin periode lazy (F02-5, K-5)', () => {
    it('GET membuat periode berjalan dari periode lalu: P dan butir disalin, jatah dari default', async () => {
      const { user, auth } = await newUser();
      const rentCategory = await createCategory(ds, user.id, {
        kind: CategoryKind.FIXED,
      });
      const food = await createCategory(ds, user.id, {
        monthlyLimit: 1_000_000,
      });
      const staleOnly = await createCategory(ds, user.id);
      const first = okBudget(
        await putCurrent(auth, {
          income: 8_000_000,
          fixedItems: [
            {
              name: 'Sewa',
              amount: 2_000_000,
              categoryId: rentCategory.id,
              dueDay: 1,
            },
            { name: 'Internet', amount: 400_000, dueDay: 12 },
          ],
        }),
      );
      // Jatah periode lalu (sudah diubah pengguna) tidak ikut disalin.
      await ds.getRepository(CategoryAllocation).delete({ budgetId: first.id });
      await createAllocation(ds, {
        userId: user.id,
        budgetId: first.id,
        categoryId: staleOnly.id,
        amount: 777_000,
      });
      await moveBudget(first.id, '2027-02-01', '2027-02-28');

      const copied = okBudget(await getCurrent(auth));

      expect(copied.id).not.toBe(first.id);
      expect(copied).toMatchObject({
        periodStart: '2027-03-01',
        periodEnd: '2027-03-31',
        totalDays: 31,
        income: 8_000_000,
        fixedTotal: 2_400_000,
      });
      expect(
        copied.fixedItems.map(({ name, amount, categoryId, dueDay }) => ({
          name,
          amount,
          categoryId,
          dueDay,
        })),
      ).toEqual([
        {
          name: 'Sewa',
          amount: 2_000_000,
          categoryId: rentCategory.id,
          dueDay: 1,
        },
        { name: 'Internet', amount: 400_000, categoryId: null, dueDay: 12 },
      ]);
      expect(copied.allocations).toEqual([
        { categoryId: food.id, amount: 1_000_000 },
      ]);

      // Butir baru (id baru), periode lama tetap utuh.
      const oldItems = await ds
        .getRepository(BudgetFixedItem)
        .find({ where: { budgetId: first.id } });
      expect(oldItems).toHaveLength(2);
      expect(
        copied.fixedItems.filter((i) => oldItems.some((o) => o.id === i.id)),
      ).toEqual([]);
      expect(await budgetsOf(user.id)).toHaveLength(2);
    });

    it('PUT juga menyalin dulu periode berjalan sebelum mengubahnya, periode lalu tidak berubah', async () => {
      const { user, auth } = await newUser();
      const first = okBudget(
        await putCurrent(auth, {
          income: 5_000_000,
          fixedItems: [{ name: 'Sewa', amount: 1_000_000 }],
        }),
      );
      await moveBudget(first.id, '2027-02-01', '2027-02-28');

      const res = okBudget(await putCurrent(auth, { income: 6_000_000 }));

      expect(res).toMatchObject({
        periodStart: '2027-03-01',
        income: 6_000_000,
        fixedTotal: 1_000_000,
      });
      const [old] = await budgetsOf(user.id);
      expect(old.id).toBe(first.id);
      expect(old.income).toBe(5_000_000);
    });

    it('S dihitung ulang dari target utama saat periode disalin (savedAmount terkini)', async () => {
      const { user, auth } = await newUser();
      const goal = await createGoal(ds, {
        userId: user.id,
        targetAmount: 18_000_000,
        savedAmount: 0,
        deadline: '2028-02-28',
        isPrimary: true,
      });
      const first = okBudget(await putCurrent(auth, { income: 8_000_000 }));
      expect(first.savingsTarget).toBe(1_500_000);
      await moveBudget(first.id, '2027-02-01', '2027-02-28');
      // 6 jt sudah ditabung; periode Mar 2027..Feb 2028 = 12 periode → (18 − 6) jt / 12 = 1 jt.
      await ds.getRepository(Goal).update(goal.id, { savedAmount: 6_000_000 });

      const copied = okBudget(await getCurrent(auth));

      expect(copied.savingsTarget).toBe(1_000_000);
      expect(copied.flexibleFund).toBe(7_000_000);
    });

    it('pengguna absen beberapa periode: langsung periode yang memuat hari ini', async () => {
      const { user, auth } = await newUser();
      const first = okBudget(await putCurrent(auth, { income: 3_000_000 }));
      await moveBudget(first.id, '2026-10-01', '2026-10-31');

      const res = okBudget(await getCurrent(auth));

      expect(res).toMatchObject({
        periodStart: '2027-03-01',
        periodEnd: '2027-03-31',
        income: 3_000_000,
      });
      expect(await budgetsOf(user.id)).toHaveLength(2);
    });

    it('periode berurutan: awal = hari setelah akhir periode lalu (periodAfter)', async () => {
      const { auth } = await newUser();
      const first = okBudget(await putCurrent(auth, { income: 1_000_000 }));
      // Periode lalu berakhir kemarin (14 Maret) dengan panjang tak lazim.
      await moveBudget(first.id, '2027-02-20', '2027-03-14');

      const res = okBudget(await getCurrent(auth));

      expect(res).toMatchObject({
        periodStart: '2027-03-15',
        periodEnd: '2027-03-31',
        totalDays: 17,
      });
    });

    it('ganti periodStartDay: periode transisi 1–31 hari, periode berjalan tidak berubah', async () => {
      const { user, auth } = await newUser();
      const first = okBudget(await putCurrent(auth, { income: 1_000_000 }));

      // Mengganti hari mulai tidak menggeser periode yang sedang berjalan.
      await ds.getRepository(User).update(user.id, { periodStartDay: 25 });
      expect(okBudget(await getCurrent(auth)).id).toBe(first.id);

      // Periode lama berakhir kemarin; periode berikutnya hanya 15..24 Maret (10 hari).
      await moveBudget(first.id, '2027-02-01', '2027-03-14');
      const transition = okBudget(await getCurrent(auth));
      expect(transition).toMatchObject({
        periodStart: '2027-03-15',
        periodEnd: '2027-03-24',
        totalDays: 10,
      });
    });

    it('dua GET serentak membuat tepat satu periode dengan satu set butir dan jatah', async () => {
      const { user, auth } = await newUser();
      await createCategory(ds, user.id, { monthlyLimit: 500_000 });
      const first = okBudget(
        await putCurrent(auth, {
          income: 2_000_000,
          fixedItems: [{ name: 'Sewa', amount: 1_000 }],
        }),
      );
      await moveBudget(first.id, '2027-02-01', '2027-02-28');

      const results = await Promise.all([
        getCurrent(auth),
        getCurrent(auth),
        getCurrent(auth),
      ]);

      const bodies = results.map(okBudget);
      expect(new Set(bodies.map((b) => b.id)).size).toBe(1);
      for (const body of bodies) {
        expect(body.fixedItems).toHaveLength(1);
        expect(body.allocations).toHaveLength(1);
      }
      const budgets = await budgetsOf(user.id);
      expect(budgets.map((b) => b.periodStart)).toEqual([
        '2027-02-01',
        '2027-03-01',
      ]);
      expect(
        await ds.getRepository(BudgetFixedItem).countBy({ userId: user.id }),
      ).toBe(2);
      // Satu jatah per periode (periode pertama dari PUT, periode kedua dari salinan), tidak ganda.
      expect(
        await ds.getRepository(CategoryAllocation).countBy({ userId: user.id }),
      ).toBe(2);
    });

    it('anggaran yang sudah memuat hari ini tidak dibuat ulang', async () => {
      const { user, auth } = await newUser();
      const existing = await createBudget(ds, {
        userId: user.id,
        periodStart: '2027-03-10',
        periodEnd: '2027-04-09',
        income: 10,
      });

      const res = okBudget(await getCurrent(auth));

      expect(res.id).toBe(existing.id);
      expect(res).toMatchObject({ totalDays: 31, income: 10 });
      expect(await budgetsOf(user.id)).toHaveLength(1);
    });
  });

  describe('BudgetsService (antarmuka internal §3.8)', () => {
    let service: BudgetsService;

    beforeAll(() => {
      service = app.get(BudgetsService);
    });

    it('findCurrent tanpa anggaran → null dan ensureCurrent membuat yang pertama', async () => {
      const { user } = await newUser();

      expect(await service.findCurrent(user.id)).toBeNull();
      const ensured = await ds.transaction((m) =>
        service.ensureCurrent(user.id, m),
      );

      expect(ensured).toMatchObject({
        periodStart: '2027-03-01',
        periodEnd: '2027-03-31',
        income: null,
      });
      expect((await service.findCurrent(user.id))!.id).toBe(ensured.id);
    });

    it('recomputeSavingsTarget mengikuti definisi target, tanpa anggaran tidak berbuat apa-apa', async () => {
      const { user, auth } = await newUser();
      await ds.transaction((m) => service.recomputeSavingsTarget(user.id, m));
      expect(await budgetsOf(user.id)).toHaveLength(0);

      const goal = await createGoal(ds, {
        userId: user.id,
        targetAmount: 18_000_000,
        deadline: '2028-02-28',
        isPrimary: true,
      });
      okBudget(await putCurrent(auth, { income: 8_000_000 }));
      expect((await service.findCurrent(user.id))!.savingsTarget).toBe(
        1_500_000,
      );

      // savedAmount berubah tanpa hitung ulang → S periode ini tetap terkunci (K-6).
      await ds.getRepository(Goal).update(goal.id, { savedAmount: 6_000_000 });
      expect(okBudget(await getCurrent(auth)).savingsTarget).toBe(1_500_000);

      // Definisi target berubah → hitung ulang (6 jt tersimpan, 12 periode: 12 jt / 12 = 1 jt).
      await ds.transaction((m) => service.recomputeSavingsTarget(user.id, m));
      expect(okBudget(await getCurrent(auth))).toMatchObject({
        savingsTarget: 1_000_000,
        flexibleFund: 7_000_000,
      });

      // Target utama diarsipkan → S kembali 0.
      await ds.getRepository(Goal).update(goal.id, { archivedAt: new Date() });
      await ds.transaction((m) => service.recomputeSavingsTarget(user.id, m));
      expect(okBudget(await getCurrent(auth))).toMatchObject({
        savingsTarget: 0,
        primaryGoalId: null,
        flexibleFund: 8_000_000,
      });
    });

    it('toDto dengan manager transaksi tidak menjalankan query paralel pada satu koneksi', async () => {
      const { user } = await newUser();
      const budget = await createBudget(ds, {
        userId: user.id,
        income: 100,
      });
      await createFixedItem(ds, { userId: user.id, budgetId: budget.id });

      type Callback = (...result: unknown[]) => void;
      type PgClient = { query: (...args: unknown[]) => unknown };
      const isCallback = (value: unknown): value is Callback =>
        typeof value === 'function';
      /** Jumlah query yang sedang berjalan bersamaan pada koneksi transaksi (maks) dan total query. */
      const measure = (run: (m: EntityManager) => Promise<unknown>) =>
        ds.transaction(async (m) => {
          // `connect()` bertipe `any`; yang dipakai hanya `query` milik koneksi pg.
          const client = (await m.queryRunner!.connect()) as PgClient;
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
            await run(m);
          } finally {
            client.query = original;
          }
          return { max, total };
        });

      // Kontrol: pengukur memang mendeteksi query paralel pada koneksi yang sama.
      const parallel = await measure((m) =>
        Promise.all([m.find(Goal), m.find(Goal)]),
      );
      expect(parallel.max).toBe(2);

      const sequential = await measure((m) =>
        service.toDto(user.id, budget, m),
      );
      expect(sequential.total).toBeGreaterThanOrEqual(3);
      expect(sequential.max).toBe(1);
    });

    it('toDto hanya membaca butir dan jatah milik pengguna yang diminta', async () => {
      const { user } = await newUser();
      const budget = await createBudget(ds, {
        userId: user.id,
        periodStart: '2027-03-01',
        periodEnd: '2027-03-31',
        income: 100,
      });
      await createFixedItem(ds, {
        userId: user.id,
        budgetId: budget.id,
        amount: 40,
      });
      await createAccount(ds, user.id); // pengaman: baris lain tidak mengganggu

      const dto = await service.toDto(user.id, budget);
      expect(dto.fixedItems).toHaveLength(1);

      // Kunci pengguna lain: butir tidak terbaca (isolasi di tingkat query).
      const foreign = await service.toDto(bob.id, budget);
      expect(foreign.fixedItems).toEqual([]);
    });
  });

  describe('hari dilacak (trackingStartOn, kontrak S4 §7)', () => {
    const trackingOf = async (userId: string) =>
      (await ds.getRepository(User).findOneByOrFail({ id: userId }))
        .trackingStartOn;

    it('income pertama (termasuk 0) di tengah periode = hari ini lokal pengguna; PUT tanpa income tidak mengisi; sesudahnya tidak berubah', async () => {
      // Pago Pago (UTC−11): 2027-03-14 18:00 lokal, tanggal UTC sudah 2027-03-15.
      const { user, auth } = await newUser({ timezone: 'Pacific/Pago_Pago' });
      okBudget(
        await putCurrent(auth, {
          fixedItems: [{ name: 'Sewa', amount: 1_000_000 }],
        }),
      );
      okBudget(await putCurrent(auth, { income: null }));
      expect(await trackingOf(user.id)).toBeNull();

      expect(okBudget(await putCurrent(auth, { income: 0 }))).toMatchObject({
        periodStart: '2027-03-01',
        income: 0,
      });
      expect(await trackingOf(user.id)).toBe('2027-03-14');

      // Lima hari kemudian: dikosongkan, diisi lagi, lalu zona berubah dan diisi lagi.
      jest.setSystemTime(new Date('2027-03-20T05:00:00Z'));
      try {
        // Token baru: token lama sudah kedaluwarsa pada jam ini.
        const later = authOf(user);
        okBudget(await putCurrent(later, { income: null }));
        okBudget(await putCurrent(later, { income: 7_000_000 }));
        await ds
          .getRepository(User)
          .update({ id: user.id }, { timezone: 'Asia/Jakarta' });
        okBudget(await putCurrent(later, { income: 8_000_000 }));
      } finally {
        jest.setSystemTime(NOW);
      }
      expect(await trackingOf(user.id)).toBe('2027-03-14');
    });

    it('PUT ber-income yang ditolak (400) tidak mengisi trackingStartOn', async () => {
      const { user, auth } = await newUser();
      const res = await putCurrent(auth, {
        income: 5_000_000,
        fixedItems: [{ name: 'Sewa', amount: 1, categoryId: randomUUID() }],
      });

      expect(res.status).toBe(400);
      expect(await trackingOf(user.id)).toBeNull();
    });

    it('dua PUT ber-income serentak → keduanya 200 dan satu nilai', async () => {
      const { user, auth } = await newUser();
      await putCurrent(auth, {});

      const results = await Promise.all([
        putCurrent(auth, { income: 1_000_000 }),
        putCurrent(auth, { income: 2_000_000 }),
      ]);

      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect(await trackingOf(user.id)).toBe('2027-03-15');
    });

    it('salinan periode ber-income mengisi yang null, tidak mengubah yang terisi; salinan tanpa income tidak mengisi', async () => {
      const fresh = await newUser();
      const tracked = await newUser({ trackingStartOn: '2027-01-01' });
      const noIncome = await newUser();
      const february = { periodStart: '2027-02-01', periodEnd: '2027-02-28' };
      await createBudget(ds, {
        userId: fresh.user.id,
        ...february,
        income: 4_000_000,
      });
      await createBudget(ds, {
        userId: tracked.user.id,
        ...february,
        income: 4_000_000,
      });
      await createBudget(ds, { userId: noIncome.user.id, ...february });

      for (const { auth } of [fresh, tracked, noIncome]) {
        expect(okBudget(await getCurrent(auth)).periodStart).toBe('2027-03-01');
      }

      expect(await trackingOf(fresh.user.id)).toBe('2027-03-15');
      expect(await trackingOf(tracked.user.id)).toBe('2027-01-01');
      expect(await trackingOf(noIncome.user.id)).toBeNull();
    });
  });
});
