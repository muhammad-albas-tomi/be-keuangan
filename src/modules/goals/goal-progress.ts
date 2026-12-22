import {
  periodAfter,
  periodFor,
  type LocalDate,
} from 'src/shared/budget-engine/budget-engine';

/** Batas perkiraan: lebih dari 100 tahun (1200 periode) dianggap "belum cukup data". */
export const MAX_ESTIMATE_PERIODS = 1200;

/** `floor(part · 100 / whole)` tanpa kehilangan presisi untuk nominal sampai MAX_SAFE_INTEGER. */
function percentOf(part: number, whole: number): number {
  return Number((BigInt(part) * 100n) / BigInt(whole));
}

/** Kemajuan target tabungan (F03-4): `min(100, floor(saved·100/target))`. */
export function savingsProgressPercent(
  savedAmount: number,
  targetAmount: number,
): number {
  return Math.min(100, percentOf(savedAmount, targetAmount));
}

/**
 * Kemajuan batas belanja (A-27): `floor(U periode · 100 / C)`. Boleh lebih dari 100 (batas
 * terlampaui).
 */
export function spendingCapProgressPercent(spent: number, cap: number): number {
  return percentOf(spent, cap);
}

interface EstimateInput {
  targetAmount: number;
  savedAmount: number;
  /** `savedAmount` saat target dibuat. */
  startSavedAmount: number;
  /** Tanggal lokal target dibuat. */
  createdOn: LocalDate;
  today: LocalDate;
  periodStartDay: number;
}

/**
 * Perkiraan tanggal target tabungan tercapai (A-19, F03-4):
 * - laju = setoran (`saved − startSaved`) dibagi jumlah periode **penuh** yang sudah berakhir sejak
 *   target dibuat. Periode tempat target dibuat tidak penuh kecuali dibuat tepat di hari pertamanya;
 *   periode berjalan juga belum penuh;
 * - perkiraan = akhir periode ke-`ceil(sisa / laju)`, periode ke-1 = periode berjalan, dihitung
 *   dengan `periodAfter`;
 * - belum ada periode penuh, belum ada setoran, atau lebih dari `MAX_ESTIMATE_PERIODS` → `null`;
 * - sudah tercapai (`saved ≥ target`) → `today`.
 */
export function estimateSavingsDate(input: EstimateInput): LocalDate | null {
  const { targetAmount, savedAmount, startSavedAmount, today, periodStartDay } =
    input;

  const remaining = targetAmount - savedAmount;
  if (remaining <= 0) return today;

  const deposited = savedAmount - startSavedAmount;
  if (deposited <= 0) return null;

  const createdIn = periodFor({ today: input.createdOn, periodStartDay });
  let period =
    input.createdOn === createdIn.start
      ? createdIn
      : periodAfter({ previousEnd: createdIn.end, periodStartDay });

  let fullPeriods = 0;
  while (period.end < today) {
    fullPeriods += 1;
    period = periodAfter({ previousEnd: period.end, periodStartDay });
  }
  if (fullPeriods < 1) return null;

  // ceil(remaining / (deposited / fullPeriods)) dalam bigint.
  const rate = BigInt(deposited);
  const needed = (BigInt(remaining) * BigInt(fullPeriods) + rate - 1n) / rate;
  if (needed > BigInt(MAX_ESTIMATE_PERIODS)) return null;

  // `period` kini periode berjalan (periode ke-1).
  let end = period.end;
  for (let n = 1; n < Number(needed); n += 1) {
    end = periodAfter({ previousEnd: end, periodStartDay }).end;
  }
  return end;
}
