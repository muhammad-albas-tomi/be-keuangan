import { NotificationKind } from '../enums/notification-kind.enum';

/** Muatan notifikasi server → service worker (kontrak S4 §2.1), dikirim sebagai JSON. */
export interface PushPayload {
  kind: `${NotificationKind}` | 'test';
  title: string;
  body: string;
  /** Path di aplikasi yang dibuka saat diketuk, selalu diawali `/`, mis. `/`. */
  url: string;
  /** Satu notifikasi per tag (menggantikan yang lama), mis. `limit-2026-12-22`. */
  tag: string;
}

/** Hasil `PushService.send` per pengguna (`TestNotificationDto`, kontrak S4 §2). */
export interface PushSendResult {
  /** Diterima layanan push (2xx). */
  sent: number;
  /** Layanan push membalas 404/410: langganan dihapus. */
  removed: number;
  /** Gagal lain (status lain, jaringan, timeout); tidak diulang. */
  failed: number;
}
