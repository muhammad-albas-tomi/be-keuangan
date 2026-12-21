import { ApiProperty } from '@nestjs/swagger';
import {
  ACCOUNT_ICON_PATTERN,
  ACCOUNT_NAME_MAX_LENGTH,
} from '../entities/account.entity';
import { AccountType } from '../enums/account-type.enum';
import {
  IsAccountIcon,
  IsAccountName,
  IsAccountType,
  IsOpeningBalance,
} from './account-field.decorators';

/** Body `POST /accounts` (§2.3 #9). Properti lain (mis. `userId`, `archivedAt`) → 400 `whitelistValidation`. */
export class CreateAccountDto {
  @ApiProperty({
    description: 'Nama akun, di-trim; unik per pengguna (case-insensitive)',
    minLength: 1,
    maxLength: ACCOUNT_NAME_MAX_LENGTH,
    example: 'Dompet',
  })
  @IsAccountName()
  name: string;

  @ApiProperty({ enum: AccountType, example: AccountType.CASH })
  @IsAccountType()
  type: AccountType;

  @ApiProperty({
    description: 'Kunci ikon; daftar dikelola FE',
    pattern: ACCOUNT_ICON_PATTERN.source,
    example: 'wallet',
  })
  @IsAccountIcon()
  icon: string;

  @ApiProperty({
    description: 'Saldo awal (rupiah bulat)',
    minimum: 0,
    maximum: Number.MAX_SAFE_INTEGER,
    example: 150000,
  })
  @IsOpeningBalance()
  openingBalance: number;
}
