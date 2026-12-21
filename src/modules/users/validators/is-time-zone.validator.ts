import { ValidateBy, ValidationOptions } from 'class-validator';

/** Kode error validasi (kontrak §2.1/§2.4). */
export const IS_TIME_ZONE = 'isTimeZone';

/** Offset tetap (`+07:00`) diterima `Intl`, tetapi bukan nama zona IANA (D-06). */
const UTC_OFFSET_PATTERN = /^[+-]/;

/**
 * `true` bila `value` adalah nama zona waktu IANA yang dikenal `Intl`
 * (`new Intl.DateTimeFormat('en', { timeZone })` tidak melempar), sama dengan
 * konversi tanggal lokal di engine. Offset tetap seperti `+07:00` ditolak.
 */
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || UTC_OFFSET_PATTERN.test(value)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Validasi zona waktu IANA (§2.4). Kode error: `isTimeZone`, juga untuk non-string. */
export function IsTimeZone(
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return ValidateBy(
    {
      name: IS_TIME_ZONE,
      validator: {
        validate: (value: unknown) => isTimeZone(value),
        defaultMessage: () =>
          '$property harus nama zona waktu IANA yang valid, mis. Asia/Jakarta',
      },
    },
    validationOptions,
  );
}
