import { TransactionSource } from '../transactions/enums/transaction-source.enum';
import { TransactionType } from '../transactions/enums/transaction-type.enum';

/**
 * Penulis CSV transaksi (kontrak S4 §6, A-S4-4): fungsi murni tanpa I/O. Pemisah koma, akhir
 * baris `\r\n`, berkas diawali BOM UTF-8 supaya Excel membaca UTF-8.
 */
export const CSV_BOM = '\uFEFF';
export const CSV_EOL = '\r\n';

/** Judul kolom, urutan tetap (kontrak §6). */
export const TRANSACTION_CSV_COLUMNS = [
  'tanggal',
  'waktu',
  'jenis',
  'sumber',
  'akun',
  'akun_tujuan',
  'kategori',
  'nominal',
  'catatan',
  'id',
] as const;

const TYPE_LABELS: Record<TransactionType, string> = {
  [TransactionType.EXPENSE]: 'pengeluaran',
  [TransactionType.INCOME]: 'pemasukan',
  [TransactionType.TRANSFER]: 'transfer',
};

const SOURCE_LABELS: Record<TransactionSource, string> = {
  [TransactionSource.MANUAL]: 'manual',
  [TransactionSource.ADJUSTMENT]: 'penyesuaian',
  [TransactionSource.RECURRING]: 'berulang',
};

/** Awalan yang membuat spreadsheet menafsirkan sel sebagai rumus (injeksi rumus CSV). */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;

/**
 * Satu sel. Sel TEKS bebas pengguna (`text: true`) yang diawali `=`, `+`, `-`, `@`, tab, atau CR
 * diberi awalan `'`; lalu sel yang memuat koma, kutip, atau baris baru dikutip ganda dengan `"`
 * digandakan. Sel bukan teks (tanggal, angka, enum, id) hanya di-escape.
 */
export function csvCell(value: string, { text }: { text: boolean }): string {
  const guarded = text && FORMULA_PREFIX.test(value) ? `'${value}` : value;
  return NEEDS_QUOTES.test(guarded)
    ? `"${guarded.replace(/"/g, '""')}"`
    : guarded;
}

/** Baris judul, diawali BOM (awal berkas). */
export function transactionCsvHeader(): string {
  return `${CSV_BOM}${TRANSACTION_CSV_COLUMNS.join(',')}${CSV_EOL}`;
}

export interface TransactionCsvRow {
  id: string;
  /** `YYYY-MM-DD`. */
  occurredOn: string;
  /** ISO 8601 ber-offset zona pengguna (sudah diformat pemanggil). */
  occurredAt: string;
  type: TransactionType;
  source: TransactionSource;
  accountName: string;
  toAccountName: string | null;
  categoryName: string | null;
  /** Integer rupiah sebagai digit polos (string dari `bigint` Postgres, tanpa kehilangan presisi). */
  amount: string;
  note: string | null;
}

/** Satu baris data, diakhiri `\r\n`. */
export function transactionCsvLine(row: TransactionCsvRow): string {
  const plain = (value: string) => csvCell(value, { text: false });
  const text = (value: string | null) => csvCell(value ?? '', { text: true });
  return (
    [
      plain(row.occurredOn),
      plain(row.occurredAt),
      plain(TYPE_LABELS[row.type]),
      plain(SOURCE_LABELS[row.source]),
      text(row.accountName),
      text(row.toAccountName),
      text(row.categoryName),
      plain(row.amount),
      text(row.note),
      plain(row.id),
    ].join(',') + CSV_EOL
  );
}
