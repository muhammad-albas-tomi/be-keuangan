import { QueryFailedError } from 'typeorm';
import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { TransactionInputDto } from './dto/transaction-input.dto';
import {
  TRANSACTIONS_ACCOUNT_FK,
  TRANSACTIONS_CATEGORY_FK,
  TRANSACTIONS_TO_ACCOUNT_FK,
} from './entities/transaction.entity';
import { TransactionSource } from './enums/transaction-source.enum';
import { TransactionType } from './enums/transaction-type.enum';

/** Kode error per operasi sinkron (kontrak §3.7). */
export const SyncErrorCode = {
  ID_CONFLICT: 'idConflict',
  NOT_FOUND: 'notFound',
  ACCOUNT_NOT_FOUND: 'accountNotFound',
  CATEGORY_NOT_FOUND: 'categoryNotFound',
  CATEGORY_REQUIRED: 'categoryRequired',
  CATEGORY_NOT_ALLOWED: 'categoryNotAllowed',
  TRANSFER_INVALID: 'transferInvalid',
  ADJUSTMENT_INVALID: 'adjustmentInvalid',
  OCCURRED_ON_IN_FUTURE: 'occurredOnInFuture',
  SOURCE_NOT_ALLOWED: 'sourceNotAllowed',
  SOURCE_IMMUTABLE: 'sourceImmutable',
} as const;

/**
 * Asal tulisan. `sync` = operasi klien lewat `/sync/transactions`; `system` = kode server
 * (worker transaksi berulang, kontrak S3 §3.1). Tidak pernah dibaca dari payload operasi.
 */
export type WriteOrigin = 'sync' | 'system';

export const syncError = (code: string, detail: string, attr: string) =>
  new BaseExceptionResponse(code, detail, attr);

/**
 * Kombinasi tipe/sumber/kategori/akun tujuan (D-09, D-10, D-29). Mencerminkan CHECK di DB,
 * sehingga pelanggaran selalu menjadi `rejected` yang jelas dan tidak pernah 23514/500.
 */
export function validateShape(
  input: Pick<
    TransactionInputDto,
    'type' | 'source' | 'accountId' | 'toAccountId' | 'categoryId'
  >,
): BaseExceptionResponse[] {
  const { type, source, accountId, toAccountId, categoryId } = input;
  const errors: BaseExceptionResponse[] = [];

  // Transaksi berulang hanya pemasukan/pengeluaran (K-S3-4a); selebihnya sama dengan manual.
  if (
    source === TransactionSource.RECURRING &&
    type === TransactionType.TRANSFER
  ) {
    return [
      syncError(
        SyncErrorCode.TRANSFER_INVALID,
        'Transaksi berulang harus berupa pemasukan atau pengeluaran',
        'type',
      ),
    ];
  }

  if (source === TransactionSource.ADJUSTMENT) {
    if (type === TransactionType.TRANSFER) {
      errors.push(
        syncError(
          SyncErrorCode.ADJUSTMENT_INVALID,
          'Penyesuaian saldo harus berupa pemasukan atau pengeluaran',
          'type',
        ),
      );
    }
    if (categoryId !== null) {
      errors.push(
        syncError(
          SyncErrorCode.ADJUSTMENT_INVALID,
          'Penyesuaian saldo tidak memiliki kategori',
          'categoryId',
        ),
      );
    }
    if (toAccountId !== null) {
      errors.push(
        syncError(
          SyncErrorCode.ADJUSTMENT_INVALID,
          'Penyesuaian saldo tidak memiliki akun tujuan',
          'toAccountId',
        ),
      );
    }
    return errors;
  }

  if (type === TransactionType.TRANSFER) {
    if (toAccountId === null) {
      errors.push(
        syncError(
          SyncErrorCode.TRANSFER_INVALID,
          'Transfer wajib memiliki akun tujuan',
          'toAccountId',
        ),
      );
    } else if (toAccountId === accountId) {
      errors.push(
        syncError(
          SyncErrorCode.TRANSFER_INVALID,
          'Akun tujuan harus berbeda dari akun asal',
          'toAccountId',
        ),
      );
    }
    if (categoryId !== null) {
      errors.push(
        syncError(
          SyncErrorCode.CATEGORY_NOT_ALLOWED,
          'Transfer tidak memiliki kategori',
          'categoryId',
        ),
      );
    }
    return errors;
  }

  if (toAccountId !== null) {
    errors.push(
      syncError(
        SyncErrorCode.TRANSFER_INVALID,
        'Akun tujuan hanya untuk transfer',
        'toAccountId',
      ),
    );
  }
  if (type === TransactionType.EXPENSE && categoryId === null) {
    errors.push(
      syncError(
        SyncErrorCode.CATEGORY_REQUIRED,
        'Pengeluaran wajib memiliki kategori',
        'categoryId',
      ),
    );
  }
  if (type === TransactionType.INCOME && categoryId !== null) {
    errors.push(
      syncError(
        SyncErrorCode.CATEGORY_NOT_ALLOWED,
        'Pemasukan tidak memiliki kategori',
        'categoryId',
      ),
    );
  }
  return errors;
}

