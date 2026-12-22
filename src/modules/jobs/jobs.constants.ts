/** Token DI daftar `SchedulerStep` berurutan yang dijalankan tiap tick (diisi `JobsModule`). */
export const SCHEDULER_STEPS = Symbol('SCHEDULER_STEPS');

/** Kunci advisory sesi `pg_try_advisory_lock(hashtextextended(key, 0))`: satu pelari antar-instance. */
export const SCHEDULER_LOCK_KEY = 'batas-harian:scheduler';

/** Tick tiap 5 menit, UTC (K-S3-1a). */
export const SCHEDULER_TICK_CRON = '*/5 * * * *';
