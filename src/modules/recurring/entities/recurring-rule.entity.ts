import { UserOwnedEntity } from 'src/common/bases/user-owned.entity';
import { bigintTransformer } from 'src/common/transformers/bigint.transformer';
import { Account } from 'src/modules/accounts/entities/account.entity';
import { Categories } from 'src/modules/categories/entities/categories.entity';
import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import {
  RECURRING_FREQUENCIES,
  RecurringFrequency,
} from '../enums/recurring-frequency.enum';
import {
  RECURRING_RULE_TYPES,
  RecurringRuleType,
} from '../enums/recurring-rule-type.enum';

export const RECURRING_RULE_NAME_MAX_LENGTH = 50;
export const RECURRING_RULE_NOTE_MAX_LENGTH = 200;
export const RECURRING_RULE_LAST_ERROR_MAX_LENGTH = 64;

/** Nama FK eksplisit supaya service bisa memetakan 23503 per constraint (mis. 409 `accountHasRecurringRules`). */
export const RECURRING_RULES_ACCOUNT_FK = 'FK_recurring_rules_accountId';
export const RECURRING_RULES_CATEGORY_FK = 'FK_recurring_rules_categoryId';

/**
 * Indeks parsial `("nextRunOn") WHERE "pausedAt" IS NULL` untuk pencarian worker. Dibuat manual
 * di migrasi CreateSprint3 (pola S2: indeks parsial tidak di-generate, `synchronize: false`).
 */
export const RECURRING_RULES_DUE_INDEX = 'IDX_recurring_rules_nextRunOn_active';

const sqlList = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * Aturan transaksi berulang (F08, kontrak S3 §3, §6). FK ke `accounts`/`categories` sengaja
 * `NO ACTION` (pola D-30): akun/kategori yang dirujuk aturan tidak bisa dihapus, sedangkan
 * `DELETE FROM users` tetap meng-cascade semuanya. Aturan dihapus permanen (`DELETE`), bukan
 * soft delete; transaksi yang sudah dibuat worker tidak merujuk aturan.
 */
@Entity('recurring_rules')
@Index(RECURRING_RULES_DUE_INDEX, { synchronize: false })
@Index('IDX_recurring_rules_accountId', ['accountId'])
@Check(
  'CHK_recurring_rules_type',
  `"type" IN (${sqlList(RECURRING_RULE_TYPES)})`,
)
@Check(
  'CHK_recurring_rules_frequency',
  `"frequency" IN (${sqlList(RECURRING_FREQUENCIES)})`,
)
@Check('CHK_recurring_rules_amount', `"amount" >= 1`)
@Check(
  'CHK_recurring_rules_day_of_week',
  `"dayOfWeek" IS NULL OR "dayOfWeek" BETWEEN 1 AND 7`,
)
@Check(
  'CHK_recurring_rules_day_of_month',
  `"dayOfMonth" IS NULL OR "dayOfMonth" BETWEEN 1 AND 31`,
)
// weekly ⇔ dayOfWeek terisi, monthly ⇔ dayOfMonth terisi (daily ⇒ keduanya null).
@Check(
  'CHK_recurring_rules_schedule',
  `("frequency" = 'weekly') = ("dayOfWeek" IS NOT NULL) AND ("frequency" = 'monthly') = ("dayOfMonth" IS NOT NULL)`,
)
// expense ⇒ kategori wajib, income ⇒ tanpa kategori (D-29).
@Check(
  'CHK_recurring_rules_category',
  `("type" = 'expense') = ("categoryId" IS NOT NULL)`,
)
export class RecurringRule extends UserOwnedEntity {
  @Column({ type: 'varchar', length: RECURRING_RULE_NAME_MAX_LENGTH })
  name: string;

  @Column({ type: 'varchar', length: 7 })
  type: RecurringRuleType;

  @Column('uuid')
  accountId: string;

  @ManyToOne(() => Account, { onDelete: 'NO ACTION', nullable: false })
  @JoinColumn({
    name: 'accountId',
    foreignKeyConstraintName: RECURRING_RULES_ACCOUNT_FK,
  })
  account?: Account;

  @Column({ type: 'uuid', nullable: true })
  categoryId: string | null;

  @ManyToOne(() => Categories, { onDelete: 'NO ACTION', nullable: true })
  @JoinColumn({
    name: 'categoryId',
    foreignKeyConstraintName: RECURRING_RULES_CATEGORY_FK,
  })
  category?: Categories | null;

  /** Rupiah bigint (D-13), ≥ 1. */
  @Column({ type: 'bigint', transformer: bigintTransformer })
  amount: number;

  @Column({
    type: 'varchar',
    length: RECURRING_RULE_NOTE_MAX_LENGTH,
    nullable: true,
  })
  note: string | null;

  @Column({ type: 'varchar', length: 7 })
  frequency: RecurringFrequency;

  /** weekly: 1 = Senin … 7 = Minggu (ISO). */
  @Column({ type: 'smallint', nullable: true })
  dayOfWeek: number | null;

  /** monthly: 1..31; bulan lebih pendek jatuh pada hari terakhir (F08-5). */
  @Column({ type: 'smallint', nullable: true })
  dayOfMonth: number | null;

  /** Tanggal lokal `YYYY-MM-DD` mulai berlaku. */
  @Column({ type: 'date' })
  startOn: string;

  /** Jatuh tempo berikutnya; `null` saat dijeda. */
  @Column({ type: 'date', nullable: true })
  nextRunOn: string | null;

  /** Jatuh tempo terakhir yang diproses worker. */
  @Column({ type: 'date', nullable: true })
  lastRunOn: string | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  pausedAt: Date | null;

  /** Kode error occurrence terakhir yang ditolak writer; `null` bila tidak ada. */
  @Column({
    type: 'varchar',
    length: RECURRING_RULE_LAST_ERROR_MAX_LENGTH,
    nullable: true,
  })
  lastError: string | null;
}
