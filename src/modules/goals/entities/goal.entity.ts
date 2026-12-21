import { UserOwnedEntity } from 'src/common/bases/user-owned.entity';
import { bigintTransformer } from 'src/common/transformers/bigint.transformer';
import { Check, Column, Entity, Index } from 'typeorm';
import { GOAL_TYPES, GoalType } from '../enums/goal-type.enum';

export const GOAL_NAME_MAX_LENGTH = 50;

/**
 * Indeks unik parsial `("userId") WHERE "isPrimary" AND "archivedAt" IS NULL` (D-12): paling
 * banyak satu target utama di antara target aktif. Dibuat manual di migrasi CreatePlanning
 * (TypeORM tidak men-generate indeks parsial secara andal, jadi `synchronize: false`).
 * Namanya dipakai memetakan 23505 ke konflik target utama.
 */
export const GOALS_USER_PRIMARY_UNIQUE = 'UQ_goals_user_primary';

@Entity('goals')
@Index(GOALS_USER_PRIMARY_UNIQUE, { synchronize: false })
@Check(
  'CHK_goals_type',
  `"type" IN (${GOAL_TYPES.map((type) => `'${type}'`).join(', ')})`,
)
@Check('CHK_goals_target_amount', `"targetAmount" >= 1`)
@Check('CHK_goals_saved_amount', `"savedAmount" >= 0`)
@Check('CHK_goals_start_saved_amount', `"startSavedAmount" >= 0`)
// savings ⇒ deadline wajib (D-03).
@Check(
  'CHK_goals_savings_deadline',
  `"type" <> 'savings' OR "deadline" IS NOT NULL`,
)
// spending_cap ⇒ tanpa deadline, savedAmount = 0, dan startSavedAmount = 0.
@Check(
  'CHK_goals_cap_shape',
  `"type" <> 'spending_cap' OR ("deadline" IS NULL AND "savedAmount" = 0 AND "startSavedAmount" = 0)`,
)
export class Goal extends UserOwnedEntity {
  @Column({ type: 'varchar', length: 16 })
  type: GoalType;

  @Column({ type: 'varchar', length: GOAL_NAME_MAX_LENGTH })
  name: string;

  /** savings: nominal yang ingin dicapai (X); spending_cap: batas belanja per periode (C). Rupiah (D-13). */
  @Column({ type: 'bigint', transformer: bigintTransformer })
  targetAmount: number;

  /** Selalu 0 untuk spending_cap (CHECK). */
  @Column({ type: 'bigint', default: 0, transformer: bigintTransformer })
  savedAmount: number;

  /**
   * `savedAmount` saat target dibuat (A-19): setoran = `savedAmount - startSavedAmount`, dasar laju
   * `estimatedDate`. Tidak ada CHECK `<= savedAmount`: pengguna boleh mengoreksi `savedAmount`
   * turun, dan service yang menentukan apakah `startSavedAmount` ikut disesuaikan.
   */
  @Column({ type: 'bigint', default: 0, transformer: bigintTransformer })
  startSavedAmount: number;

  /** Format `YYYY-MM-DD` (driver `pg` mengembalikan kolom `date` sebagai string). */
  @Column({ type: 'date', nullable: true })
  deadline: string | null;

  @Column({ type: 'boolean', default: false })
  isPrimary: boolean;

  /** Arsip (bukan soft delete): `null` = aktif. */
  @Column({ type: 'timestamp with time zone', nullable: true })
  archivedAt: Date | null;
}
