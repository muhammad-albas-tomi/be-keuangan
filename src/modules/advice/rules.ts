import { RecurringFrequency } from '../recurring/enums/recurring-frequency.enum';
import {
  addDays,
  daysBetween,
  firstOccurrenceOnOrAfter,
  type LocalDate,
  type Schedule,
} from '../recurring/schedule';
import { ADVICE_MESSAGE_MAX_LENGTH } from './entities/advice-log.entity';
import { AdviceRuleCode } from './enums/advice-rule-code.enum';

/*
 * Aturan saran R01–R05 (F09, kontrak S4 §4.1, D-58): fungsi murni tanpa DB dan tanpa jam. Semua
 * nominal integer rupiah; pembagian memakai BigInt supaya pembulatan tepat untuk nominal besar.
 * Data masukan disiapkan `AdviceService`.
 */

export interface AdviceCandidate {
  ruleCode: AdviceRuleCode;
  /** Bahasa Indonesia, maks `ADVICE_MESSAGE_MAX_LENGTH` karakter. */
  message: string;
  /** Angka rupiah utama pada pesan; `null` bila tidak ada. */
  amount: number | null;
}

/** Urutan prioritas bila lebih dari kuota yang memenuhi (kontrak S4 §4.1). */
export const ADVICE_PRIORITY: readonly AdviceRuleCode[] = [
  AdviceRuleCode.R05,
  AdviceRuleCode.R01,
  AdviceRuleCode.R03,
  AdviceRuleCode.R04,
  AdviceRuleCode.R02,
];

/** Maks saran per hari lokal. */
export const ADVICE_MAX_PER_DAY = 2;
/** Aturan yang sama dilewati bila sudah tampil pada `shownOn ≥ hari ini − 2` (jeda 3 hari). */
export const ADVICE_COOLDOWN_DAYS = 3;
/** R01: jumlah hari merah berturut-turut terakhir (kemarin, H-2, H-3). */
export const R01_RED_DAYS = 3;
/** R01: panjang jendela pembanding belanja (H-7..H-1 vs H-14..H-8). */
export const R01_WINDOW_DAYS = 7;
/** R02: menit lokal mulai berlaku (18:00). */
export const R02_FROM_MINUTE = 18 * 60;
/** R03: minimal hari berjalan dalam periode (inklusif). */
export const R03_MIN_ELAPSED_DAYS = 3;
/** R04: tagihan yang jatuh tempo hari ini s/d hari ini + 5. */
export const R04_WITHIN_DAYS = 5;

/** `Rp 12.500`: pemisah ribuan titik, tanpa desimal. */
export function formatRupiah(amount: number): string {
  const digits = BigInt(amount).toString();
  const sign = digits.startsWith('-') ? '-' : '';
  const grouped = digits
    .slice(sign.length)
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `Rp ${sign}${grouped}`;
}

/**
 * Pesan dengan nama kategori; bila melebihi batas kolom, nama dipotong (diakhiri `…`) sampai
 * pesan muat. Panjang dihitung per code point, sama dengan `varchar(n)` PostgreSQL.
 */
function fitName(render: (name: string) => string, name: string): string {
  const full = render(name);
  const excess = [...full].length - ADVICE_MESSAGE_MAX_LENGTH;
  if (excess <= 0) return full;
  const chars = [...name];
  return render(
    `${chars.slice(0, Math.max(0, chars.length - excess - 1)).join('')}…`,
  );
}

/** Urutan nama deterministik (code unit), tidak bergantung locale proses. */
const byName = (a: { name: string }, b: { name: string }): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/** ⌈a / b⌉ untuk a ≥ 0, b > 0. */
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

// ── R01 ──────────────────────────────────────────────────────────────────────

export interface CategorySpending {
  name: string;
  /** Belanja H-7..H-1. */
  recent: number;
  /** Belanja H-14..H-8. */
  previous: number;
}

