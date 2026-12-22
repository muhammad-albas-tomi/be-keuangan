import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { SyncStatus } from 'src/modules/sync/entities/sync-receipt.entity';
import { Transaction } from '../entities/transaction.entity';
import { TransactionInputDto } from '../dto/transaction-input.dto';
import { WriteOrigin } from '../transaction-rules';

/** Operasi sinkron kontrak §3.2: `baseVersion: null` = create; `deleted: true` = hapus (baseVersion diabaikan). */
export type SyncOperation =
  | {
      clientId: string;
      id: string;
      baseVersion: number | null;
      data: TransactionInputDto;
    }
  | { clientId: string; id: string; baseVersion: number | null; deleted: true };

/** Status yang dihasilkan writer. `duplicate` milik lapisan receipt (S2-BE-5). */
export type TransactionWriteStatus = Exclude<SyncStatus, 'duplicate'>;

export interface TransactionWriteResult {
  status: TransactionWriteStatus;
  /** Baris server terkini (termasuk tombstone); `null` bila tidak ada baris milik pengguna ini. */
  transaction: Transaction | null;
  /** Hanya untuk `rejected`. */
  errors: BaseExceptionResponse[] | null;
}

/**
 * Opsi `TransactionWriter.apply` khusus kode server; sinkron tidak pernah meneruskannya, sehingga
 * klien tidak bisa mengaktifkannya lewat payload. Default `origin: 'sync'`.
 */
export interface TransactionWriteOptions {
  origin?: WriteOrigin;
}

/**
 * Hasil jalur internal: sama dengan `TransactionWriteResult`, ditambah `duplicate` untuk create
 * `origin: 'system'` yang `id` + `clientId`-nya sudah ada milik pengguna ini (proses ulang
 * kemunculan berulang yang sama, kontrak S3 §3.1), termasuk bila baris itu sudah dihapus.
 */
export interface SystemWriteResult extends Omit<
  TransactionWriteResult,
  'status'
> {
  status: SyncStatus;
}
