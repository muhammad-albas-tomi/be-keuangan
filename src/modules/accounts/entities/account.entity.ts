import { UserOwnedEntity } from 'src/common/bases/user-owned.entity';
import { bigintTransformer } from 'src/common/transformers/bigint.transformer';
import { Check, Column, Entity, Index } from 'typeorm';
import { ACCOUNT_TYPES, AccountType } from '../enums/account-type.enum';
import { IAccount } from '../interfaces/account.interface';

/** Kunci ikon (§2.2); daftar ikon dikelola FE. Dipakai DTO dan CHECK DB. */
export const ACCOUNT_ICON_PATTERN = /^[a-z0-9-]{1,32}$/;
export const ACCOUNT_NAME_MAX_LENGTH = 50;

/**
 * Indeks unik ekspresi `("userId", lower("name"))`: nama akun unik per pengguna secara
 * case-insensitive, termasuk akun yang diarsip (A-2). Dibuat manual di migrasi CreateAccounts
 * (TypeORM tidak bisa men-generate indeks ekspresi, jadi `synchronize: false`).
 * Namanya dipakai memetakan 23505 ke 409 `accountNameTaken`.
 */
export const ACCOUNTS_USER_NAME_UNIQUE = 'UQ_accounts_userId_lower_name';

@Entity('accounts')
@Index(ACCOUNTS_USER_NAME_UNIQUE, { synchronize: false })
@Check(
  'CHK_accounts_type',
  `"type" IN (${ACCOUNT_TYPES.map((type) => `'${type}'`).join(', ')})`,
)
@Check('CHK_accounts_icon_pattern', `"icon" ~ '${ACCOUNT_ICON_PATTERN.source}'`)
@Check('CHK_accounts_opening_balance', `"openingBalance" >= 0`)
export class Account extends UserOwnedEntity implements IAccount {
  @Column({ type: 'varchar', length: ACCOUNT_NAME_MAX_LENGTH })
  name: string;

  @Column({ type: 'varchar', length: 16 })
  type: AccountType;

  @Column({ type: 'varchar', length: 32 })
  icon: string;

  /** Saldo awal dalam rupiah (D-13). */
  @Column({ type: 'bigint', transformer: bigintTransformer })
  openingBalance: number;

  /** `null` = aktif. Diisi lewat `PATCH { archived }` (F04-5 sebagian). */
  @Column({ type: 'timestamp with time zone', nullable: true })
  archivedAt: Date | null;
}
