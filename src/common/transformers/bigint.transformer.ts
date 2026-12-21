import { ValueTransformer } from 'typeorm';

/**
 * Kolom nominal rupiah bertipe Postgres `bigint` (D-13). Driver `pg` mengembalikan `bigint`
 * sebagai string; transformer ini mengubahnya ke `number` dan menolak nilai di luar
 * `Number.isSafeInteger` agar rupiah tidak pernah kehilangan presisi diam-diam.
 *
 * `null`/`undefined` diteruskan apa adanya (kolom nullable dan operator `IsNull()`).
 */
export const bigintTransformer: ValueTransformer = {
  to(value: number | null | undefined): string | null | undefined {
    if (value === null || value === undefined) return value;
    return toSafeInteger(value, 'to').toString();
  },
  from(value: string | number | null): number | null {
    if (value === null) return null;
    return toSafeInteger(Number(value), 'from', value);
  },
};

function toSafeInteger(
  value: number,
  direction: 'to' | 'from',
  raw: unknown = value,
): number {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(
      `bigintTransformer.${direction}: ${String(raw)} bukan safe integer`,
    );
  }
  return value;
}
