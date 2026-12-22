import { UserOwnedEntity } from 'src/common/bases/user-owned.entity';
import { bigintTransformer } from 'src/common/transformers/bigint.transformer';
import { Check, Column, Entity, Index } from 'typeorm';
import {
  DAILY_LIMIT_STATUSES,
  DailyLimitStatus,
} from '../enums/daily-limit-status.enum';

/** Satu snapshot per pengguna per tanggal lokal; target `ON CONFLICT ("userId", "date") DO NOTHING` (K-S3-2a). */
export const DAILY_SNAPSHOTS_USER_DATE_UNIQUE =
  'UQ_daily_snapshots_userId_date';

/**
 * Snapshot batas harian (F07-3, F07-5, kontrak S3 §6). Ditulis worker sekali per tanggal lokal
 * pengguna dan tidak pernah ditulis ulang (K-S3-2a). Id uuid + unik `(userId, date)` alih-alih PK
 * gabungan PRD §10 (A-S3-6, aturan baku `UserOwnedEntity`). Nominal bisa negatif (mis. `carryOver`
 * saat belanja melebihi batas), jadi tanpa CHECK tanda.
 */
@Entity('daily_snapshots')
@Index(DAILY_SNAPSHOTS_USER_DATE_UNIQUE, ['userId', 'date'], { unique: true })
@Check(
  'CHK_daily_snapshots_status',
  `"status" IN (${DAILY_LIMIT_STATUSES.map((status) => `'${status}'`).join(', ')})`,
)
export class DailySnapshot extends UserOwnedEntity {
  /** Tanggal lokal pengguna `YYYY-MM-DD`. */
  @Column({ type: 'date' })
  date: string;

  /** N pada `date`, inklusif. */
  @Column({ type: 'smallint' })
  daysLeft: number;

  /** Jumlah hari periode. */
  @Column({ type: 'smallint' })
  totalDays: number;

  /** F saat snapshot dibuat. */
  @Column({ type: 'bigint', transformer: bigintTransformer })
  flexibleFund: number;

  /** U_prev: belanja fleksibel periode sebelum `date`. */
  @Column({ type: 'bigint', transformer: bigintTransformer })
  spentBeforeToday: number;

  /** s: belanja fleksibel pada `date`. */
  @Column({ type: 'bigint', transformer: bigintTransformer })
  spent: number;

  /** B_h (D-01). */
  @Column({ type: 'bigint', transformer: bigintTransformer })
  plannedLimit: number;

  /** B_h − s (D-05); boleh negatif. */
  @Column({ type: 'bigint', transformer: bigintTransformer })
  carryOver: number;

  /** floor(F / totalDays) (D-05). */
  @Column({ type: 'bigint', transformer: bigintTransformer })
  initialPlan: number;

  @Column({ type: 'varchar', length: 6 })
  status: DailyLimitStatus;
}
