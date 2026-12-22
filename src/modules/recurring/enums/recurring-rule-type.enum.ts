/** Jenis aturan berulang: pengeluaran atau pemasukan; transfer tidak didukung (K-S3-4a). Nilai = `TransactionType`. */
export enum RecurringRuleType {
  EXPENSE = 'expense',
  INCOME = 'income',
}

export const RECURRING_RULE_TYPES: readonly RecurringRuleType[] =
  Object.values(RecurringRuleType);
