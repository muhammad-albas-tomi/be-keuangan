/** Token DI daftar `SchedulerStep` berurutan yang dijalankan tiap tick (diisi `JobsModule`). */
export const SCHEDULER_STEPS = Symbol('SCHEDULER_STEPS');

/** Kunci advisory sesi `pg_try_advisory_lock(hashtextextended(key, 0))`: satu pelari antar-instance. */
export const SCHEDULER_LOCK_KEY = 'batas-harian:scheduler';

/** Tick tiap 5 menit, UTC (K-S3-1a). */
export const SCHEDULER_TICK_CRON = '*/5 * * * *';

/** Kunci advisory pembersihan harian; terpisah dari tick sehingga keduanya tidak saling menunggu. */
export const CLEANUP_LOCK_KEY = 'batas-harian:cleanup';

/** Pembersihan harian pukul 03:00 UTC (kontrak S3 §7). */
export const CLEANUP_CRON = '0 3 * * *';

/** `sync_receipts` dengan `createdAt` lebih tua dari ini dihapus (NFR, kontrak S3 §7). */
export const SYNC_RECEIPT_RETENTION_DAYS = 90;

/** `refresh_tokens` dengan `expiresAt` lebih tua dari ini dihapus (kontrak S3 §7). */
export const REFRESH_TOKEN_RETENTION_DAYS = 7;

/** Baris per `DELETE` pembersihan; tiap batch commit sendiri agar tidak mengunci tabel lama. */
export const CLEANUP_BATCH_SIZE = 1000;
