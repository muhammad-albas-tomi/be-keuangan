import { NestExpressApplication } from '@nestjs/platform-express';
import { Budget } from 'src/modules/budgets/entities/budget.entity';
import { BudgetFixedItem } from 'src/modules/budgets/entities/budget-fixed-item.entity';
import { CategoryAllocation } from 'src/modules/budgets/entities/category-allocation.entity';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { Goal } from 'src/modules/goals/entities/goal.entity';
import { GoalType } from 'src/modules/goals/enums/goal-type.enum';
import { User } from 'src/modules/users/entities/user.entity';
import { DataSource } from 'typeorm';
import { createTestApp } from './utils/app';
import { createUser } from './utils/factories';
import {
  createAllocation,
  createBudget,
  createCategory,
  createFixedItem,
  createGoal,
} from './utils/planning-factories';

const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const FK_VIOLATION = '23503';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

/** Asersi pada level DB: kode SQLSTATE dan (opsional) nama constraint/indeks yang dilanggar. */
const dbError = (code: string, constraint?: string) => ({
  driverError: { code, ...(constraint ? { constraint } : {}) },
});

describe('Skema perencanaan: budgets, budget_fixed_items, category_allocations, goals (e2e)', () => {
  let app: NestExpressApplication;
  let ds: DataSource;
  let user: User;
  let other: User;

  beforeAll(async () => {
    app = await createTestApp();
    ds = app.get(DataSource);
  });

  beforeEach(async () => {
    // Tabel dikosongkan lewat cascade pengguna: sekaligus memastikan data tes tidak saling bocor.
    await ds.query(`DELETE FROM "users"`);
    user = await createUser(ds);
    other = await createUser(ds);
  });

  afterAll(async () => {
    await app.close();
  });

  const count = async (table: string, userId: string): Promise<number> => {
    const [row] = await ds.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM "${table}" WHERE "userId" = $1`,
      [userId],
    );
    return row.n;
  };

  describe('budgets', () => {
    it('default: fixedTotal dan savingsTarget 0, income null; nominal bigint dan tanggal kembali apa adanya', async () => {
      const created = await createBudget(ds, {
        userId: user.id,
        income: 8_000_000_000_000,
      });

      const row = await ds
        .getRepository(Budget)
        .findOneByOrFail({ id: created.id });
      expect(row).toMatchObject({
        periodStart: '2027-01-01',
        periodEnd: '2027-01-31',
        income: 8_000_000_000_000,
        fixedTotal: 0,
        savingsTarget: 0,
      });
    });

    it('periode satu hari (periodEnd = periodStart) sah, periodEnd sebelum periodStart ditolak', async () => {
      await expect(
        createBudget(ds, {
          userId: user.id,
          periodStart: '2027-02-10',
          periodEnd: '2027-02-10',
        }),
      ).resolves.toBeDefined();

      await expect(
        createBudget(ds, {
          userId: user.id,
          periodStart: '2027-03-10',
          periodEnd: '2027-03-09',
        }),
      ).rejects.toMatchObject(
        dbError(CHECK_VIOLATION, 'CHK_budgets_period_order'),
      );
    });

    it.each([
      ['income negatif', { income: -1 }, 'CHK_budgets_income'],
      ['fixedTotal negatif', { fixedTotal: -1 }, 'CHK_budgets_fixed_total'],
      [
        'savingsTarget negatif',
        { savingsTarget: -1 },
        'CHK_budgets_savings_target',
      ],
    ])('%s ditolak', async (_label, overrides, constraint) => {
      await expect(
        createBudget(ds, { userId: user.id, ...overrides }),
      ).rejects.toMatchObject(dbError(CHECK_VIOLATION, constraint));
    });

    it('income 0 dan nominal 0 sah', async () => {
      await expect(
        createBudget(ds, {
          userId: user.id,
          income: 0,
          fixedTotal: 0,
          savingsTarget: 0,
        }),
      ).resolves.toBeDefined();
    });

    it('unik (userId, periodStart): ganda ditolak; pengguna lain atau periode lain boleh', async () => {
      await createBudget(ds, { userId: user.id });

      await expect(
        createBudget(ds, { userId: user.id, periodEnd: '2027-01-15' }),
      ).rejects.toMatchObject(
        dbError(UNIQUE_VIOLATION, 'UQ_budgets_user_period'),
      );
      await expect(
        createBudget(ds, { userId: other.id }),
      ).resolves.toBeDefined();
      await expect(
        createBudget(ds, {
          userId: user.id,
          periodStart: '2027-02-01',
          periodEnd: '2027-02-28',
        }),
      ).resolves.toBeDefined();
    });

    it('anggaran tidak bisa dibuat untuk pengguna yang tidak ada (FK)', async () => {
      await expect(
        createBudget(ds, { userId: MISSING_ID }),
      ).rejects.toMatchObject(dbError(FK_VIOLATION));
    });
  });

  describe('budget_fixed_items', () => {
    it('butir sah: tanpa kategori dan dueDay (null), dengan kategori fixed dan dueDay 1 / 31', async () => {
      const budget = await createBudget(ds, { userId: user.id });
      const category = await createCategory(ds, {
        userId: user.id,
        kind: CategoryKind.FIXED,
      });

      const plain = await createFixedItem(ds, {
        userId: user.id,
        budgetId: budget.id,
      });
      const first = await createFixedItem(ds, {
        userId: user.id,
        budgetId: budget.id,
        categoryId: category.id,
        dueDay: 1,
      });
      const last = await createFixedItem(ds, {
        userId: user.id,
        budgetId: budget.id,
        dueDay: 31,
      });

      const rows = await ds.getRepository(BudgetFixedItem).find({
        where: { budgetId: budget.id },
        order: { createdAt: 'ASC' },
      });
      expect(rows.map((r) => r.id).sort()).toEqual(
        [plain.id, first.id, last.id].sort(),
      );
      expect(rows.find((r) => r.id === plain.id)).toMatchObject({
        categoryId: null,
        dueDay: null,
        amount: 1_000_000,
      });
      expect(rows.find((r) => r.id === first.id)).toMatchObject({
        categoryId: category.id,
        dueDay: 1,
      });
    });

    it.each([0, 32, -1])('dueDay %i ditolak', async (dueDay) => {
      const budget = await createBudget(ds, { userId: user.id });

      await expect(
        createFixedItem(ds, { userId: user.id, budgetId: budget.id, dueDay }),
      ).rejects.toMatchObject(
        dbError(CHECK_VIOLATION, 'CHK_budget_fixed_items_due_day'),
      );
    });

    it.each([0, -5])('amount %i ditolak (minimal 1)', async (amount) => {
      const budget = await createBudget(ds, { userId: user.id });

      await expect(
        createFixedItem(ds, { userId: user.id, budgetId: budget.id, amount }),
      ).rejects.toMatchObject(
        dbError(CHECK_VIOLATION, 'CHK_budget_fixed_items_amount'),
      );
    });

    it('budgetId dan categoryId yang tidak ada ditolak (FK)', async () => {
      const budget = await createBudget(ds, { userId: user.id });

      await expect(
        createFixedItem(ds, { userId: user.id, budgetId: MISSING_ID }),
      ).rejects.toMatchObject(dbError(FK_VIOLATION));
      await expect(
        createFixedItem(ds, {
          userId: user.id,
          budgetId: budget.id,
          categoryId: MISSING_ID,
        }),
      ).rejects.toMatchObject(dbError(FK_VIOLATION));
    });

    it('menghapus kategori yang dirujuk butir ditolak (NO ACTION), setelah butir hilang boleh', async () => {
      const budget = await createBudget(ds, { userId: user.id });
      const category = await createCategory(ds, { userId: user.id });
      const item = await createFixedItem(ds, {
        userId: user.id,
        budgetId: budget.id,
        categoryId: category.id,
      });

      await expect(
        ds.query(`DELETE FROM "categories" WHERE "id" = $1`, [category.id]),
      ).rejects.toMatchObject(dbError(FK_VIOLATION));

      await ds.query(`DELETE FROM "budget_fixed_items" WHERE "id" = $1`, [
        item.id,
      ]);
      await ds.query(`DELETE FROM "categories" WHERE "id" = $1`, [category.id]);
      expect(await count('categories', user.id)).toBe(0);
    });
  });

  describe('category_allocations', () => {
    it('amount 0 dan negatif ditolak, 1 sah', async () => {
      const budget = await createBudget(ds, { userId: user.id });
      const [a, b, c] = [
        await createCategory(ds, { userId: user.id }),
        await createCategory(ds, { userId: user.id }),
        await createCategory(ds, { userId: user.id }),
      ];

      for (const [category, amount] of [
        [a, 0],
        [b, -1],
      ] as const) {
        await expect(
          createAllocation(ds, {
            userId: user.id,
            budgetId: budget.id,
            categoryId: category.id,
            amount,
          }),
        ).rejects.toMatchObject(
          dbError(CHECK_VIOLATION, 'CHK_category_allocations_amount'),
        );
      }
      await expect(
        createAllocation(ds, {
          userId: user.id,
          budgetId: budget.id,
          categoryId: c.id,
          amount: 1,
        }),
      ).resolves.toBeDefined();
    });

    it('unik (budgetId, categoryId); kategori sama di anggaran lain boleh', async () => {
      const january = await createBudget(ds, { userId: user.id });
      const february = await createBudget(ds, {
        userId: user.id,
        periodStart: '2027-02-01',
        periodEnd: '2027-02-28',
      });
      const category = await createCategory(ds, { userId: user.id });
      await createAllocation(ds, {
        userId: user.id,
        budgetId: january.id,
        categoryId: category.id,
      });

      await expect(
        createAllocation(ds, {
          userId: user.id,
          budgetId: january.id,
          categoryId: category.id,
        }),
      ).rejects.toMatchObject(
        dbError(UNIQUE_VIOLATION, 'UQ_category_allocations_budget_category'),
      );
      await expect(
        createAllocation(ds, {
          userId: user.id,
          budgetId: february.id,
          categoryId: category.id,
        }),
      ).resolves.toBeDefined();
    });

    it('budgetId dan categoryId yang tidak ada ditolak (FK)', async () => {
      const budget = await createBudget(ds, { userId: user.id });
      const category = await createCategory(ds, { userId: user.id });

      await expect(
        createAllocation(ds, {
          userId: user.id,
          budgetId: MISSING_ID,
          categoryId: category.id,
        }),
      ).rejects.toMatchObject(dbError(FK_VIOLATION));
      await expect(
        createAllocation(ds, {
          userId: user.id,
          budgetId: budget.id,
          categoryId: MISSING_ID,
        }),
      ).rejects.toMatchObject(dbError(FK_VIOLATION));
    });

    it('menghapus kategori yang punya jatah ditolak (NO ACTION)', async () => {
      const budget = await createBudget(ds, { userId: user.id });
      const category = await createCategory(ds, { userId: user.id });
      await createAllocation(ds, {
        userId: user.id,
        budgetId: budget.id,
        categoryId: category.id,
      });

      await expect(
        ds.query(`DELETE FROM "categories" WHERE "id" = $1`, [category.id]),
      ).rejects.toMatchObject(dbError(FK_VIOLATION));
      expect(await count('categories', user.id)).toBe(1);
    });

    it('anak dengan userId berbeda dari pemilik anggaran ditolak (FK komposit)', async () => {
      const budget = await createBudget(ds, { userId: user.id });
      const category = await createCategory(ds, { userId: other.id });

      await expect(
        createFixedItem(ds, { userId: other.id, budgetId: budget.id }),
      ).rejects.toMatchObject(dbError(FK_VIOLATION));
      await expect(
        createAllocation(ds, {
          userId: other.id,
          budgetId: budget.id,
          categoryId: category.id,
        }),
      ).rejects.toMatchObject(dbError(FK_VIOLATION));
      expect(await count('budget_fixed_items', other.id)).toBe(0);
      expect(await count('category_allocations', other.id)).toBe(0);
    });

    it('memindahkan userId anak ke pengguna lain lewat UPDATE ditolak (FK komposit)', async () => {
      const budget = await createBudget(ds, { userId: user.id });
      const item = await createFixedItem(ds, {
        userId: user.id,
        budgetId: budget.id,
      });

      await expect(
        ds.query(
          `UPDATE "budget_fixed_items" SET "userId" = $1 WHERE "id" = $2`,
          [other.id, item.id],
        ),
      ).rejects.toMatchObject(dbError(FK_VIOLATION));
    });

    it('menghapus anggaran ikut menghapus butir tetap dan jatahnya, anggaran lain utuh', async () => {
      const doomed = await createBudget(ds, { userId: user.id });
      const kept = await createBudget(ds, {
        userId: user.id,
        periodStart: '2027-02-01',
        periodEnd: '2027-02-28',
      });
      const category = await createCategory(ds, { userId: user.id });
      for (const budget of [doomed, kept]) {
        await createFixedItem(ds, { userId: user.id, budgetId: budget.id });
        await createAllocation(ds, {
          userId: user.id,
          budgetId: budget.id,
          categoryId: category.id,
        });
      }

      await ds.query(`DELETE FROM "budgets" WHERE "id" = $1`, [doomed.id]);

      expect(
        await ds
          .getRepository(BudgetFixedItem)
          .countBy({ budgetId: doomed.id }),
      ).toBe(0);
      expect(
        await ds
          .getRepository(CategoryAllocation)
          .countBy({ budgetId: doomed.id }),
      ).toBe(0);
      expect(
        await ds.getRepository(BudgetFixedItem).countBy({ budgetId: kept.id }),
      ).toBe(1);
      expect(
        await ds
          .getRepository(CategoryAllocation)
          .countBy({ budgetId: kept.id }),
      ).toBe(1);
    });
  });

  describe('goals', () => {
    it('startSavedAmount tersimpan apa adanya dan default 0 (A-19)', async () => {
      const withStart = await createGoal(ds, {
        userId: user.id,
        savedAmount: 700_000,
        startSavedAmount: 300_000,
      });
      const withoutStart = await createGoal(ds, { userId: user.id });

      const rows = await ds
        .getRepository(Goal)
        .find({ where: { userId: user.id } });
      expect(rows.find((r) => r.id === withStart.id)).toMatchObject({
        savedAmount: 700_000,
        startSavedAmount: 300_000,
      });
      expect(rows.find((r) => r.id === withoutStart.id)).toMatchObject({
        startSavedAmount: 0,
      });
    });

    it('default: savedAmount 0, isPrimary false, archivedAt null', async () => {
      const [row] = await ds.query<
        { savedAmount: string; isPrimary: boolean }[]
      >(
        `INSERT INTO "goals" ("userId", "type", "name", "targetAmount", "deadline")
         VALUES ($1, 'savings', 'Dana darurat', 5000, '2027-12-31')
         RETURNING "savedAmount", "isPrimary", "archivedAt"`,
        [user.id],
      );

      expect(row).toMatchObject({
        savedAmount: '0',
        isPrimary: false,
        archivedAt: null,
      });
    });

    it('target tabungan dan batas belanja sah; deadline kembali sebagai string tanggal', async () => {
      const savings = await createGoal(ds, {
        userId: user.id,
        targetAmount: 9_000_000_000_000,
        savedAmount: 250_000,
      });
      const cap = await createGoal(ds, {
        userId: user.id,
        type: GoalType.SPENDING_CAP,
      });

      const rows = await ds
        .getRepository(Goal)
        .find({ where: { userId: user.id } });
      expect(rows.find((r) => r.id === savings.id)).toMatchObject({
        type: 'savings',
        targetAmount: 9_000_000_000_000,
        savedAmount: 250_000,
        deadline: '2027-12-31',
      });
      expect(rows.find((r) => r.id === cap.id)).toMatchObject({
        type: 'spending_cap',
        deadline: null,
        savedAmount: 0,
      });
    });

    it.each([
      ['tipe tidak dikenal', { type: 'bogus' as GoalType }, 'CHK_goals_type'],
      ['targetAmount 0', { targetAmount: 0 }, 'CHK_goals_target_amount'],
      ['savedAmount negatif', { savedAmount: -1 }, 'CHK_goals_saved_amount'],
      [
        'startSavedAmount negatif',
        { startSavedAmount: -1 },
        'CHK_goals_start_saved_amount',
      ],
      [
        'spending_cap dengan startSavedAmount > 0',
        { type: GoalType.SPENDING_CAP, startSavedAmount: 1 },
        'CHK_goals_cap_shape',
      ],
      [
        'savings tanpa deadline',
        { deadline: null },
        'CHK_goals_savings_deadline',
      ],
      [
        'spending_cap dengan deadline',
        { type: GoalType.SPENDING_CAP, deadline: '2027-12-31' },
        'CHK_goals_cap_shape',
      ],
      [
        'spending_cap dengan savedAmount > 0',
        { type: GoalType.SPENDING_CAP, savedAmount: 1 },
        'CHK_goals_cap_shape',
      ],
    ])('%s ditolak', async (_label, overrides, constraint) => {
      await expect(
        createGoal(ds, { userId: user.id, ...overrides }),
      ).rejects.toMatchObject(dbError(CHECK_VIOLATION, constraint));
    });

    it('mengubah target tabungan menjadi tanpa deadline lewat UPDATE ditolak', async () => {
      const goal = await createGoal(ds, { userId: user.id });

      await expect(
        ds.query(`UPDATE "goals" SET "deadline" = NULL WHERE "id" = $1`, [
          goal.id,
        ]),
      ).rejects.toMatchObject(
        dbError(CHECK_VIOLATION, 'CHK_goals_savings_deadline'),
      );
    });

    describe('satu target utama aktif per pengguna', () => {
      it('dua target aktif utama ditolak; yang bukan utama tidak dibatasi', async () => {
        await createGoal(ds, { userId: user.id, isPrimary: true });

        await expect(
          createGoal(ds, { userId: user.id, isPrimary: true }),
        ).rejects.toMatchObject(
          dbError(UNIQUE_VIOLATION, 'UQ_goals_user_primary'),
        );
        await createGoal(ds, { userId: user.id });
        await createGoal(ds, { userId: user.id });
        expect(await count('goals', user.id)).toBe(3);
      });

      it('pengguna lain boleh punya target utama sendiri', async () => {
        await createGoal(ds, { userId: user.id, isPrimary: true });

        await expect(
          createGoal(ds, { userId: other.id, isPrimary: true }),
        ).resolves.toBeDefined();
      });

      it('target utama yang diarsip tidak menghalangi utama baru, tetapi membuka arsip bisa bentrok', async () => {
        const archived = await createGoal(ds, {
          userId: user.id,
          isPrimary: true,
          archivedAt: new Date(),
        });
        await createGoal(ds, { userId: user.id, isPrimary: true });
        await createGoal(ds, {
          userId: user.id,
          isPrimary: true,
          archivedAt: new Date(),
        });

        await expect(
          ds.query(`UPDATE "goals" SET "archivedAt" = NULL WHERE "id" = $1`, [
            archived.id,
          ]),
        ).rejects.toMatchObject(
          dbError(UNIQUE_VIOLATION, 'UQ_goals_user_primary'),
        );
      });

      it('menurunkan utama lama dan menaikkan yang baru dalam satu transaksi berhasil', async () => {
        const first = await createGoal(ds, {
          userId: user.id,
          isPrimary: true,
        });
        const second = await createGoal(ds, { userId: user.id });

        await ds.transaction(async (manager) => {
          await manager.update(Goal, { id: first.id }, { isPrimary: false });
          await manager.update(Goal, { id: second.id }, { isPrimary: true });
        });

        const primaries = await ds
          .getRepository(Goal)
          .find({ where: { userId: user.id, isPrimary: true } });
        expect(primaries.map((g) => g.id)).toEqual([second.id]);
      });
    });
  });

  describe('hapus pengguna (cascade, D-15/D-20)', () => {
    async function seed(owner: User): Promise<void> {
      const flexible = await createCategory(ds, { userId: owner.id });
      const fixed = await createCategory(ds, { userId: owner.id });
      const budget = await createBudget(ds, {
        userId: owner.id,
        income: 8_000_000,
      });
      await createFixedItem(ds, {
        userId: owner.id,
        budgetId: budget.id,
        categoryId: fixed.id,
        dueDay: 5,
      });
      await createAllocation(ds, {
        userId: owner.id,
        budgetId: budget.id,
        categoryId: flexible.id,
      });
      await createGoal(ds, { userId: owner.id, isPrimary: true });
    }

    it('DELETE users → 0 baris di keempat tabel (walau kategori dirujuk NO ACTION), pengguna lain utuh', async () => {
      await seed(user);
      await seed(other);

      await ds.query(`DELETE FROM "users" WHERE "id" = $1`, [user.id]);

      for (const table of [
        'budgets',
        'budget_fixed_items',
        'category_allocations',
        'goals',
        'categories',
      ]) {
        expect([table, await count(table, user.id)]).toEqual([table, 0]);
      }
      expect(await count('budgets', other.id)).toBe(1);
      expect(await count('budget_fixed_items', other.id)).toBe(1);
      expect(await count('category_allocations', other.id)).toBe(1);
      expect(await count('goals', other.id)).toBe(1);
    });
  });
});
