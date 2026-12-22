/**
 * Satu langkah tick worker (kontrak S3 §7). Wajib idempoten: tick bisa telat, terulang, atau
 * menyusul setelah worker mati. `now` disuntik pelari (tes memanggil `SchedulerRunner.run(now)`),
 * jadi langkah tidak boleh membaca jam sendiri.
 */
export interface SchedulerStep {
  /** Nama untuk log. */
  readonly name: string;
  run(now: Date): Promise<void>;
}
