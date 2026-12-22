/**
 * Default env untuk e2e, dijalankan sebelum setiap file tes. `process.env` mengalahkan `.env`
 * di `ConfigModule`, jadi e2e tidak pernah memakai DB dev dari `.env` secara tidak sengaja.
 * Override per worktree/CI cukup lewat env shell (mis. `DATABASE_NAME=keuangan_test_be3`).
 */
process.env.NODE_ENV ??= 'test';
process.env.DATABASE_NAME ??= 'keuangan_test';
process.env.JWT_ACCESS_SECRET ??=
  'e2e-only-jwt-access-secret-do-not-use-in-prod';
process.env.CORS_ORIGINS ??= 'http://localhost:3000';
// Tes mengasersi atribut `Secure` pada cookie refresh; `.env` dev lokal boleh `false` (HTTP).
process.env.AUTH_COOKIE_SECURE ??= 'true';
// Cron worker (`JobsModule`) tidak boleh jalan saat e2e, juga bila shell/.env menyalakannya:
// tes memanggil `SchedulerRunner.run(now)` / `CleanupService.run(now)` langsung.
process.env.SCHEDULER_ENABLED = 'false';
