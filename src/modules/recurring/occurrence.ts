import { createHash } from 'node:crypto';
import type { LocalDate } from './schedule';

/**
 * Namespace UUID v5 kemunculan berulang. Konstan selamanya: mengubahnya membuat proses ulang
 * kemunculan lama menghasilkan id baru (transaksi ganda), bukan `duplicate`.
 */
export const RECURRING_OCCURRENCE_NAMESPACE =
  '5d0b5c8e-7f1a-4c36-9a43-2f6c1e8b7d21';

/** UUID v5 (RFC 9562 §5.5): SHA-1 dari byte `namespace` + `name` UTF-8, bit versi dan varian. */
export function uuidV5(namespace: string, name: string): string {
  const bytes = createHash('sha1')
    .update(Buffer.from(namespace.replace(/-/g, ''), 'hex'))
    .update(name, 'utf8')
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50; // versi 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // varian RFC
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * `id` sekaligus `clientId` transaksi untuk kemunculan `ruleId` pada `dueOn` (kontrak S3 §3.1):
 * UUID v5 dari nama `<ruleId>:<dueOn>`. Deterministik, sehingga proses ulang kemunculan yang
 * sama dikenali writer sebagai `duplicate`.
 */
export function occurrenceId(ruleId: string, dueOn: LocalDate): string {
  return uuidV5(RECURRING_OCCURRENCE_NAMESPACE, `${ruleId}:${dueOn}`);
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/**
 * Instan pukul 00:00 waktu dinding zona IANA `timeZone` pada `date` (`occurredAt` kontrak S3
 * §3.1). Bila 00:00 tidak ada pada hari itu (lompatan DST tepat tengah malam), hasilnya instan
 * valid pertama pada hari itu. `Intl` melempar `RangeError` untuk zona yang tidak dikenal.
 */
export function startOfLocalDay(date: LocalDate, timeZone: string): Date {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  /** Waktu dinding pada instan `ms`, ditulis sebagai milidetik UTC "seolah-olah". */
  const wallClock = (ms: number): number => {
    const parts = format.formatToParts(ms);
    const part = (type: Intl.DateTimeFormatPartTypes): number =>
      Number(parts.find((p) => p.type === type)?.value);
    return Date.UTC(
      part('year'),
      part('month') - 1,
      part('day'),
      part('hour'),
      part('minute'),
      part('second'),
    );
  };

  const [y, m, d] = date.split('-').map(Number);
  const midnight = Date.UTC(y, m - 1, d);
  // Dua putaran offset: putaran kedua memakai offset pada instan hasil putaran pertama (DST).
  let instant = midnight - (wallClock(midnight) - midnight);
  instant = midnight - (wallClock(instant) - instant);
  if (wallClock(instant) === midnight) return new Date(instant);

  // 00:00 dilompati: cari menit pertama yang tanggal dindingnya sudah `date` (offset ≤ ±26 jam).
  let lo = Math.floor((midnight - 26 * 60 * MINUTE_MS) / MINUTE_MS);
  let hi = Math.ceil((midnight + DAY_MS) / MINUTE_MS);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (wallClock(mid * MINUTE_MS) >= midnight) hi = mid;
    else lo = mid + 1;
  }
  return new Date(lo * MINUTE_MS);
}
