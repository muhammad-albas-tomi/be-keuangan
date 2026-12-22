/** Frekuensi aturan berulang (F08-1, kontrak S3 §3). */
export enum RecurringFrequency {
  DAILY = 'daily',
  WEEKLY = 'weekly',
  MONTHLY = 'monthly',
}

export const RECURRING_FREQUENCIES: readonly RecurringFrequency[] =
  Object.values(RecurringFrequency);
