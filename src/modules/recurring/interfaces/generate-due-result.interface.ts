/** Hasil `RecurringService.generateDue` untuk satu pemanggilan (log langkah worker, kontrak S3 §7.2). */
export interface GenerateDueResult {
  /** Aturan jatuh tempo yang diperiksa. */
  rules: number;
  /** Transaksi yang benar-benar dibuat (`duplicate` dari proses ulang tidak dihitung). */
  created: number;
  /**
   * Kemunculan yang dilewati tanpa transaksi: lebih tua dari hari ini − 31 hari (K-S3-5a), atau
   * ditolak writer (`rejected`/`conflict`, kode di `lastError`).
   */
  skipped: number;
  /** Aturan yang gagal diproses (transaksinya di-rollback, aturan lain tetap jalan). */
  failed: number;
  /**
   * Pengguna ber-aturan aktif yang dilewati karena `users.timezone` tidak dikenal PostgreSQL
   * (`pg_timezone_names`); aturannya tidak diubah dan diproses begitu zonanya valid.
   */
  unsupportedTimezone: number;
}
