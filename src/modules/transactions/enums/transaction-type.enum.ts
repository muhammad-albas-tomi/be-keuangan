/** Jenis transaksi (D-09). Penyesuaian saldo = income/expense dengan `source = 'adjustment'` (D-10). */
export enum TransactionType {
  EXPENSE = 'expense',
  INCOME = 'income',
  TRANSFER = 'transfer',
}

export const TRANSACTION_TYPES: readonly TransactionType[] =
  Object.values(TransactionType);
