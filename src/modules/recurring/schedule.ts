import { RecurringFrequency } from './enums/recurring-frequency.enum';

/*
 * Jadwal aturan berulang (F08-1, F08-5, kontrak S3 §3): fungsi murni atas `LocalDate`
 * (`YYYY-MM-DD`, tanggal kalender lokal pengguna). Tanpa `Date`, tanpa zona waktu, tanpa engine:
 * tanggal diubah ke nomor hari sejak 1970-01-01 (kalender Gregorian proleptik) dan kembali.
 */

export type LocalDate = string;

export interface Schedule {
  frequency: RecurringFrequency;
  /** weekly: 1 = Senin … 7 = Minggu (ISO); selain itu `null`. */
  dayOfWeek: number | null;
  /** monthly: 1..31; selain itu `null`. */
  dayOfMonth: number | null;
}

interface Ymd {
  y: number;
  m: number;
  d: number;
}

const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parse(date: LocalDate): Ymd {
  const match = LOCAL_DATE.exec(date);
  if (!match) throw new RangeError(`LocalDate tidak valid: ${date}`);
  const ymd = { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
  if (ymd.m < 1 || ymd.m > 12 || ymd.d < 1 || ymd.d > daysInMonth(ymd)) {
    throw new RangeError(`LocalDate tidak valid: ${date}`);
  }
  return ymd;
}

function format({ y, m, d }: Ymd): LocalDate {
  const pad = (value: number, width: number) =>
    String(value).padStart(width, '0');
  return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
}

function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth({ y, m }: Pick<Ymd, 'y' | 'm'>): number {
  if (m === 2) return isLeapYear(y) ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

/** Nomor hari sejak 1970-01-01 (algoritma `days_from_civil`, H. Hinnant). */
function toDayNumber({ y, m, d }: Ymd): number {
  const year = m <= 2 ? y - 1 : y;
  const era = Math.floor(year / 400);
  const yearOfEra = year - era * 400;
  const dayOfYear = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const dayOfEra =
    yearOfEra * 365 +
    Math.floor(yearOfEra / 4) -
    Math.floor(yearOfEra / 100) +
    dayOfYear;
  return era * 146097 + dayOfEra - 719468;
}

/** Kebalikan `toDayNumber` (`civil_from_days`). */
function fromDayNumber(days: number): Ymd {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const dayOfEra = z - era * 146097;
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1460) +
      Math.floor(dayOfEra / 36524) -
      Math.floor(dayOfEra / 146096)) /
      365,
  );
  const dayOfYear =
    dayOfEra -
    (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const mp = Math.floor((5 * dayOfYear + 2) / 153);
  const d = dayOfYear - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: yearOfEra + era * 400 + (m <= 2 ? 1 : 0), m, d };
}

/** `date` + `days` hari (boleh negatif). */
export function addDays(date: LocalDate, days: number): LocalDate {
  return format(fromDayNumber(toDayNumber(parse(date)) + days));
}

/** Selisih hari `to − from` (positif bila `to` setelah `from`). */
export function daysBetween(from: LocalDate, to: LocalDate): number {
  return toDayNumber(parse(to)) - toDayNumber(parse(from));
}

/** Hari ISO: 1 = Senin … 7 = Minggu. 1970-01-01 = Kamis (4). */
export function isoDayOfWeek(date: LocalDate): number {
  const fromMonday = (((toDayNumber(parse(date)) + 3) % 7) + 7) % 7;
  return fromMonday + 1;
}

/** Tanggal `dayOfMonth` di bulan `y-m`, dijepit ke hari terakhir bulan itu (F08-5). */
function monthlyDate(y: number, m: number, dayOfMonth: number): Ymd {
  return { y, m, d: Math.min(dayOfMonth, daysInMonth({ y, m })) };
}

/** Kemunculan pertama jadwal yang jatuh pada `date` atau sesudahnya. */
export function firstOccurrenceOnOrAfter(
  schedule: Schedule,
  date: LocalDate,
): LocalDate {
  switch (schedule.frequency) {
    case RecurringFrequency.DAILY:
      return format(parse(date));
    case RecurringFrequency.WEEKLY: {
      const target = requireDay(schedule.dayOfWeek, 1, 7, 'dayOfWeek');
      return addDays(date, (target - isoDayOfWeek(date) + 7) % 7);
    }
    case RecurringFrequency.MONTHLY: {
      const target = requireDay(schedule.dayOfMonth, 1, 31, 'dayOfMonth');
      const { y, m, d } = parse(date);
      const here = monthlyDate(y, m, target);
      if (here.d >= d) return format(here);
      return format(
        m === 12
          ? monthlyDate(y + 1, 1, target)
          : monthlyDate(y, m + 1, target),
      );
    }
  }
}

/** Kemunculan pertama jadwal setelah `date` (tidak termasuk `date`). */
export function nextOccurrenceAfter(
  schedule: Schedule,
  date: LocalDate,
): LocalDate {
  return firstOccurrenceOnOrAfter(schedule, addDays(date, 1));
}

function requireDay(
  value: number | null,
  min: number,
  max: number,
  field: string,
): number {
  if (
    value === null ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new RangeError(`${field} harus bilangan bulat ${min}..${max}`);
  }
  return value;
}
