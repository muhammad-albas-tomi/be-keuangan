import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsString, Matches, ValidationOptions } from 'class-validator';

/** Pola username (D-25). Dipakai juga oleh CHECK `users.username` di DB. */
export const USERNAME_PATTERN = /^[a-z0-9_.]{3,30}$/;

/** Bentuk kanonik username: trim + lowercase. Dipakai saat simpan dan saat login. */
export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Menormalkan (`normalizeUsername`) lalu memvalidasi username sesuai §2.4.
 * Kode error: `isString` untuk non-string, `matches` untuk pola/panjang yang salah.
 */
export function IsUsername(
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? normalizeUsername(value) : value,
    ),
    IsString(validationOptions),
    Matches(USERNAME_PATTERN, {
      message:
        'username harus 3–30 karakter huruf kecil, angka, garis bawah, atau titik',
      ...validationOptions,
    }),
  );
}
