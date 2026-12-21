import { randomUUID } from 'node:crypto';
import { Budget } from 'src/modules/budgets/entities/budget.entity';
import { BudgetFixedItem } from 'src/modules/budgets/entities/budget-fixed-item.entity';
import { CategoryAllocation } from 'src/modules/budgets/entities/category-allocation.entity';
import { Categories } from 'src/modules/categories/entities/categories.entity';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { Goal } from 'src/modules/goals/entities/goal.entity';
import { GoalType } from 'src/modules/goals/enums/goal-type.enum';
import { DataSource, DeepPartial } from 'typeorm';

type UserOwned<T> = DeepPartial<T> & { userId: string };

/** Kategori dengan nama unik acak (indeks unik nama per pengguna). */
export async function createCategory(
  ds: DataSource,
  overrides: UserOwned<Categories>,
): Promise<Categories> {
  const repository = ds.getRepository(Categories);
  return repository.save(
    repository.create({
      name: `Kategori ${randomUUID().slice(0, 8)}`,
      kind: CategoryKind.FLEXIBLE,
      monthlyLimit: null,
      archivedAt: null,
      ...overrides,
    }),
  );
}

/** Anggaran periode 2027-01-01..2027-01-31 tanpa income; `overrides` menimpa default. */
export async function createBudget(
  ds: DataSource,
  overrides: UserOwned<Budget>,
): Promise<Budget> {
  const repository = ds.getRepository(Budget);
  return repository.save(
    repository.create({
      periodStart: '2027-01-01',
      periodEnd: '2027-01-31',
      income: null,
      ...overrides,
    }),
  );
}

export async function createFixedItem(
  ds: DataSource,
  overrides: UserOwned<BudgetFixedItem> & { budgetId: string },
): Promise<BudgetFixedItem> {
  const repository = ds.getRepository(BudgetFixedItem);
  return repository.save(
    repository.create({
      name: `Tagihan ${randomUUID().slice(0, 8)}`,
      amount: 1_000_000,
      categoryId: null,
      dueDay: null,
      ...overrides,
    }),
  );
}

export async function createAllocation(
  ds: DataSource,
  overrides: UserOwned<CategoryAllocation> & {
    budgetId: string;
    categoryId: string;
  },
): Promise<CategoryAllocation> {
  const repository = ds.getRepository(CategoryAllocation);
  return repository.save(repository.create({ amount: 500_000, ...overrides }));
}

/** Target tabungan aktif dengan deadline; `overrides` menimpa default (mis. `type: SPENDING_CAP`). */
export async function createGoal(
  ds: DataSource,
  overrides: UserOwned<Goal>,
): Promise<Goal> {
  const repository = ds.getRepository(Goal);
  const type = overrides.type ?? GoalType.SAVINGS;
  return repository.save(
    repository.create({
      type,
      name: `Target ${randomUUID().slice(0, 8)}`,
      targetAmount: 12_000_000,
      savedAmount: 0,
      deadline: type === GoalType.SAVINGS ? '2027-12-31' : null,
      isPrimary: false,
      archivedAt: null,
      ...overrides,
    }),
  );
}
