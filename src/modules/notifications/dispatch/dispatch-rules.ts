/*
 * Aturan waktu dan ambang notifikasi terjadwal (kontrak S4 §3), fungsi murni. Jam = jam dinding
 * lokal 0..23 pada `now`, jadi jendela yang melewati tengah malam otomatis terpotong di 23:59
 * (jam 00 hari baru < `summaryHour`).
 */

/** Ringkasan malam dikirim dalam jendela ini sejak `summaryHour:00` (A-S4-3). */
export const SUMMARY_WINDOW_HOURS = 3;
/** Pengingat tagihan: 08:00 sampai sebelum 12:00 lokal. */
export const BILL_REMINDER_FROM_HOUR = 8;
export const BILL_REMINDER_UNTIL_HOUR = 12;
/** Transaksi (termasuk yang terhapus) dengan `updatedAt` dalam jendela ini memicu cek 80%/100%. */
export const LIMIT_TRIGGER_WINDOW_MS = 10 * 60_000;

export interface LimitState {
  /** `limit > 0` dan `5·s ≥ 4·limit`. */
  near: boolean;
  /** `s > limit`, atau `limit = 0` dan `s > 0` (sama dengan `s > limit` untuk s ≥ 0). */
  over: boolean;
}

/** Ambang 80%/100% atas pemakaian hari ini `spent` dan batas `limit` (integer rupiah ≥ 0). */
export function limitState(spent: number, limit: number): LimitState {
  return {
    // BigInt: `5·s` bisa melewati `Number.MAX_SAFE_INTEGER`, seperti status di engine.
    near: limit > 0 && 5n * BigInt(spent) >= 4n * BigInt(limit),
    over: spent > limit,
  };
}

export function inSummaryWindow(hour: number, summaryHour: number): boolean {
  return hour >= summaryHour && hour < summaryHour + SUMMARY_WINDOW_HOURS;
}

export function inBillReminderWindow(hour: number): boolean {
  return hour >= BILL_REMINDER_FROM_HOUR && hour < BILL_REMINDER_UNTIL_HOUR;
}