/**
 * R01: tiga snapshot terakhir (kemarin, H-2, H-3) ada dan merah (`redStreak`). Kategori terboros =
 * belanja H-7..H-1 terbesar (seri: nama). `X` = ⌊(recent − previous) · 100 / previous⌋, `Y` =
 * previous. Dilewati bila previous = 0 atau X < 1.
 */
export function ruleR01(input: {
  redStreak: boolean;
  categories: readonly CategorySpending[];
}): AdviceCandidate | null {
  if (!input.redStreak || input.categories.length === 0) return null;
  const top = [...input.categories].sort(
    (a, b) => b.recent - a.recent || byName(a, b),
  )[0];
  if (top.previous <= 0) return null;
  const increase =
    ((BigInt(top.recent) - BigInt(top.previous)) * 100n) / BigInt(top.previous);
  if (increase < 1n) return null;
  const y = top.previous;
  return {
    ruleCode: AdviceRuleCode.R01,
    message: fitName(
      (name) =>
        `Pengeluaran ${name} naik ${increase}% minggu ini. Batasi sekitar ${formatRupiah(y)} sampai akhir pekan.`,
      top.name,
    ),
    amount: y,
  };
}

// ── R02 ──────────────────────────────────────────────────────────────────────

/** R02: jam lokal ≥ 18:00, `limit > 0`, `s · 2 < limit`. `amount = limit − s`. */
export function ruleR02(input: {
  localMinute: number;
  limit: number;
  spentToday: number;
}): AdviceCandidate | null {
  const { localMinute, limit, spentToday } = input;
  if (localMinute < R02_FROM_MINUTE || limit <= 0) return null;
  if (BigInt(spentToday) * 2n >= BigInt(limit)) return null;
  const rest = limit - spentToday;
  return {
    ruleCode: AdviceRuleCode.R02,
    message: `Sisa ${formatRupiah(rest)} hari ini bisa ditabung atau dibawa ke besok.`,
    amount: rest,
  };
}

// ── R03 ──────────────────────────────────────────────────────────────────────

/**
 * R03: hari berjalan `e = totalDays − daysLeft + 1` ≥ 3 dan proyeksi
 * `P = (U_prev + s) · totalDays / e` > F. `X = ⌈P − F⌉ = ⌈((U_prev + s) · totalDays − F · e) / e⌉`,
 * `Y = ⌈X / daysLeft⌉` (daysLeft termasuk hari ini). `amount = X`.
 */
export function ruleR03(input: {
  flexibleFund: number;
  spentBeforeToday: number;
  spentToday: number;
  totalDays: number;
  daysLeft: number;
}): AdviceCandidate | null {
  const { flexibleFund, spentBeforeToday, spentToday, totalDays, daysLeft } =
    input;
  const elapsed = totalDays - daysLeft + 1;
  if (elapsed < R03_MIN_ELAPSED_DAYS || daysLeft < 1) return null;
  const e = BigInt(elapsed);
  const gap =
    (BigInt(spentBeforeToday) + BigInt(spentToday)) * BigInt(totalDays) -
    BigInt(flexibleFund) * e;
  if (gap <= 0n) return null;
  const x = ceilDiv(gap, e);
  const y = ceilDiv(x, BigInt(daysLeft));
  return {
    ruleCode: AdviceRuleCode.R03,
    message: `Dengan laju sekarang tabungan kurang ${formatRupiah(Number(x))}. Kurangi ${formatRupiah(Number(y))} per hari.`,
    amount: Number(x),
  };
}

// ── R04 ──────────────────────────────────────────────────────────────────────

/**
 * Aturan berulang `expense` berkategori tetap (pemanggil yang menyaring), termasuk yang dijeda:
 * kemunculan yang sudah dijalankan worker tetap tercatat walau aturannya dijeda sesudahnya.
 * Arti kolom sesuai `RecurringService.runRule`: `lastRunOn` = kemunculan terakhir yang diproses
 * worker, `lastError` = `null` bila transaksinya dibuat (`created`/`duplicate`), kode error bila
 * ditolak (transaksi TIDAK dibuat); `nextRunOn` = kemunculan berikutnya yang belum diproses.
 */
