import { UserOwnedEntity } from 'src/common/bases/user-owned.entity';
import { bigintTransformer } from 'src/common/transformers/bigint.transformer';
import { Categories } from 'src/modules/categories/entities/categories.entity';
import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  Unique,
} from 'typeorm';
import type { Relation } from 'typeorm';
import { Budget } from './budget.entity';

/** Satu jatah per kategori per anggaran (D-11). */
export const ALLOCATIONS_BUDGET_CATEGORY_UNIQUE =
  'UQ_category_allocations_budget_category';

/**
 * Jatah (amplop) kategori fleksibel per periode (D-11). `budgetId` menggantikan `period_start`
 * pada D-11 (setara, karena anggaran unik per periode, dan ikut ber-cascade). Tidak ada baris
 * untuk "tanpa jatah" (`amount >= 1`). Kategori tidak boleh terhapus selagi dirujuk (NO ACTION).
 */
@Entity('category_allocations')
@Unique(ALLOCATIONS_BUDGET_CATEGORY_UNIQUE, ['budgetId', 'categoryId'])
@Check('CHK_category_allocations_amount', `"amount" >= 1`)
export class CategoryAllocation extends UserOwnedEntity {
  @Index()
  @Column('uuid')
  budgetId: string;

  @ManyToOne(() => Budget, (budget) => budget.allocations, {
    onDelete: 'CASCADE',
  })
  @JoinColumn([
    { name: 'budgetId', referencedColumnName: 'id' },
    { name: 'userId', referencedColumnName: 'userId' },
  ])
  budget?: Relation<Budget>;

  @Index()
  @Column('uuid')
  categoryId: string;

  @ManyToOne(() => Categories, { onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'categoryId' })
  category?: Categories;

  @Column({ type: 'bigint', transformer: bigintTransformer })
  amount: number;
}
