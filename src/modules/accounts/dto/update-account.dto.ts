import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import {
  ACCOUNT_ICON_PATTERN,
  ACCOUNT_NAME_MAX_LENGTH,
} from '../entities/account.entity';
import { AccountType } from '../enums/account-type.enum';
import {
  IsAccountIcon,
  IsAccountName,
  IsAccountType,
  IsOmittable,
  IsOpeningBalance,
} from './account-field.decorators';

/**
 * Body `PATCH /accounts/:id` (§2.3 #10). Semua field opsional, tetapi `null` ditolak.
 * Tidak memakai `PartialType` karena `@IsOptional()` bawaannya meloloskan `null`.
 */
export class UpdateAccountDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: ACCOUNT_NAME_MAX_LENGTH })
  @IsOmittable()
  @IsAccountName()
  name?: string;

  @ApiPropertyOptional({ enum: AccountType })
  @IsOmittable()
  @IsAccountType()
  type?: AccountType;

  @ApiPropertyOptional({ pattern: ACCOUNT_ICON_PATTERN.source })
  @IsOmittable()
  @IsAccountIcon()
  icon?: string;

  /** Boleh diubah di S1 (A-5); S2 memutuskan penguncian setelah ada transaksi. */
  @ApiPropertyOptional({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
  @IsOmittable()
  @IsOpeningBalance()
  openingBalance?: number;

  /** `true` → `archivedAt = now()` (waktu arsip pertama dipertahankan); `false` → `null`. Idempoten. */
  @ApiPropertyOptional()
  @IsOmittable()
  @IsBoolean()
  archived?: boolean;
}
