/** Instan → ISO 8601 ber-offset, mis. `2026-12-22T09:15:00.000+07:00`. */
export type ZonedIsoFormatter = (instant: Date) => string;

const toUtcIso: ZonedIsoFormatter = (instant) => instant.toISOString();

/**
 * Formatter `occurredAt` respons (kontrak `TransactionDto`): instan yang sama, ditulis dalam
 * waktu dinding + offset zona IANA `timeZone` (`users.timezone`) **pada instan itu**, jadi
 * DST ikut benar dan zona tanpa DST selalu offset tetap. Offset nol ditulis `+00:00`.
 * Dibuat sekali per request; `Intl.DateTimeFormat` dipakai ulang untuk setiap baris.
 *
 * Jatuh ke UTC `Z` hanya bila `Intl` menolak `timeZone` (seharusnya tidak terjadi: zona
 * divalidasi `isTimeZone` saat ditulis), atau untuk instan bersejarah ber-offset detik (LMT)
 * yang tidak bisa ditulis sebagai `±HH:MM` tanpa menggeser instan.
 */
export function zonedIsoFormatter(timeZone: string): ZonedIsoFormatter {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-US', {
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
  } catch (error) {
    if (error instanceof RangeError) return toUtcIso;
    throw error;
  }

  return (instant) => {
    const ms = instant.getTime();
    const millis = ((ms % 1000) + 1000) % 1000;
    const parts = format.formatToParts(ms);
    const part = (type: Intl.DateTimeFormatPartTypes): number =>
      Number(parts.find((p) => p.type === type)?.value);

    const wall = new Date(0);
    wall.setUTCFullYear(part('year'), part('month') - 1, part('day'));
    wall.setUTCHours(part('hour'), part('minute'), part('second'), millis);
    const offsetSeconds = (wall.getTime() - ms) / 1000;
    if (offsetSeconds % 60 !== 0) return toUtcIso(instant);

    const offsetMinutes = Math.abs(offsetSeconds / 60);
    const sign = offsetSeconds < 0 ? '-' : '+';
    const hours = String(Math.floor(offsetMinutes / 60)).padStart(2, '0');
    const minutes = String(offsetMinutes % 60).padStart(2, '0');
    return `${wall.toISOString().slice(0, -1)}${sign}${hours}:${minutes}`;
  };
}
