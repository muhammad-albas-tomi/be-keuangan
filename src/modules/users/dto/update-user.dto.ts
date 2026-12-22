import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  IsUsername,
  USERNAME_PATTERN,
} from 'src/common/validators/username.validator';
import { IsTimeZone } from '../validators/is-time-zone.validator';

/**
 * Field boleh tidak dikirim, tetapi `null` tetap divalidasi (dan ditolak):
 * semua kolom profil NOT NULL. `@IsOptional()` akan meloloskan `null`.
 */
const isProvided = (_object: object, value: unknown): boolean =>
  value !== undefined;

/**
 * Body `PATCH /me` (kontrak §2.3 #6, §2.4). Hanya field ini yang bisa diubah;
 * `email`, `id`, `passwordHash`, dst. ditolak 400 `whitelistValidation` oleh `BaseValidationPipe`.
 * Dekorator dievaluasi dari yang terdekat ke properti: cek tipe diletakkan paling bawah
 * agar kode error pertama untuk tipe yang salah adalah `isString` / `isInt`.
 */
export class UpdateUserDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 100, example: 'Budi' })
  @ValidateIf(isProvided)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @MinLength(1)
  @MaxLength(100)
  @IsString()
  name?: string;

  @ApiPropertyOptional({
    pattern: USERNAME_PATTERN.source,
    example: 'budi_santoso',
    description:
      'Di-trim dan di-lowercase sebelum divalidasi. Username sendiri → 200 tanpa perubahan.',
  })
  @ValidateIf(isProvided)
  @IsUsername()
  username?: string;

  @ApiPropertyOptional({
    example: 'Asia/Jakarta',
    description:
      'Zona IANA. Berlaku mulai besok (D-06): disimpan sebagai `pendingTimezone`; zona efektif menghapus pending.',
  })
  @ValidateIf(isProvided)
  @IsTimeZone()
  timezone?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 31, example: 1 })
  @ValidateIf(isProvided)
  @Min(1)
  @Max(31)
  @IsInt()
  periodStartDay?: number;
}
