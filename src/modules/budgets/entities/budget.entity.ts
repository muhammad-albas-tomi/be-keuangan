import { UserOwnedEntity } from 'src/common/bases/user-owned.entity';
import { bigintTransformer } from 'src/common/transformers/bigint.transformer';
import { Check, Column, Entity, OneToMany, Unique } from 'typeorm';
import type { Relation } from 'typeorm';
import { CategoryAllocation } from './category-allocation.entity';
import { BudgetFixedItem } from './budget-fixed-item.entity';

/** Satu anggaran per pengguna per awal periode (D-12). Bentrok balapan salin periode → `ON CONFLICT`. */
export const BUDGETS_USER_PERIOD_UNIQUE = 'UQ_budgets_user_period';

/**
 * Target FK komposit `(budgetId, userId)` pada anak: DB menolak anak yang `userId`-nya berbeda
 * dari pemilik anggaran (defense-in-depth isolasi pengguna, D-15).
 */
export const BUDGETS_ID_USER_UNIQUE = 'UQ_budgets_id_user';

/**
 * Anggaran satu periode (D-08, K-5): periode eksplisit `[periodStart, periodEnd]`, sehingga
 * mengganti `periodStartDay` tidak mengubah periode yang sedang berjalan.
 */
@Entity('budgets')
@Unique(BUDGETS_USER_PERIOD_UNIQUE, ['userId', 'periodStart'])
@Unique(BUDGETS_ID_USER_UNIQUE, ['id', 'userId'])
@Check('CHK_budgets_period_order', `"periodEnd" >= "periodStart"`)
@Check('CHK_budgets_income', `"income" IS NULL OR "income" >= 0`)
@Check('CHK_budgets_fixed_total', `"fixedTotal" >= 0`)
@Check('CHK_budgets_savings_target', `"savingsTarget" >= 0`)
export class Budget extends UserOwnedEntity {
  /** `YYYY-MM-DD` (kolom `date`; `pg` mengembalikan string). */
  @Column({ type: 'date' })
  periodStart: string;

  @Column({ type: 'date' })
  periodEnd: string;

  /** P rencana (D-08). `null` = belum diisi, sehingga tanpa F dan B_h (F02-4). */
  @Column({ type: 'bigint', nullable: true, transformer: bigintTransformer })
  income: number | null;

  /** T = Σ `budget_fixed_items.amount`, disimpan ulang setiap item berubah (D-08). */
  @Column({ type: 'bigint', default: 0, transformer: bigintTransformer })
  fixedTotal: number;

  /** S terkunci untuk periode ini (K-6); 0 tanpa target tabungan utama. */
  @Column({ type: 'bigint', default: 0, transformer: bigintTransformer })
  savingsTarget: number;

  @OneToMany(() => BudgetFixedItem, (item) => item.budget)
  fixedItems?: Relation<BudgetFixedItem>[];

  @OneToMany(() => CategoryAllocation, (allocation) => allocation.budget)
  allocations?: Relation<CategoryAllocation>[];
}
