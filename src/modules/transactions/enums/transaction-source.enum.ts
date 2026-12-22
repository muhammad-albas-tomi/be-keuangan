/**
 * Asal transaksi. `recurring` (Sprint 3, F08) hanya ditulis worker transaksi berulang; sinkron
 * menolak create dengan sumber itu dan update yang mengganti sumber (kontrak S3 §4).
 */
export enum TransactionSource {
  MANUAL = 'manual',
  ADJUSTMENT = 'adjustment',
  RECURRING = 'recurring',
}

export const TRANSACTION_SOURCES: readonly TransactionSource[] =
  Object.values(TransactionSource);
