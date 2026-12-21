/**
 * Engine batas harian — sumber kanonik (DECISIONS D-01 s.d. D-07).
 *
 * File ini disalin byte-identik ke fe-keuangan oleh `scripts/sync-engine.sh`.
 * Jangan diedit di FE. Setiap perubahan: perbarui `fixtures.json`, jalankan
 * `scripts/update-engine-hash.sh`, lalu `scripts/sync-engine.sh`.
 *
 * Aturan: fungsi murni, nominal integer rupiah saja, tanpa import, tanpa jam
 * sistem. Setiap fungsi menerima satu objek input. Input tidak valid (bukan
 * safe integer, di luar rentang, tanggal/zona waktu tidak valid) melempar
 * `RangeError`.
 */

/** Tanggal lokal pengguna, format `YYYY-MM-DD`. */
export type LocalDate = string;
export type Status = 'green' | 'yellow' | 'red';

export type PrimaryGoal =
  | null
  | { type: 'savings'; monthlyNeed: number }
  | { type: 'spending_cap'; cap: number };

export type Period = {
  start: LocalDate;
  end: LocalDate;
  totalDays: number;
  daysLeft: number;
};

/** Periode eksplisit setelah periode lain (K-5): tanpa `daysLeft`. */
export type PeriodAfter = {
  start: LocalDate;
  end: LocalDate;
  totalDays: number;
};

export type PeriodProgress = { totalDays: number; daysLeft: number };

export type SavingsNeed = { monthsLeft: number; amount: number };

export type FlexibleFund = {
  S: number;
  F: number;
  rejected: boolean;
  maxRealistic: number;
};

export type DailyLimit = {
  limit: number;
  remainingToday: number;
  remainingPeriod: number;
  status: Status;
  initialPlan: number;
};

export type DailySnapshot = {
  plannedLimit: number;
  spent: number;
  carryOver: number;
  status: Status;
};

type Ymd = { y: number; m: number; d: number };

const MAX = Number.MAX_SAFE_INTEGER;
const STATUSES: readonly string[] = ['green', 'yellow', 'red'];
const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

function int(name: string, value: unknown, min: number, max: number): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new RangeError(
      `${name} harus integer aman ${min}..${max}, diterima ${String(value)}`,
    );
  }
  return value;
}

function amount(name: string, value: unknown): number {
  return int(name, value, 0, MAX);
}

