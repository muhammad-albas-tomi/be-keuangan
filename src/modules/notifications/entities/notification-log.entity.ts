import { UserOwnedEntity } from 'src/common/bases/user-owned.entity';
import { Check, Column, Entity, Index } from 'typeorm';
import {
  NOTIFICATION_KINDS,
  NotificationKind,
} from '../enums/notification-kind.enum';

export const NOTIFICATION_REF_KEY_MAX_LENGTH = 100;

/**
 * Dedupe pengiriman (kontrak S4 §3): baris diklaim SEBELUM dikirim (at-most-once, K-S4-8), target
 * `ON CONFLICT ("userId", "kind", "refKey") DO NOTHING`.
 */
export const NOTIFICATION_LOG_USER_KIND_REF_UNIQUE =
  'UQ_notification_log_userId_kind_refKey';

const sqlList = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * Log notifikasi terjadwal (F10-2, kontrak S4 §3, §9). `refKey` = tanggal lokal `YYYY-MM-DD`
 * (limit80/limit100/dailySummary) atau `ruleId:dueOn` (billReminder). Indeks `sentOn` untuk
 * pembersihan harian (> 60 hari, A-S4-6); dihapus permanen, bukan soft delete.
 */
@Entity('notification_log')
@Index(NOTIFICATION_LOG_USER_KIND_REF_UNIQUE, ['userId', 'kind', 'refKey'], {
  unique: true,
})
@Index('IDX_notification_log_sentOn', ['sentOn'])
@Check(
  'CHK_notification_log_kind',
  `"kind" IN (${sqlList(NOTIFICATION_KINDS)})`,
)
export class NotificationLog extends UserOwnedEntity {
  @Column({ type: 'varchar', length: 16 })
  kind: NotificationKind;

  @Column({ type: 'varchar', length: NOTIFICATION_REF_KEY_MAX_LENGTH })
  refKey: string;

  /** Tanggal lokal pengguna `YYYY-MM-DD` saat diklaim/dikirim. */
  @Column({ type: 'date' })
  sentOn: string;
}
