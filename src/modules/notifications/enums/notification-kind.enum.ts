/**
 * Jenis notifikasi terjadwal yang dicatat di `notification_log` (kontrak S4 §3, §9). Notifikasi
 * uji (`kind: 'test'` di muatan push, §2.1) tidak dicatat, jadi bukan anggota enum ini.
 */
export enum NotificationKind {
  LIMIT_80 = 'limit80',
  LIMIT_100 = 'limit100',
  DAILY_SUMMARY = 'dailySummary',
  BILL_REMINDER = 'billReminder',
}

export const NOTIFICATION_KINDS: readonly NotificationKind[] =
  Object.values(NotificationKind);
