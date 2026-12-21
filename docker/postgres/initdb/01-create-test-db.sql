-- DB terpisah untuk e2e (`pnpm test:e2e` default DATABASE_NAME=keuangan_test).
-- Hanya dijalankan image postgres saat volume data masih KOSONG (inisialisasi pertama).
-- Volume lama: `docker compose exec postgres createdb -U keuangan keuangan_test`.
CREATE DATABASE keuangan_test;
