import { UserOwnedEntity } from 'src/common/bases/user-owned.entity';
import { bigintTransformer } from 'src/common/transformers/bigint.transformer';
import { Check, Column, Entity, Index } from 'typeorm';
import { CategoryKind } from '../enums/kind.enum';
import { ICategories } from '../interfaces/categories.interface';

/**
 * Indeks unik ekspresi `("userId", lower("name"))` (A-2): nama kategori unik per pengguna,
 * case-insensitive, termasuk yang diarsip. TypeORM tidak bisa memodelkan indeks ekspresi,
 * jadi dibuat di migrasi dan di sini ditandai `synchronize: false`. Bentrok → 409 `categoryNameTaken`.
 */
export const CATEGORIES_USER_NAME_UNIQUE = 'UQ_categories_user_name';

@Entity('categories')
@Index(CATEGORIES_USER_NAME_UNIQUE, { synchronize: false })
@Check(
  'CHK_categories_monthly_limit',
  `"monthlyLimit" IS NULL OR "monthlyLimit" >= 1`,
)
export class Categories extends UserOwnedEntity implements ICategories {
  @Column({ type: 'varchar', length: 50 })
  name: string;

  @Column({ type: 'enum', enum: CategoryKind, enumName: 'categories_kind' })
  kind: CategoryKind;

  /** Jatah default per periode (D-11), rupiah bigint (D-13). `null` = belum diatur. */
  @Column({ type: 'bigint', nullable: true, transformer: bigintTransformer })
  monthlyLimit: number | null;

  /** Arsip F06-1 (bukan soft delete): `null` = aktif. */
  @Column({ type: 'timestamp with time zone', nullable: true })
  archivedAt: Date | null;
}
