/** Pengaturan notifikasi per pengguna (F10-3, kontrak S4 §2); kolom `users.notificationSettings`. */
export interface NotificationSettings {
  /** Peringatan saat pemakaian hari ini ≥ 80% batas. */
  limit80: boolean;
  /** Peringatan saat pemakaian hari ini > 100% batas. */
  limit100: boolean;
  /** Ringkasan malam. */
  dailySummary: boolean;
  /** Jam lokal ringkasan malam, bilangan bulat 0..23. */
  summaryHour: number;
  /** Pengingat tagihan tetap ≤ 2 hari. */
  billReminder: boolean;
}

/**
 * Default kontrak S4 §2. Urutan kunci sama dengan DEFAULT kolom di migrasi CreateSprint4, jadi
 * `JSON.stringify` menghasilkan literal kontrak §9 apa adanya.
 */
export const DEFAULT_NOTIFICATION_SETTINGS: Readonly<NotificationSettings> =
  Object.freeze({
    limit80: true,
    limit100: true,
    dailySummary: true,
    summaryHour: 20,
    billReminder: true,
  });
