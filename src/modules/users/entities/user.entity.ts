import { Exclude } from 'class-transformer';
import { BaseEntity } from 'src/common/bases/base.entity';
import { USERNAME_PATTERN } from 'src/common/validators/username.validator';
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  type NotificationSettings,
} from 'src/modules/notifications/interfaces/notification-settings.interface';
import { Check, Column, Entity, Unique } from 'typeorm';

/** Nama constraint unik; dipakai untuk memetakan 23505 ke `emailTaken` / `usernameTaken`. */
export const USERS_EMAIL_UNIQUE = 'UQ_users_email';
export const USERS_USERNAME_UNIQUE = 'UQ_users_username';

/**
 * Teks `jsonb` kanonik Postgres untuk objek datar (kunci urut panjang lalu byte, `": "`, `", "`),
 * sama dengan `column_default` yang dibaca TypeORM. Tanpa ini `pnpm mg` selalu menghasilkan
 * `ALTER ... SET DEFAULT` palsu untuk `notificationSettings`.
 */
const pgJsonbText = (value: Readonly<NotificationSettings>) =>
  `{${Object.entries(value as Record<string, boolean | number>)
    .sort(([a], [b]) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => `"${key}": ${item}`)
    .join(', ')}}`;

@Entity('users')
@Unique(USERS_EMAIL_UNIQUE, ['email'])
@Unique(USERS_USERNAME_UNIQUE, ['username'])
@Check('CHK_users_email_lowercase', `"email" = lower("email")`)
@Check(
  'CHK_users_username_pattern',
  `"username" ~ '${USERNAME_PATTERN.source}'`,
)
@Check('CHK_users_period_start_day', `"periodStartDay" BETWEEN 1 AND 31`)
// Zona waktu tertunda (D-06, kontrak S3 §5): keduanya null atau keduanya terisi.
@Check(
  'CHK_users_pending_timezone',
  `("pendingTimezone" IS NULL) = ("pendingTimezoneEffectiveOn" IS NULL)`,
)
export class User extends BaseEntity {
  /** Disimpan lowercase (CHECK), sehingga unik secara case-insensitive. */
  @Column({ type: 'varchar', length: 254 })
  email: string;

  /** Disimpan lowercase dan wajib cocok `USERNAME_PATTERN` (CHECK), sehingga unik case-insensitive (D-25). */
  @Column({ type: 'varchar', length: 30 })
  username: string;

  @Exclude()
  @Column({ type: 'varchar', length: 255 })
  passwordHash: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  /** Zona waktu IANA (D-06). */
  @Column({ type: 'varchar', length: 64, default: 'Asia/Jakarta' })
  timezone: string;

  /** Tanggal mulai periode anggaran 1..31 (D-06). */
  @Column({ type: 'smallint', default: 1 })
  periodStartDay: number;

  /** Zona waktu IANA baru yang menunggu diterapkan worker (D-06: berlaku mulai besok). */
  @Column({ type: 'varchar', length: 64, nullable: true })
  pendingTimezone: string | null;

  /** Tanggal lokal `YYYY-MM-DD` mulai berlakunya `pendingTimezone` (besok menurut zona saat diminta). */
  @Column({ type: 'date', nullable: true })
  pendingTimezoneEffectiveOn: string | null;

  /**
   * Pengaturan notifikasi (F10-3, kontrak S4 §2). Default DB = `DEFAULT_NOTIFICATION_SETTINGS`;
   * bentuk tidak di-CHECK di DB, divalidasi aplikasi saat `PUT /me/notification-settings`.
   */
  @Column({
    type: 'jsonb',
    default: () => `'${pgJsonbText(DEFAULT_NOTIFICATION_SETTINGS)}'`,
  })
  notificationSettings: NotificationSettings;

  /**
   * Tanggal lokal `YYYY-MM-DD` saat `income` pertama kali terisi (K-S4-6, kontrak S4 §7); sekali
   * terisi tidak berubah. Batas bawah semua pembaca/pembuat snapshot; `null` = belum dilacak.
   */
  @Column({ type: 'date', nullable: true })
  trackingStartOn: string | null;
}
