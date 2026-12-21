import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  ACCOUNT_ICON_PATTERN,
  ACCOUNT_NAME_MAX_LENGTH,
} from '../entities/account.entity';
import { ACCOUNT_TYPES } from '../enums/account-type.enum';

/*
 * Aturan validasi field akun (§2.4), dipakai DTO create dan update.
 * BaseValidationPipe hanya mengirim constraint pertama yang gagal; urutan di `applyDecorators`
 * = urutan pemeriksaan, jadi `isNotEmpty` (kosong/null) didahulukan, lalu tipe, lalu batas.
 */

export const IsAccountName = (): PropertyDecorator =>
  applyDecorators(
    IsNotEmpty(),
    IsString(),
    MaxLength(ACCOUNT_NAME_MAX_LENGTH),
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim() : value,
    ),
  );

export const IsAccountType = (): PropertyDecorator =>
  applyDecorators(IsNotEmpty(), IsIn(ACCOUNT_TYPES));

export const IsAccountIcon = (): PropertyDecorator =>
  applyDecorators(
    IsNotEmpty(),
    IsString(),
    Matches(ACCOUNT_ICON_PATTERN, {
      message: 'icon harus 1–32 karakter huruf kecil, angka, atau tanda hubung',
    }),
  );

/** Rupiah bulat 0..MAX_SAFE_INTEGER (D-13); di atas itu presisi `number` hilang. */
export const IsOpeningBalance = (): PropertyDecorator =>
  applyDecorators(IsNotEmpty(), IsInt(), Min(0), Max(Number.MAX_SAFE_INTEGER));

/**
 * Field PATCH opsional: dilewati hanya bila tidak dikirim. Berbeda dengan `@IsOptional()`,
 * `null` tetap divalidasi (dan ditolak) agar tidak sampai ke kolom NOT NULL.
 */
export const IsOmittable = (): PropertyDecorator =>
  ValidateIf((_object: object, value: unknown) => value !== undefined);
