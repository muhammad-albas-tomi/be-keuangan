/** Batas ekspor CSV. Disuntik lewat token `EXPORT_LIMITS` supaya uji bisa memperkecilnya. */
export interface ExportLimits {
  /** Maks baris per ekspor; lebih dari itu 400 `exportTooLarge` (kontrak §6, A-S4-4). */
  maxRows: number;
  /** Maks panjang rentang inklusif, hari (kontrak §6). */
  maxDays: number;
  /** Baris per halaman keyset yang dibaca dari DB lalu ditulis ke respons. */
  pageSize: number;
  /**
   * Maks tunggu `drain` untuk SATU potong (bukan total unduhan). Klien yang berhenti membaca tanpa
   * menutup soket diputus setelahnya, supaya koneksi pool dan transaksinya tidak tertahan.
   */
  drainTimeoutMs: number;
}

export const EXPORT_LIMITS = Symbol('EXPORT_LIMITS');

export const DEFAULT_EXPORT_LIMITS: ExportLimits = {
  maxRows: 50_000,
  maxDays: 366,
  pageSize: 1_000,
  drainTimeoutMs: 30_000,
};
