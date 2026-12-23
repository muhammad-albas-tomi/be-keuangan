import type { LocalDate } from 'src/shared/budget-engine/budget-engine';
import { NotificationKind } from '../enums/notification-kind.enum';
import { PushPayload } from '../interfaces/push-payload.interface';

/*
 * Muatan notifikasi terjadwal (kontrak S4 §2.1, §3). Fungsi murni: kalimat isi persis kontrak §3,
 * nominal `Rp 12.500` (pemisah ribuan titik, tanpa desimal).
 */

/** Butir pengingat tagihan yang dirangkum, maks sekian disebut namanya. */
export const BILL_REMINDER_MAX_LISTED = 3;

/** Rupiah bulat dengan pemisah ribuan titik, mis. `Rp 12.500`. */
export function formatRupiah(amount: number): string {
  return `Rp ${String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

/** Peringatan 80% atau 100% (`tag` sama: 100% menggantikan 80% di perangkat). */
export function limitPayload(
  kind: NotificationKind.LIMIT_80 | NotificationKind.LIMIT_100,
  date: LocalDate,
  spent: number,
  limit: number,
): PushPayload {
  const amounts = `(${formatRupiah(spent)} dari ${formatRupiah(limit)})`;
  return kind === NotificationKind.LIMIT_80
    ? {
        kind,
        title: 'Batas harian hampir habis',
        body: `Pemakaian hari ini sudah 80% dari batas ${amounts}`,
        url: '/',
        tag: `limit-${date}`,
      }
    : {
        kind,
        title: 'Batas harian terlewati',
        body: `Batas hari ini terlewati ${amounts}`,
        url: '/',
        tag: `limit-${date}`,
      };
}

/** Ringkasan malam: sisa bila `spent ≤ limit`, selain itu yang terlewat. */
export function summaryPayload(
  date: LocalDate,
  spent: number,
  limit: number,
): PushPayload {
  const balance =
    spent <= limit
      ? `Sisa ${formatRupiah(limit - spent)}`
      : `Terlewat ${formatRupiah(spent - limit)}`;
  return {
    kind: NotificationKind.DAILY_SUMMARY,
    title: 'Ringkasan hari ini',
    body: `Hari ini terpakai ${formatRupiah(spent)} dari batas ${formatRupiah(limit)}. ${balance}`,
    url: '/',
    tag: `summary-${date}`,
  };
}

export interface BillItem {
  name: string;
  amount: number;
  /** 0 = hari ini, 1 = besok, 2 = 2 hari lagi. */
  daysUntil: number;
}

/**
 * Satu pengingat untuk semua butir (urutan dipertahankan): `BILL_REMINDER_MAX_LISTED` butir
 * pertama disebut, sisanya "dan N tagihan lainnya". `items` tidak boleh kosong.
 */
export function billsPayload(date: LocalDate, items: BillItem[]): PushPayload {
  const listed = items
    .slice(0, BILL_REMINDER_MAX_LISTED)
    .map(({ name, amount, daysUntil }) => {
      const when =
        daysUntil === 0
          ? 'hari ini'
          : daysUntil === 1
            ? 'besok'
            : `${daysUntil} hari lagi`;
      return `${name} ${formatRupiah(amount)} (${when})`;
    })
    .join(', ');
  const rest = items.length - BILL_REMINDER_MAX_LISTED;
  return {
    kind: NotificationKind.BILL_REMINDER,
    title: 'Pengingat tagihan',
    body: `Tagihan jatuh tempo: ${listed}${rest > 0 ? ` dan ${rest} tagihan lainnya` : ''}`,
    url: '/recurring',
    tag: `bills-${date}`,
  };
}
