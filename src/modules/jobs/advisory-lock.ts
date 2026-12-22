import { DataSource } from 'typeorm';

const TRY_LOCK_SQL = `SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS "locked"`;
const UNLOCK_SQL = `SELECT pg_advisory_unlock(hashtextextended($1, 0))`;

/** Hasil `withAdvisoryLock`: `acquired: false` bila kunci dipegang sesi lain (`work` tidak dijalankan). */
export type AdvisoryLockResult<T> =
  { acquired: true; value: T } | { acquired: false };

/**
 * Menjalankan `work` di bawah kunci advisory sesi `pg_try_advisory_lock(hashtextextended(key, 0))`:
 * satu pelari per `key` di antara semua instance. Kunci sesi terikat ke koneksi, jadi diambil dan
 * dilepas di koneksi khusus yang sama (bukan lewat pool); `work` sendiri memakai pool biasa.
 * Kunci dilepas walau `work` melempar.
 */
export async function withAdvisoryLock<T>(
  dataSource: DataSource,
  key: string,
  work: () => Promise<T>,
): Promise<AdvisoryLockResult<T>> {
  const runner = dataSource.createQueryRunner();
  await runner.connect();
  try {
    const [{ locked }] = (await runner.query(TRY_LOCK_SQL, [key])) as {
      locked: boolean;
    }[];
    if (!locked) return { acquired: false };

    try {
      return { acquired: true, value: await work() };
    } finally {
      await runner.query(UNLOCK_SQL, [key]);
    }
  } finally {
    await runner.release();
  }
}
