/** Warna status batas harian (D-02); nilainya sama dengan `Status` engine. */
export enum DailyLimitStatus {
  GREEN = 'green',
  YELLOW = 'yellow',
  RED = 'red',
}

export const DAILY_LIMIT_STATUSES: readonly DailyLimitStatus[] =
  Object.values(DailyLimitStatus);