/**
 * Aturan `source` (kontrak S3 §4). Update (`current` = sumber baris server) wajib membawa sumber
 * yang sama → selain itu `sourceImmutable`. Create `recurring` hanya dari kode server
 * (`origin: 'system'`) → dari sinkron `sourceNotAllowed`. Hapus tidak memeriksa sumber.
 */
export function validateSource(
  source: TransactionSource,
  {
    origin,
    current,
  }: { origin: WriteOrigin; current: TransactionSource | null },
): BaseExceptionResponse[] {
  if (current !== null) {
    return source === current
      ? []
      : [
          syncError(
            SyncErrorCode.SOURCE_IMMUTABLE,
            'Sumber transaksi tidak bisa diubah',
            'source',
          ),
        ];
  }
  return source === TransactionSource.RECURRING && origin !== 'system'
    ? [
        syncError(
          SyncErrorCode.SOURCE_NOT_ALLOWED,
          'Transaksi berulang hanya dibuat oleh server',
          'source',
        ),
      ]
    : [];
}

/** `YYYY-MM-DD` + `days` hari (aritmetika kalender murni, tanpa zona waktu). */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days))
    .toISOString()
    .slice(0, 10);
}

/** `occurredOn` ≤ hari ini pengguna + 1 (toleransi jam perangkat, A-22). */
export function validateOccurredOn(
  occurredOn: string,
  today: string,
): BaseExceptionResponse[] {
  return occurredOn > addDays(today, 1)
    ? [
        syncError(
          SyncErrorCode.OCCURRED_ON_IN_FUTURE,
          'Tanggal transaksi tidak boleh lebih dari besok',
          'occurredOn',
        ),
      ]
    : [];
}

/** Hasil pemetaan galat tulis ke status operasi (balapan yang lolos dari pemeriksaan awal). */
export type WriteFailure =
  { kind: 'rejected'; error: BaseExceptionResponse } | { kind: 'unique' };

/**
 * 23503 pada FK akun/kategori (mis. akun dihapus di antara pemeriksaan dan tulis, B4) → `rejected`
 * per constraint; 23505 → `unique` (pemanggil membaca ulang baris). Selain itu `null` (teruskan).
 */
export function mapWriteFailure(thrown: unknown): WriteFailure | null {
  if (!(thrown instanceof QueryFailedError)) return null;
  const { code, constraint } = thrown as unknown as {
    code?: string;
    constraint?: string;
  };
  if (code === '23505') return { kind: 'unique' };
  if (code !== '23503') return null;

  switch (constraint) {
    case TRANSACTIONS_ACCOUNT_FK:
      return {
        kind: 'rejected',
        error: syncError(
          SyncErrorCode.ACCOUNT_NOT_FOUND,
          'Akun tidak ditemukan',
          'accountId',
        ),
      };
    case TRANSACTIONS_TO_ACCOUNT_FK:
      return {
        kind: 'rejected',
        error: syncError(
          SyncErrorCode.ACCOUNT_NOT_FOUND,
          'Akun tujuan tidak ditemukan',
          'toAccountId',
        ),
      };
    case TRANSACTIONS_CATEGORY_FK:
      return {
        kind: 'rejected',
        error: syncError(
          SyncErrorCode.CATEGORY_NOT_FOUND,
          'Kategori tidak ditemukan',
          'categoryId',
        ),
      };
    default:
      return null;
  }
}
