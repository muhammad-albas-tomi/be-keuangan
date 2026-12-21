import { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { AllocationsModule } from 'src/modules/allocations/allocations.module';
import { Budget } from 'src/modules/budgets/entities/budget.entity';
import { CategoryAllocation } from 'src/modules/budgets/entities/category-allocation.entity';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { User } from 'src/modules/users/entities/user.entity';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import { createCategory, createUser } from './utils/factories';
import { createAllocation, createBudget } from './utils/planning-factories';

interface BudgetBody {
  id: string;
  income: number | null;
  flexibleFund: number | null;
  allocations: { categoryId: string; amount: number }[];
  allocationTotal: number;
  overAllocated: boolean;
}

interface ErrorBody {
  type: string;
  errors: { code: string; detail: string; attr: string | null }[];
}

/** 2027-03-15 12:00 WIB: periode default (`periodStartDay = 1`) = 2027-03-01..2027-03-31. */
const NOW = new Date('2027-03-15T05:00:00Z');
const PERIOD = { periodStart: '2027-03-01', periodEnd: '2027-03-31' };
const BASE = '/api/v1/budgets/current/allocations';

describe('Amplop F06 (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;

  const authOf = (user: User) =>
    `Bearer ${signAccessToken({ id: user.id, email: user.email })}`;

  const put = (auth: string, categoryId: string, body: object) =>
    request(http)
      .put(`${BASE}/${categoryId}`)
      .set('Authorization', auth)
      .send(body);

  const move = (auth: string, body: object) =>
    request(http).post(`${BASE}/move`).set('Authorization', auth).send(body);

  const putBudget = (auth: string, body: object) =>
    request(http)
      .put('/api/v1/budgets/current')
      .set('Authorization', auth)
      .send(body);

  const dataOf = (res: request.Response) =>
    (res.body as { data: BudgetBody }).data;
  const errorsOf = (res: request.Response) => (res.body as ErrorBody).errors;
  const amountsOf = (body: BudgetBody) =>
    Object.fromEntries(body.allocations.map((a) => [a.categoryId, a.amount]));

  const rowsOf = (budgetId: string) =>
    ds.getRepository(CategoryAllocation).find({ where: { budgetId } });

  /** Pengguna baru dengan anggaran periode berjalan: F = income − fixedTotal (tanpa target). */
  const setup = async (
    budget: { income: number | null; fixedTotal?: number } = {
      income: 5_000_000,
    },
  ) => {
    const user = await createUser(ds);
    const created = await createBudget(ds, {
      userId: user.id,
      ...PERIOD,
      ...budget,
    });
    const flex = (monthlyLimit: number | null = null) =>
      createCategory(ds, user.id, {
        kind: CategoryKind.FLEXIBLE,
        monthlyLimit,
      });
    return { user, auth: authOf(user), budget: created, flex };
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
    app = await createTestApp({ imports: [AllocationsModule] });
    http = app.getHttpServer();
    ds = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
    jest.useRealTimers();
  });

  it('kedua rute butuh Bearer token', async () => {
    expect(
      (await request(http).put(`${BASE}/${randomUUID()}`).send({ amount: 1 }))
        .status,
    ).toBe(401);
    expect((await request(http).post(`${BASE}/move`).send({})).status).toBe(
      401,
    );
  });

  it('pengguna tanpa anggaran sama sekali → 404 budgetNotFound (tidak ada baris dibuat)', async () => {
    const user = await createUser(ds);
    const category = await createCategory(ds, user.id);

    const res = await put(authOf(user), category.id, { amount: 1000 });
    expect(res.status).toBe(404);
    expect(errorsOf(res)[0].code).toBe('budgetNotFound');

    const moved = await move(authOf(user), {
      fromCategoryId: category.id,
      toCategoryId: (await createCategory(ds, user.id)).id,
      amount: 1000,
    });
    expect(moved.status).toBe(404);
    expect(errorsOf(moved)[0].code).toBe('budgetNotFound');
    expect(await ds.getRepository(Budget).countBy({ userId: user.id })).toBe(0);
  });

  describe('PUT /budgets/current/allocations/:categoryId', () => {
    it('menulis, menimpa, lalu menghapus jatah; respons = BudgetDto penuh', async () => {
      const { auth, budget, flex } = await setup();
      const food = await flex();

      const created = await put(auth, food.id, { amount: 1_200_000 });
      expect(created.status).toBe(200);
      expect(dataOf(created)).toMatchObject({
        id: budget.id,
        flexibleFund: 5_000_000,
        allocations: [{ categoryId: food.id, amount: 1_200_000 }],
        allocationTotal: 1_200_000,
        overAllocated: false,
      });

      const replaced = await put(auth, food.id, { amount: 900_000 });
      expect(dataOf(replaced).allocations).toEqual([
        { categoryId: food.id, amount: 900_000 },
      ]);
      expect(await rowsOf(budget.id)).toHaveLength(1);

      const removed = await put(auth, food.id, { amount: null });
      expect(removed.status).toBe(200);
      expect(dataOf(removed)).toMatchObject({
        allocations: [],
        allocationTotal: 0,
      });
      expect(await rowsOf(budget.id)).toHaveLength(0);

      // Menghapus jatah yang tidak ada bersifat idempoten.
      expect((await put(auth, food.id, { amount: null })).status).toBe(200);
    });

    it('Σ jatah tepat sama dengan F diterima; satu rupiah lebih → 400 allocationExceedsFund', async () => {
      const { auth, flex } = await setup({
        income: 5_000_000,
        fixedTotal: 1_000_000,
      });
      const [a, b] = [await flex(), await flex()];

      expect((await put(auth, a.id, { amount: 3_000_000 })).status).toBe(200);
      const over = await put(auth, b.id, { amount: 1_000_001 });
      expect(over.status).toBe(400);
      expect(errorsOf(over)[0]).toMatchObject({
        code: 'allocationExceedsFund',
        attr: 'amount',
      });
      const exact = await put(auth, b.id, { amount: 1_000_000 });
      expect(dataOf(exact)).toMatchObject({
        flexibleFund: 4_000_000,
        allocationTotal: 4_000_000,
        overAllocated: false,
      });
    });

    it('menimpa jatah yang sama menghitung Σ tanpa jatah lama', async () => {
      const { auth, budget, flex } = await setup({ income: 2_000_000 });
      const a = await flex();
      await createAllocation(ds, {
        userId: budget.userId,
        budgetId: budget.id,
        categoryId: a.id,
        amount: 1_500_000,
      });

      expect((await put(auth, a.id, { amount: 2_000_000 })).status).toBe(200);
    });

    it('income null → 400 incomeRequired, tetapi menghapus jatah tetap boleh', async () => {
      const { auth, budget, flex } = await setup({ income: null });
      const a = await flex();

      const res = await put(auth, a.id, { amount: 1000 });
      expect(res.status).toBe(400);
      expect(errorsOf(res)[0].code).toBe('incomeRequired');
      expect(await rowsOf(budget.id)).toHaveLength(0);

      await createAllocation(ds, {
        userId: budget.userId,
        budgetId: budget.id,
        categoryId: a.id,
        amount: 100_000,
      });
      const removed = await put(auth, a.id, { amount: null });
      expect(removed.status).toBe(200);
      expect(dataOf(removed).allocations).toEqual([]);
    });

    it('F negatif: jatah apa pun ditolak (batas = max(F, 0)), konsisten dengan overAllocated', async () => {
      const { auth, flex } = await setup({
        income: 1_000_000,
        fixedTotal: 2_000_000,
      });
      const a = await flex();

      const res = await put(auth, a.id, { amount: 1 });
      expect(res.status).toBe(400);
      expect(errorsOf(res)[0].code).toBe('allocationExceedsFund');
    });

    it('kategori tetap → 400 categoryNotFlexible; menghapus sisa jatahnya tetap boleh', async () => {
      const { user, auth, budget } = await setup();
      const rent = await createCategory(ds, user.id, {
        kind: CategoryKind.FIXED,
      });

      const res = await put(auth, rent.id, { amount: 1000 });
      expect(res.status).toBe(400);
      expect(errorsOf(res)[0]).toMatchObject({
        code: 'categoryNotFlexible',
        attr: 'categoryId',
      });
      expect(await rowsOf(budget.id)).toHaveLength(0);

      await createAllocation(ds, {
        userId: user.id,
        budgetId: budget.id,
        categoryId: rent.id,
        amount: 500_000,
      });
      expect((await put(auth, rent.id, { amount: null })).status).toBe(200);
      expect(await rowsOf(budget.id)).toHaveLength(0);
    });

    it('IDOR: kategori pengguna lain dan kategori tak ada → 404 notFound, tanpa efek', async () => {
      const { auth, budget } = await setup();
      const other = await createUser(ds);
      const foreign = await createCategory(ds, other.id);

      for (const id of [foreign.id, randomUUID()]) {
        const res = await put(auth, id, { amount: 1000 });
        expect(res.status).toBe(404);
        expect(errorsOf(res)[0]).toMatchObject({
          code: 'notFound',
          attr: 'categoryId',
        });
        const del = await put(auth, id, { amount: null });
        expect(del.status).toBe(404);
      }
      expect(await rowsOf(budget.id)).toHaveLength(0);
    });

    it('anggaran pengguna lain tidak tersentuh', async () => {
      const mine = await setup();
      const theirs = await setup();
      const category = await mine.flex();

      await put(mine.auth, category.id, { amount: 1000 });

      expect(await rowsOf(theirs.budget.id)).toHaveLength(0);
      expect(await rowsOf(mine.budget.id)).toHaveLength(1);
    });

    it.each([
      ['0', { amount: 0 }, 'min'],
      ['negatif', { amount: -5 }, 'min'],
      ['pecahan', { amount: 10.5 }, 'isInt'],
      ['string', { amount: '100' }, 'isInt'],
      ['melebihi MAX_SAFE', { amount: Number.MAX_SAFE_INTEGER + 2 }, 'max'],
      ['hilang', {}, 'isInt'],
      ['field tak dikenal', { amount: 100, extra: 1 }, 'whitelistValidation'],
    ])('body tidak valid (%s) → 400', async (_name, body, code) => {
      const { auth, flex } = await setup();
      const category = await flex();

      const res = await put(auth, category.id, body);
      expect(res.status).toBe(400);
      expect(errorsOf(res)[0].code).toBe(code);
    });

    it(':categoryId bukan UUID → 400', async () => {
      const { auth } = await setup();
      const res = await put(auth, 'bukan-uuid', { amount: 1000 });
      expect(res.status).toBe(400);
      expect(errorsOf(res)[0]).toMatchObject({
        code: 'isUuid',
        attr: 'categoryId',
      });
    });

    it('F turun lewat PUT /budgets/current → overAllocated; jatah boleh diturunkan, tidak dinaikkan', async () => {
      const { auth, flex } = await setup({ income: 5_000_000 });
      const [a, b] = [await flex(), await flex()];
      await put(auth, a.id, { amount: 2_000_000 });
      await put(auth, b.id, { amount: 2_000_000 });

      const lowered = await putBudget(auth, { income: 3_000_000 });
      expect(dataOf(lowered)).toMatchObject({
        flexibleFund: 3_000_000,
        allocationTotal: 4_000_000,
        overAllocated: true,
      });

      const raise = await put(auth, a.id, { amount: 2_000_001 });
      expect(raise.status).toBe(400);
      expect(errorsOf(raise)[0].code).toBe('allocationExceedsFund');

      // Turun sebagian (Σ masih > F) tidak diblokir; Σ lalu mencapai F → overAllocated hilang.
      const partial = await put(auth, a.id, { amount: 1_500_000 });
      expect(dataOf(partial)).toMatchObject({
        allocationTotal: 3_500_000,
        overAllocated: true,
      });
      const fixed = await put(auth, b.id, { amount: 1_500_000 });
      expect(dataOf(fixed)).toMatchObject({
        allocationTotal: 3_000_000,
        overAllocated: false,
      });
    });

    it('periode baru dibuat lazy (jatah dari monthlyLimit) sebelum jatah ditulis', async () => {
      const user = await createUser(ds);
      await createBudget(ds, {
        userId: user.id,
        periodStart: '2027-02-01',
        periodEnd: '2027-02-28',
        income: 4_000_000,
      });
      const limited = await createCategory(ds, user.id, {
        monthlyLimit: 700_000,
      });
      const plain = await createCategory(ds, user.id);

      const res = await put(authOf(user), plain.id, { amount: 300_000 });

      expect(res.status).toBe(200);
      const body = dataOf(res);
      expect(amountsOf(body)).toEqual({
        [limited.id]: 700_000,
        [plain.id]: 300_000,
      });
      const budgets = await ds
        .getRepository(Budget)
        .find({ where: { userId: user.id }, order: { periodStart: 'ASC' } });
      expect(budgets.map((b) => b.periodStart)).toEqual([
        '2027-02-01',
        '2027-03-01',
      ]);
      expect(body.id).toBe(budgets[1].id);
    });

    it('dua PUT serentak tidak bisa sama-sama lolos cek Σ ≤ F', async () => {
      const { auth, budget, flex } = await setup({ income: 1_000_000 });
      const [a, b] = [await flex(), await flex()];

      const results = await Promise.all([
        put(auth, a.id, { amount: 800_000 }),
        put(auth, b.id, { amount: 800_000 }),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
      const rows = await rowsOf(budget.id);
      expect(rows).toHaveLength(1);
      expect(rows[0].amount).toBe(800_000);
    });
  });

  describe('POST /budgets/current/allocations/move', () => {
    it('memindah sebagian: asal berkurang, tujuan baru/lama bertambah, Σ tetap', async () => {
      const { auth, budget, flex } = await setup();
      const [from, to, other] = [await flex(), await flex(), await flex()];
      for (const [category, amount] of [
        [from, 1_000_000],
        [other, 300_000],
      ] as const) {
        await createAllocation(ds, {
          userId: budget.userId,
          budgetId: budget.id,
          categoryId: category.id,
          amount,
        });
      }

      const first = await move(auth, {
        fromCategoryId: from.id,
        toCategoryId: to.id,
        amount: 400_000,
      });
      expect(first.status).toBe(200);
      expect(amountsOf(dataOf(first))).toEqual({
        [from.id]: 600_000,
        [to.id]: 400_000,
        [other.id]: 300_000,
      });
      expect(dataOf(first).allocationTotal).toBe(1_300_000);

      const second = await move(auth, {
        fromCategoryId: from.id,
        toCategoryId: to.id,
        amount: 100_000,
      });
      expect(amountsOf(dataOf(second))).toMatchObject({
        [from.id]: 500_000,
        [to.id]: 500_000,
      });
      expect(dataOf(second).allocationTotal).toBe(1_300_000);
    });

    it('memindah seluruh jatah asal → baris asal dihapus (tidak ada amount 0)', async () => {
      const { auth, budget, flex } = await setup();
      const [from, to] = [await flex(), await flex()];
      await createAllocation(ds, {
        userId: budget.userId,
        budgetId: budget.id,
        categoryId: from.id,
        amount: 250_000,
      });

      const res = await move(auth, {
        fromCategoryId: from.id,
        toCategoryId: to.id,
        amount: 250_000,
      });

      expect(res.status).toBe(200);
      expect(dataOf(res).allocations).toEqual([
        { categoryId: to.id, amount: 250_000 },
      ]);
      const rows = await rowsOf(budget.id);
      expect(rows.map((r) => [r.categoryId, r.amount])).toEqual([
        [to.id, 250_000],
      ]);
    });

    it('pindah tetap diizinkan saat overAllocated dan tanpa income (Σ tidak berubah)', async () => {
      const { auth, budget, flex } = await setup({ income: null });
      const [from, to] = [await flex(), await flex()];
      await createAllocation(ds, {
        userId: budget.userId,
        budgetId: budget.id,
        categoryId: from.id,
        amount: 100_000,
      });

      const res = await move(auth, {
        fromCategoryId: from.id,
        toCategoryId: to.id,
        amount: 40_000,
      });

      expect(res.status).toBe(200);
      expect(dataOf(res).allocationTotal).toBe(100_000);
    });

    it('melebihi jatah asal (termasuk asal tanpa jatah) → 400 allocationInsufficient, tidak ada yang berubah', async () => {
      const { auth, budget, flex } = await setup();
      const [from, to, empty] = [await flex(), await flex(), await flex()];
      await createAllocation(ds, {
        userId: budget.userId,
        budgetId: budget.id,
        categoryId: from.id,
        amount: 100_000,
      });
      await createAllocation(ds, {
        userId: budget.userId,
        budgetId: budget.id,
        categoryId: to.id,
        amount: 50_000,
      });

      const tooMuch = await move(auth, {
        fromCategoryId: from.id,
        toCategoryId: to.id,
        amount: 100_001,
      });
      expect(tooMuch.status).toBe(400);
      expect(errorsOf(tooMuch)[0]).toMatchObject({
        code: 'allocationInsufficient',
        attr: 'amount',
      });
      const noRow = await move(auth, {
        fromCategoryId: empty.id,
        toCategoryId: to.id,
        amount: 1,
      });
      expect(errorsOf(noRow)[0].code).toBe('allocationInsufficient');

      const rows = await rowsOf(budget.id);
      expect(
        Object.fromEntries(rows.map((r) => [r.categoryId, r.amount])),
      ).toEqual({ [from.id]: 100_000, [to.id]: 50_000 });
    });

    it('kategori sama → 400 allocationSameCategory', async () => {
      const { auth, flex } = await setup();
      const a = await flex();

      const res = await move(auth, {
        fromCategoryId: a.id,
        toCategoryId: a.id,
        amount: 1,
      });
      expect(res.status).toBe(400);
      expect(errorsOf(res)[0].code).toBe('allocationSameCategory');
    });

    it('kategori tetap di salah satu sisi → 400 categoryNotFlexible dengan attr sisi yang salah', async () => {
      const { user, auth, flex } = await setup();
      const flexible = await flex();
      const fixed = await createCategory(ds, user.id, {
        kind: CategoryKind.FIXED,
      });

      const asFrom = await move(auth, {
        fromCategoryId: fixed.id,
        toCategoryId: flexible.id,
        amount: 1,
      });
      expect(errorsOf(asFrom)[0]).toMatchObject({
        code: 'categoryNotFlexible',
        attr: 'fromCategoryId',
      });
      const asTo = await move(auth, {
        fromCategoryId: flexible.id,
        toCategoryId: fixed.id,
        amount: 1,
      });
      expect(errorsOf(asTo)[0]).toMatchObject({
        code: 'categoryNotFlexible',
        attr: 'toCategoryId',
      });
    });

    it('IDOR: kategori pengguna lain di sisi mana pun → 404 notFound, tanpa efek', async () => {
      const { auth, budget, flex } = await setup();
      const mine = await flex();
      await createAllocation(ds, {
        userId: budget.userId,
        budgetId: budget.id,
        categoryId: mine.id,
        amount: 100_000,
      });
      const foreign = await createCategory(ds, (await createUser(ds)).id);

      const asTo = await move(auth, {
        fromCategoryId: mine.id,
        toCategoryId: foreign.id,
        amount: 10_000,
      });
      expect(asTo.status).toBe(404);
      expect(errorsOf(asTo)[0]).toMatchObject({
        code: 'notFound',
        attr: 'toCategoryId',
      });
      const asFrom = await move(auth, {
        fromCategoryId: foreign.id,
        toCategoryId: mine.id,
        amount: 10_000,
      });
      expect(asFrom.status).toBe(404);
      expect(errorsOf(asFrom)[0].attr).toBe('fromCategoryId');

      const rows = await rowsOf(budget.id);
      expect(rows.map((r) => [r.categoryId, r.amount])).toEqual([
        [mine.id, 100_000],
      ]);
    });

    it.each([
      ['amount 0', { amount: 0 }, 'min'],
      ['amount pecahan', { amount: 1.5 }, 'isInt'],
      ['fromCategoryId bukan UUID', { fromCategoryId: 'x' }, 'isUuid'],
      ['toCategoryId hilang', { toCategoryId: undefined }, 'isUuid'],
    ])('body tidak valid (%s) → 400', async (_name, override, code) => {
      const { auth } = await setup();
      const res = await move(auth, {
        fromCategoryId: randomUUID(),
        toCategoryId: randomUUID(),
        amount: 1,
        ...override,
      });
      expect(res.status).toBe(400);
      expect(errorsOf(res)[0].code).toBe(code);
    });

    it('dua pindah serentak dari jatah yang sama tidak bisa sama-sama lolos', async () => {
      const { auth, budget, flex } = await setup();
      const [from, a, b] = [await flex(), await flex(), await flex()];
      await createAllocation(ds, {
        userId: budget.userId,
        budgetId: budget.id,
        categoryId: from.id,
        amount: 100_000,
      });

      const results = await Promise.all([
        move(auth, {
          fromCategoryId: from.id,
          toCategoryId: a.id,
          amount: 100_000,
        }),
        move(auth, {
          fromCategoryId: from.id,
          toCategoryId: b.id,
          amount: 100_000,
        }),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
      const rows = await rowsOf(budget.id);
      expect(rows).toHaveLength(1);
      expect(rows[0].amount).toBe(100_000);
      expect(rows[0].categoryId).not.toBe(from.id);
    });
  });
});
