/** Hasil satu langkah tick, dibaca `SchedulerRunner` untuk log. */
export interface SchedulerStepResult {
  /** Pekerjaan yang benar-benar dilakukan (zona diterapkan, transaksi/snapshot dibuat); 0 = tidak ada. */
  readonly done: number;
  /** Unit (pengguna/aturan) yang gagal; rinciannya sudah dicatat langkah itu sendiri. */
  readonly failed: number;
  /** Seluruh angka hasil langkah, ditulis apa adanya (`kunci=nilai`) di log. */
  readonly counts: Readonly<Record<string, number>>;
}

/**
 * Satu langkah tick worker (kontrak S3 §7). Wajib idempoten: tick bisa telat, terulang, atau
 * menyusul setelah worker mati. `now` disuntik pelari (tes memanggil `SchedulerRunner.run(now)`),
 * jadi langkah tidak boleh membaca jam sendiri.
 */
export interface SchedulerStep {
  /** Nama untuk log. */
  readonly name: string;
  run(now: Date): Promise<SchedulerStepResult>;
}