/** Menolak hasil aritmetika yang keluar dari rentang safe integer. */
function safe(name: string, value: number): number {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${name} keluar dari rentang safe integer`);
  }
  return value;
}

/** floor(a / b) untuk a ≥ 0 dan b ≥ 1, eksak lewat BigInt. */
function floorDiv(a: number, b: number): number {
  return Number(BigInt(a) / BigInt(b));
}

/** ceil(a / b) untuk a ≥ 0 dan b ≥ 1, eksak lewat BigInt. */
function ceilDiv(a: number, b: number): number {
  return Number((BigInt(a) + BigInt(b) - 1n) / BigInt(b));
}

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth(y: number, m: number): number {
  if (m === 2) return isLeap(y) ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

/** Nomor hari sejak 1970-01-01 (kalender Gregorian proleptik). */
function dayNumber({ y, m, d }: Ymd): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * ((m + 9) % 12) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** Indeks bulan absolut (y·12 + m − 1), dipakai untuk menghitung jarak periode. */
function monthIndex(y: number, m: number): number {
  return y * 12 + m - 1;
}

function fromMonthIndex(index: number): { y: number; m: number } {
  return { y: Math.floor(index / 12), m: (index % 12) + 1 };
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

function formatDate({ y, m, d }: Ymd): LocalDate {
  return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
}

function parseDate(name: string, value: unknown): Ymd {
  const match = typeof value === 'string' ? LOCAL_DATE.exec(value) : null;
  if (match) {
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    if (y >= 1 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m)) {
      return { y, m, d };
    }
  }
  throw new RangeError(`${name} bukan tanggal YYYY-MM-DD yang valid`);
}

/** Tanggal mulai periode di bulan (y, m): tanggal `startDay`, di-clamp ke hari terakhir bulan (D-06). */
function startIn(y: number, m: number, startDay: number): Ymd {
  return { y, m, d: Math.min(startDay, daysInMonth(y, m)) };
}

/** Awal periode yang memuat `date`. */
function periodStart(date: Ymd, startDay: number): Ymd {
  const here = startIn(date.y, date.m, startDay);
  if (date.d >= here.d) return here;
  const prev = fromMonthIndex(monthIndex(date.y, date.m) - 1);
  return startIn(prev.y, prev.m, startDay);
}

/**
 * Konversi instan ISO 8601 (wajib ber-offset, mis. `...Z`) ke tanggal lokal
 * di zona waktu IANA `timeZone` (D-06, BR-7).
 */
export function toLocalDate(input: {
  instant: string;
  timeZone: string;
}): LocalDate {
  const { instant, timeZone } = input;
  const ms = typeof instant === 'string' ? Date.parse(instant) : NaN;
  if (!ISO_INSTANT.test(String(instant)) || Number.isNaN(ms)) {
    throw new RangeError('instant harus ISO 8601 dengan offset zona waktu');
  }
  if (typeof timeZone !== 'string' || timeZone === '') {
    throw new RangeError('timeZone harus nama zona waktu IANA');
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(ms);
  const part = (type: string): number =>
    Number(parts.find((p) => p.type === type)?.value);
  return formatDate({ y: part('year'), m: part('month'), d: part('day') });
}

/**
 * Periode anggaran yang memuat `today` (D-06). `totalDays` = panjang periode,
 * `daysLeft` = N (hari ini sampai akhir periode, inklusif).
 */
export function periodFor(input: {
  today: LocalDate;
  periodStartDay: number;
}): Period {
  const today = parseDate('today', input.today);
  const startDay = int('periodStartDay', input.periodStartDay, 1, 31);
  const start = periodStart(today, startDay);
  const next = fromMonthIndex(monthIndex(start.y, start.m) + 1);
  const nextStart = startIn(next.y, next.m, startDay);
  // Akhir periode = sehari sebelum awal periode berikutnya. Jika periode
  // berikutnya mulai tanggal 1, akhir periode = hari terakhir bulan `start`.
  const end: Ymd =
    nextStart.d > 1
      ? { ...next, d: nextStart.d - 1 }
      : { y: start.y, m: start.m, d: daysInMonth(start.y, start.m) };
  return {
    start: formatDate(start),
    end: formatDate(end),
    totalDays: dayNumber(nextStart) - dayNumber(start),
    daysLeft: dayNumber(nextStart) - dayNumber(today),
  };
}

/**
 * Periode yang langsung mengikuti periode yang berakhir di `previousEnd`
 * (K-5). `start` = `previousEnd` + 1 hari; `end` = akhir periode alami yang
 * memuat `start` menurut `periodStartDay`. Bila `periodStartDay` baru berbeda
 * dari yang dipakai periode sebelumnya, hasilnya adalah periode transisi
 * (1–31 hari) yang berakhir tepat di batas periode alami berikutnya.
 */
export function periodAfter(input: {
  previousEnd: LocalDate;
  periodStartDay: number;
}): PeriodAfter {
  const previousEnd = parseDate('previousEnd', input.previousEnd);
  const startDay = int('periodStartDay', input.periodStartDay, 1, 31);
  const start: Ymd =
    previousEnd.d < daysInMonth(previousEnd.y, previousEnd.m)
      ? { ...previousEnd, d: previousEnd.d + 1 }
      : {
          ...fromMonthIndex(monthIndex(previousEnd.y, previousEnd.m) + 1),
          d: 1,
        };
  if (start.y > 9999) {
    throw new RangeError(
      'previousEnd terlalu jauh: periode berikutnya melewati tahun 9999',
    );
  }
  const startText = formatDate(start);
  const { end } = periodFor({ today: startText, periodStartDay: startDay });
  return {
    start: startText,
    end,
    totalDays: dayNumber(parseDate('end', end)) - dayNumber(start) + 1,
  };
}

/**
 * Panjang periode eksplisit `[start, end]` dan N (`daysLeft`: hari ini sampai
 * `end`, inklusif) untuk periode apa pun, termasuk periode transisi (K-5).
 * `today` di luar `[start, end]` atau `start` > `end` → `RangeError`.
 */
export function periodProgress(input: {
  today: LocalDate;
  start: LocalDate;
  end: LocalDate;
}): PeriodProgress {
  const today = dayNumber(parseDate('today', input.today));
  const start = dayNumber(parseDate('start', input.start));
  const end = dayNumber(parseDate('end', input.end));
  if (start > end) {
    throw new RangeError('start tidak boleh setelah end');
  }
  if (today < start || today > end) {
    throw new RangeError('today harus berada dalam [start, end]');
  }
  return { totalDays: end - start + 1, daysLeft: end - today + 1 };
}

/**
 * Kebutuhan tabungan bulanan target utama (D-04). `monthsLeft` = jumlah
 * periode dari periode berjalan sampai periode yang memuat `deadline`,
 * inklusif, minimal 1 (deadline lewat → 1).
 */
export function savingsNeed(input: {
  targetAmount: number;
  savedAmount: number;
  deadline: LocalDate;
  today: LocalDate;
  periodStartDay: number;
}): SavingsNeed {
  const target = amount('targetAmount', input.targetAmount);
  const saved = amount('savedAmount', input.savedAmount);
  const deadline = parseDate('deadline', input.deadline);
  const today = parseDate('today', input.today);
  const startDay = int('periodStartDay', input.periodStartDay, 1, 31);
  const from = periodStart(today, startDay);
  const to = periodStart(deadline, startDay);
  const monthsLeft = Math.max(
    1,
    monthIndex(to.y, to.m) - monthIndex(from.y, from.m) + 1,
  );
  return {
    monthsLeft,
    amount: saved >= target ? 0 : ceilDiv(target - saved, monthsLeft),
  };
}

/**
 * Dana fleksibel F dan tabungan S dari target utama (D-03), plus cek BR-5.
 * `rejected` = target tabungan butuh lebih dari P − T; `maxRealistic` =
 * max(0, P − T). Untuk target tabungan, F tetap P − T − S (boleh negatif).
 */
export function flexibleFund(input: {
  income: number;
  fixedTotal: number;
  primaryGoal: PrimaryGoal;
}): FlexibleFund {
  const base =
    amount('income', input.income) - amount('fixedTotal', input.fixedTotal);
  const maxRealistic = Math.max(0, base);
  const goal: unknown = input.primaryGoal;
  if (goal === null) {
    return { S: 0, F: base, rejected: false, maxRealistic };
  }
  if (typeof goal === 'object') {
    const g = goal as { type?: unknown; monthlyNeed?: unknown; cap?: unknown };
    if (g.type === 'savings') {
      const S = amount('primaryGoal.monthlyNeed', g.monthlyNeed);
      return {
        S,
        F: safe('F', base - S),
        rejected: S > base,
        maxRealistic,
      };
    }
    if (g.type === 'spending_cap') {
      const cap = amount('primaryGoal.cap', g.cap);
      return { S: 0, F: Math.min(cap, base), rejected: false, maxRealistic };
    }
  }
  throw new RangeError(
    'primaryGoal harus null, { type: "savings" }, atau { type: "spending_cap" }',
  );
}

/**
 * Batas harian B_h dikunci di awal hari (D-01), status (D-02), dan rencana
 * awal (D-05). `spentBeforeToday` = U_prev, `spentToday` = s, `daysLeft` = N.
 */
export function dailyLimit(input: {
  F: number;
  spentBeforeToday: number;
  spentToday: number;
  daysLeft: number;
  totalDays: number;
}): DailyLimit {
  const F = int('F', input.F, -MAX, MAX);
  const spentBefore = amount('spentBeforeToday', input.spentBeforeToday);
  const spentToday = amount('spentToday', input.spentToday);
  const totalDays = int('totalDays', input.totalDays, 1, MAX);
  const daysLeft = int('daysLeft', input.daysLeft, 1, totalDays);

  const fundLeft = safe('F - spentBeforeToday', F - spentBefore);
  const limit = fundLeft <= 0 ? 0 : floorDiv(fundLeft, daysLeft);

  let status: Status;
  if (fundLeft <= 0) {
    status = 'red';
  } else if (limit === 0) {
    status = spentToday > 0 ? 'red' : 'yellow';
  } else if (5n * BigInt(spentToday) < 4n * BigInt(limit)) {
    status = 'green';
  } else {
    status = spentToday <= limit ? 'yellow' : 'red';
  }

  return {
    limit,
    remainingToday: limit - spentToday,
    remainingPeriod: safe('remainingPeriod', fundLeft - spentToday),
    status,
    initialPlan: F <= 0 ? 0 : floorDiv(F, totalDays),
  };
}

/** Snapshot harian (D-05): carry-over = B_h − s, boleh negatif. */
export function dailySnapshot(input: {
  limit: number;
  spentToday: number;
  status: Status;
}): DailySnapshot {
  const limit = amount('limit', input.limit);
  const spent = amount('spentToday', input.spentToday);
  const status: unknown = input.status;
  if (typeof status !== 'string' || !STATUSES.includes(status)) {
    throw new RangeError('status harus green, yellow, atau red');
  }
  return {
    plannedLimit: limit,
    spent,
    carryOver: limit - spent,
    status: status as Status,
  };
}
