import { DailySnapshot } from '../entities/daily-snapshot.entity';

/** Isi satu baris `daily_snapshots` (tanpa kolom identitas/audit), hasil engine untuk satu tanggal. */
export type SnapshotValues = Pick<
  DailySnapshot,
  | 'date'
  | 'daysLeft'
  | 'totalDays'
  | 'flexibleFund'
  | 'spentBeforeToday'
  | 'spent'
  | 'plannedLimit'
  | 'carryOver'
  | 'initialPlan'
  | 'status'
>;

/** Hasil `SnapshotService.generateMissing` untuk satu pemanggilan (log langkah worker). */
export interface GenerateMissingResult {
  /** Pengguna ber-anggaran yang diperiksa. */
  users: number;
  /** Baris snapshot yang benar-benar ditulis (konflik `ON CONFLICT DO NOTHING` tidak dihitung). */
  created: number;
  /** Pengguna yang gagal diproses (transaksinya di-rollback, pengguna lain tetap jalan). */
  failed: number;
}
