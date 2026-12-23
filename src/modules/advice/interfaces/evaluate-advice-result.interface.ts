/** Hasil `AdviceService.evaluate` untuk satu pemanggilan (log langkah worker). */
export interface EvaluateAdviceResult {
  /** Pengguna yang dievaluasi (slot jatuh tempo atau transaksi besar); sisanya dilewati tanpa query. */
  users: number;
  /** Baris `advice_log` yang benar-benar ditulis (konflik `ON CONFLICT DO NOTHING` tidak dihitung). */
  created: number;
  /** Pengguna yang gagal dievaluasi (transaksinya di-rollback, pengguna lain tetap jalan). */
  failed: number;
}