export interface RecurringBill extends Schedule {
  name: string;
  categoryId: string | null;
  amount: number;
  nextRunOn: LocalDate | null;
  lastRunOn: LocalDate | null;
  lastError: string | null;
  pausedAt: Date | null;
}

/** Butir `budget_fixed_items` ber-`dueDay`. */
export interface FixedItemBill {
  name: string;
  categoryId: string | null;
  amount: number;
  dueDay: number;
}

interface DueBill {
  name: string;
  categoryId: string | null;
  amount: number;
  dueOn: LocalDate;
}

/** Kemunculan aturan berulang di jendela R04. */
interface RecurringDue extends DueBill {
  /** Belum diproses worker: dijumlahkan walau tanpa pasangan butir tetap. */
  upcoming: boolean;
  /** Sudah diproses dan transaksinya dibuat: tagihan sudah tercatat, tidak disiapkan lagi. */
  recorded: boolean;
}

const normalizeName = (name: string): string =>
  name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Tagihan jatuh tempo `today` … `today + 5` (D-22: hanya pengingat, B_h tidak diturunkan).
 * Aturan berulang tidak dijeda: kemunculan berikutnya yang belum diproses, ≥ max(today,
 * nextRunOn, lastRunOn + 1). Butir tetap: `dueDay` bulan ini (dijepit ke akhir bulan) bila belum
 * lewat, selain itu bulan depan. Butir tetap dipasangkan satu-lawan-satu dengan kemunculan
 * berulang pada tanggal yang sama bila namanya sama (ternormalisasi) atau kategori dan nominalnya
 * sama; pasangan dihitung sekali dengan nominal terbesar. Kemunculan `lastRunOn` (≥ today, yaitu
 * hari ini) ikut dipasangkan: bila transaksinya sudah dibuat (`lastError = null`) pasangannya tidak
 * dijumlahkan (sudah tercatat); bila ditolak, pasangannya tetap dihitung sekali. Kemunculan yang
 * sudah diproses tanpa pasangan tidak dijumlahkan (bukan "kemunculan berikutnya").
 */
export function ruleR04(input: {
  today: LocalDate;
  recurring: readonly RecurringBill[];
  fixedItems: readonly FixedItemBill[];
}): AdviceCandidate | null {
  const { today } = input;
  const inWindow = (bill: DueBill) =>
    daysBetween(today, bill.dueOn) <= R04_WITHIN_DAYS;

  const recurring = input.recurring
    .flatMap((rule): RecurringDue[] => {
      const occurrences: RecurringDue[] = [];
      if (rule.lastRunOn !== null && rule.lastRunOn >= today) {
        occurrences.push({
          ...rule,
          dueOn: rule.lastRunOn,
          upcoming: false,
          recorded: rule.lastError === null,
        });
      }
      if (rule.pausedAt === null) {
        // Kemunculan ≤ lastRunOn sudah diproses worker; nextRunOn selalu setelahnya.
        let from = today;
        if (rule.nextRunOn !== null && rule.nextRunOn > from) {
          from = rule.nextRunOn;
        }
        if (rule.lastRunOn !== null && rule.lastRunOn >= from) {
          from = addDays(rule.lastRunOn, 1);
        }
        occurrences.push({
          ...rule,
          dueOn: firstOccurrenceOnOrAfter(rule, from),
          upcoming: true,
          recorded: false,
        });
      }
      return occurrences;
    })
    .filter(inWindow)
    .sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : 0));
  const fixed = input.fixedItems
    .map((item): DueBill => ({
      ...item,
      dueOn: firstOccurrenceOnOrAfter(
        {
          frequency: RecurringFrequency.MONTHLY,
          dayOfWeek: null,
          dayOfMonth: item.dueDay,
        },
        today,
      ),
    }))
    .filter(inWindow);
  if (recurring.length === 0 && fixed.length === 0) return null;

  const matched = new Set<number>();
  let total = 0n;
  /** Butir tetap yang tidak menemukan pasangan berulang pada tanggal sama yang memenuhi `same`. */
  const pairUp = (
    items: readonly DueBill[],
    same: (bill: DueBill, item: DueBill) => boolean,
  ): DueBill[] =>
    items.filter((item) => {
      const index = recurring.findIndex(
        (bill, i) =>
          !matched.has(i) && bill.dueOn === item.dueOn && same(bill, item),
      );
      if (index === -1) return true;
      matched.add(index);
      const bill = recurring[index];
      if (!bill.recorded) total += BigInt(Math.max(item.amount, bill.amount));
      return false;
    });
  // Pasangan nama sama didahulukan, baru kategori + nominal, supaya pencocokan longgar tidak
  // "mencuri" pasangan yang lebih tepat.
  const unpaired = pairUp(
    pairUp(fixed, (a, b) => normalizeName(a.name) === normalizeName(b.name)),
    (a, b) =>
      a.categoryId !== null &&
      a.categoryId === b.categoryId &&
      a.amount === b.amount,
  );
  for (const item of unpaired) total += BigInt(item.amount);
  recurring.forEach((bill, i) => {
    if (bill.upcoming && !matched.has(i)) total += BigInt(bill.amount);
  });
  // Semua tagihan di jendela sudah tercatat: tidak ada yang perlu disiapkan.
  if (total === 0n) return null;

  const x = Number(total);
  return {
    ruleCode: AdviceRuleCode.R04,
    message: `Siapkan ${formatRupiah(x)} untuk tagihan ${R04_WITHIN_DAYS} hari ke depan.`,
    amount: x,
  };
}

