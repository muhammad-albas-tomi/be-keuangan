import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { ConflictException } from 'src/common/bases/exceptions/templates/conflict.exception';

/**
 * Kode error aturan berulang (kontrak S3 §3, §8). Error 400 dikumpulkan service lalu dilempar
 * sekaligus sebagai `validationError`; FE memetakan pesan dari `code`, bukan `detail`.
 */

/** Maks aturan per pengguna, aktif maupun dijeda (A-S3-5). */
export const MAX_RECURRING_RULES = 50;

export const startOnInPast = () =>
  new BaseExceptionResponse(
    'startOnInPast',
    'Tanggal mulai tidak boleh sebelum hari ini.',
    'startOn',
  );

/** Kombinasi `frequency` dan `dayOfWeek`/`dayOfMonth` salah; `attr` = field yang salah. */
export const scheduleFieldInvalid = (
  attr: 'dayOfWeek' | 'dayOfMonth',
  detail: string,
) => new BaseExceptionResponse('scheduleFieldInvalid', detail, attr);

export const categoryRequired = () =>
  new BaseExceptionResponse(
    'categoryRequired',
    'Pengeluaran berulang wajib punya kategori.',
    'categoryId',
  );

export const categoryNotAllowed = () =>
  new BaseExceptionResponse(
    'categoryNotAllowed',
    'Pemasukan berulang tidak memakai kategori.',
    'categoryId',
  );

export const accountNotFound = () =>
  new BaseExceptionResponse(
    'accountNotFound',
    'Akun tidak ditemukan.',
    'accountId',
  );

export const categoryNotFound = () =>
  new BaseExceptionResponse(
    'categoryNotFound',
    'Kategori tidak ditemukan.',
    'categoryId',
  );

export const recurringTypeImmutable = () =>
  new BaseExceptionResponse(
    'recurringTypeImmutable',
    'Jenis aturan tidak bisa diubah. Hapus lalu buat aturan baru.',
    'type',
  );

export const recurringLimitReached = () =>
  new ConflictException(
    `Aturan berulang sudah ${MAX_RECURRING_RULES}. Hapus satu aturan dulu.`,
    'recurring',
    'recurringLimitReached',
  );
