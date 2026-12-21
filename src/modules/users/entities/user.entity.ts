import { Exclude } from 'class-transformer';
import { BaseEntity } from 'src/common/bases/base.entity';
import { USERNAME_PATTERN } from 'src/common/validators/username.validator';
import { Check, Column, Entity, Unique } from 'typeorm';

/** Nama constraint unik; dipakai untuk memetakan 23505 ke `emailTaken` / `usernameTaken`. */
export const USERS_EMAIL_UNIQUE = 'UQ_users_email';
export const USERS_USERNAME_UNIQUE = 'UQ_users_username';

@Entity('users')
@Unique(USERS_EMAIL_UNIQUE, ['email'])
@Unique(USERS_USERNAME_UNIQUE, ['username'])
@Check('CHK_users_email_lowercase', `"email" = lower("email")`)
@Check(
  'CHK_users_username_pattern',
  `"username" ~ '${USERNAME_PATTERN.source}'`,
)
@Check('CHK_users_period_start_day', `"periodStartDay" BETWEEN 1 AND 31`)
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
}
