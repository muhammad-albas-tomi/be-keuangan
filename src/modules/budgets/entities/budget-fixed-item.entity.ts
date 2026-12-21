import { UserOwnedEntity } from 'src/common/bases/user-owned.entity';
import { bigintTransformer } from 'src/common/transformers/bigint.transformer';
import { Categories } from 'src/modules/categories/entities/categories.entity';
import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import type { Relation } from 'typeorm';
import { Budget } from './budget.entity';

export const FIXED_ITEM_NAME_MAX_LENGTH = 50;

/**
 * Butir tagihan tetap (D-08): sumber tunggal T. `budgets.fixedTotal` = jumlah `amount` butir
 * milik anggaran yang sama. Terhapus bersama anggaran (cascade); kategori tidak boleh terhapus
 * selagi dirujuk (NO ACTION, kategori hanya diarsip).
 */
@Entity('budget_fixed_items')
@Check('CHK_budget_fixed_items_amount', `"amount" >= 1`)
@Check(
  'CHK_budget_fixed_items_due_day',
  `"dueDay" IS NULL OR "dueDay" BETWEEN 1 AND 31`,
)
export class BudgetFixedItem extends UserOwnedEntity {
  @Index()
  @Column('uuid')
  budgetId: string;

  @ManyToOne(() => Budget, (budget) => budget.fixedItems, {
    onDelete: 'CASCADE',
  })
  @JoinColumn([
    { name: 'budgetId', referencedColumnName: 'id' },
    { name: 'userId', referencedColumnName: 'userId' },
  ])
  budget?: Relation<Budget>;

  @Column({ type: 'varchar', length: FIXED_ITEM_NAME_MAX_LENGTH })
  name: string;

  @Column({ type: 'bigint', transformer: bigintTransformer })
  amount: number;

  /** Kategori `fixed` opsional (A-26); `null` = tanpa kategori. */
  @Index()
  @Column({ type: 'uuid', nullable: true })
  categoryId: string | null;

  @ManyToOne(() => Categories, { onDelete: 'NO ACTION', nullable: true })
  @JoinColumn({ name: 'categoryId' })
  category?: Categories | null;

  /** Tanggal jatuh tempo 1..31 untuk pengingat (D-08). */
  @Column({ type: 'smallint', nullable: true })
  dueDay: number | null;
}
