import { randomUUID } from 'node:crypto';
import { DailySnapshot } from 'src/modules/daily-limit/entities/daily-snapshot.entity';
import { DailyLimitStatus } from 'src/modules/daily-limit/enums/daily-limit-status.enum';
import { RecurringRule } from 'src/modules/recurring/entities/recurring-rule.entity';
import { RecurringFrequency } from 'src/modules/recurring/enums/recurring-frequency.enum';
import { RecurringRuleType } from 'src/modules/recurring/enums/recurring-rule-type.enum';
import { DataSource, DeepPartial } from 'typeorm';
import { createAccount, createCategory } from './factories';

type UserOwned<T> = DeepPartial<T> & { userId: string };

/**
 * Aturan berulang aktif: pengeluaran harian Rp 50.000 mulai 2027-01-01. Akun dibuat bila
 * `accountId` tidak diisi, kategori dibuat untuk pengeluaran bila `categoryId` tidak diisi.
 * Nilai eksplisit (termasuk `null`) tidak pernah ditimpa, sehingga uji constraint bisa membangun
 * baris yang sengaja tidak valid.
 */
export async function createRecurringRule(
  ds: DataSource,
  overrides: UserOwned<RecurringRule>,
): Promise<RecurringRule> {
  const { userId } = overrides;
  const type = overrides.type ?? RecurringRuleType.EXPENSE;
  const accountId = overrides.accountId ?? (await createAccount(ds, userId)).id;
  const categoryId =
    overrides.categoryId !== undefined
      ? overrides.categoryId
      : type === RecurringRuleType.EXPENSE
        ? (await createCategory(ds, userId)).id
        : null;
  const repository = ds.getRepository(RecurringRule);

  return repository.save(
    repository.create({
      name: `Berulang ${randomUUID().slice(0, 8)}`,
      amount: 50_000,
      note: null,
      frequency: RecurringFrequency.DAILY,
      dayOfWeek: null,
      dayOfMonth: null,
      startOn: '2027-01-01',
      nextRunOn: '2027-01-01',
      lastRunOn: null,
      pausedAt: null,
      lastError: null,
      ...overrides,
      type,
      accountId,
      categoryId,
    }),
  );
}

/** Snapshot hari pertama periode 31 hari (F 3.100.000, belanja 50.000, hijau) pada 2027-01-01. */
export async function createDailySnapshot(
  ds: DataSource,
  overrides: UserOwned<DailySnapshot>,
): Promise<DailySnapshot> {
  const repository = ds.getRepository(DailySnapshot);
  return repository.save(
    repository.create({
      date: '2027-01-01',
      daysLeft: 31,
      totalDays: 31,
      flexibleFund: 3_100_000,
      spentBeforeToday: 0,
      spent: 50_000,
      plannedLimit: 100_000,
      carryOver: 50_000,
      initialPlan: 100_000,
      status: DailyLimitStatus.GREEN,
      ...overrides,
    }),
  );
}
