import { EntityManager } from 'typeorm';

/**
 * Kunci tulis per pengguna: `pg_advisory_xact_lock` pada hash `userId`, dilepas otomatis saat
 * transaksi DB selesai. Wajib dipanggil di dalam transaksi (`manager.transaction`) sebelum
 * menulis `transactions` atau `sync_receipts`, supaya urutan commit per pengguna sama dengan
 * urutan `syncSeq` (kursor pull tidak melewatkan baris, K-2) dan dua batch sinkron milik
 * pengguna yang sama tidak saling menyalip. Pengguna berbeda tidak saling memblokir
 * (kecuali tabrakan hash 64-bit, yang hanya menambah antrean).
 *
 * `userId` dikirim sebagai parameter terikat, tidak pernah diinterpolasi.
 */
export async function lockUserWrites(
  manager: EntityManager,
  userId: string,
): Promise<void> {
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    userId,
  ]);
}