// ── R05 ──────────────────────────────────────────────────────────────────────

export interface Envelope {
  name: string;
  /** Jatah periode berjalan. */
  allocation: number;
  /** Belanja kategori periode berjalan s/d hari ini. */
  used: number;
}

/**
 * R05: amplop dengan `used > 0` dan `used ≥ jatah`. Bila beberapa: kelebihan (`used − jatah`)
 * terbesar, seri: nama. `amount = used`.
 */
export function ruleR05(input: {
  envelopes: readonly Envelope[];
}): AdviceCandidate | null {
  const empty = input.envelopes
    .filter(({ used, allocation }) => used > 0 && used >= allocation)
    .sort(
      (a, b) => b.used - b.allocation - (a.used - a.allocation) || byName(a, b),
    );
  if (empty.length === 0) return null;
  const { name, used, allocation } = empty[0];
  return {
    ruleCode: AdviceRuleCode.R05,
    message: fitName(
      (category) =>
        `Amplop ${category} sudah habis: terpakai ${formatRupiah(used)} dari jatah ${formatRupiah(allocation)}. Pindahkan jatah atau tahan pengeluaran kategori ini.`,
      name,
    ),
    amount: used,
  };
}

// ── Pemilih ──────────────────────────────────────────────────────────────────

/**
 * Saran yang dibuat sekarang: kandidat yang memenuhi, aturan yang tidak sedang jeda (`recent`:
 * kode dengan `shownOn ≥ hari ini − 2`, termasuk hari ini), urut prioritas, maks
 * `2 − shownToday`.
 */
export function selectAdvice(input: {
  candidates: readonly (AdviceCandidate | null)[];
  recent: ReadonlySet<AdviceRuleCode>;
  shownToday: number;
}): AdviceCandidate[] {
  const quota = ADVICE_MAX_PER_DAY - input.shownToday;
  if (quota <= 0) return [];
  return input.candidates
    .filter(
      (candidate): candidate is AdviceCandidate =>
        candidate !== null && !input.recent.has(candidate.ruleCode),
    )
    .sort(
      (a, b) =>
        ADVICE_PRIORITY.indexOf(a.ruleCode) -
        ADVICE_PRIORITY.indexOf(b.ruleCode),
    )
    .slice(0, quota);
}

/** Tanggal awal jendela jeda: aturan dengan `shownOn ≥` nilai ini dilewati. */
export function cooldownFrom(today: LocalDate): LocalDate {
  return addDays(today, 1 - ADVICE_COOLDOWN_DAYS);
}
