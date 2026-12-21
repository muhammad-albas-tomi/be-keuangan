/** Asal transaksi. `recurring` ditambahkan Sprint 3 (F08), bersama perubahan CHECK `CHK_transactions_source`. */
export enum TransactionSource {
  MANUAL = 'manual',
  ADJUSTMENT = 'adjustment',
}

export const TRANSACTION_SOURCES: readonly TransactionSource[] =
  Object.values(TransactionSource);
