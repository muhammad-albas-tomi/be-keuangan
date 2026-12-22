import { UserOwnedEntity } from 'src/common/bases/user-owned.entity';
import { bigintTransformer } from 'src/common/transformers/bigint.transformer';
import { Check, Column, Entity, Index } from 'typeorm';
import {
  ADVICE_FEEDBACKS,
  AdviceFeedback,
} from '../enums/advice-feedback.enum';
import {
  ADVICE_RULE_CODES,
  AdviceRuleCode,
} from '../enums/advice-rule-code.enum';

export const ADVICE_MESSAGE_MAX_LENGTH = 300;

/**
 * Satu saran per aturan per pengguna per tanggal lokal; target
 * `ON CONFLICT ("userId", "ruleCode", "shownOn") DO NOTHING` evaluasi worker (kontrak S4 §4.1).
 */
export const ADVICE_LOG_USER_RULE_DAY_UNIQUE =
  'UQ_advice_log_userId_ruleCode_shownOn';

const sqlList = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * Log saran (F09, kontrak S4 §4, §9): saran yang ditampilkan beserta umpan baliknya. Sumber
 * batas 2 saran/hari dan jeda 3 hari per aturan. Dihapus permanen oleh pembersihan harian
 * (`shownOn` > 180 hari, A-S4-6), bukan soft delete.
 */
@Entity('advice_log')
@Index(ADVICE_LOG_USER_RULE_DAY_UNIQUE, ['userId', 'ruleCode', 'shownOn'], {
  unique: true,
})
@Index('IDX_advice_log_userId_shownOn', ['userId', 'shownOn'])
@Check(
  'CHK_advice_log_rule_code',
  `"ruleCode" IN (${sqlList(ADVICE_RULE_CODES)})`,
)
@Check(
  'CHK_advice_log_feedback',
  `"feedback" IS NULL OR "feedback" IN (${sqlList(ADVICE_FEEDBACKS)})`,
)
@Check('CHK_advice_log_amount', `"amount" IS NULL OR "amount" >= 0`)
export class AdviceLog extends UserOwnedEntity {
  @Column({ type: 'varchar', length: 3 })
  ruleCode: AdviceRuleCode;

  /** Pesan Bahasa Indonesia berisi angka rupiah konkret (F09-2). */
  @Column({ type: 'varchar', length: ADVICE_MESSAGE_MAX_LENGTH })
  message: string;

  /** Angka rupiah utama pada pesan (D-13), ≥ 0; `null` bila tidak ada. */
  @Column({ type: 'bigint', nullable: true, transformer: bigintTransformer })
  amount: number | null;

  /** Tanggal lokal pengguna `YYYY-MM-DD` saran ditampilkan. */
  @Column({ type: 'date' })
  shownOn: string;

  @Column({ type: 'varchar', length: 12, nullable: true })
  feedback: AdviceFeedback | null;

  /** Waktu umpan balik terakhir; ditimpa saat umpan balik diubah. */
  @Column({ type: 'timestamp with time zone', nullable: true })
  feedbackAt: Date | null;
}
