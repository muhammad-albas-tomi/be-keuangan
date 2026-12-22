import { RecurringFrequency } from './enums/recurring-frequency.enum';
import {
  addDays,
  daysBetween,
  firstOccurrenceOnOrAfter,
  isoDayOfWeek,
  nextOccurrenceAfter,
  Schedule,
} from './schedule';

const daily: Schedule = {
  frequency: RecurringFrequency.DAILY,
  dayOfWeek: null,
  dayOfMonth: null,
};
const weekly = (dayOfWeek: number): Schedule => ({
  frequency: RecurringFrequency.WEEKLY,
  dayOfWeek,
  dayOfMonth: null,
});
const monthly = (dayOfMonth: number): Schedule => ({
  frequency: RecurringFrequency.MONTHLY,
  dayOfWeek: null,
  dayOfMonth,
});

/** Kemunculan berurutan mulai kemunculan pertama ≥ `from`. */
const occurrences = (schedule: Schedule, from: string, count: number) => {
  const dates = [firstOccurrenceOnOrAfter(schedule, from)];
  while (dates.length < count) {
    dates.push(nextOccurrenceAfter(schedule, dates[dates.length - 1]));
  }
  return dates;
};

describe('schedule (F08-1, F08-5)', () => {
  describe('aritmetika LocalDate', () => {
    it.each([
      ['2027-01-31', 1, '2027-02-01'],
      ['2027-02-28', 1, '2027-03-01'],
      ['2028-02-28', 1, '2028-02-29'],
      ['2028-02-29', 1, '2028-03-01'],
      ['2026-12-31', 1, '2027-01-01'],
      ['2027-01-01', -1, '2026-12-31'],
      ['2027-03-01', -31, '2027-01-29'],
      ['2100-02-28', 1, '2100-03-01'],
      ['2000-02-28', 1, '2000-02-29'],
      ['1970-01-01', -1, '1969-12-31'],
    ])('%s + %i = %s', (date, days, expected) => {
      expect(addDays(date, days)).toBe(expected);
    });

    it('daysBetween lintas tahun dan kabisat', () => {
      expect(daysBetween('2026-12-22', '2027-01-01')).toBe(10);
      expect(daysBetween('2028-01-01', '2029-01-01')).toBe(366);
      expect(daysBetween('2027-01-01', '2026-12-22')).toBe(-10);
    });

    it('isoDayOfWeek: 1 = Senin … 7 = Minggu', () => {
      // 2027-01-04 = Senin.
      expect(
        [0, 1, 2, 3, 4, 5, 6].map((n) =>
          isoDayOfWeek(addDays('2027-01-04', n)),
        ),
      ).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(isoDayOfWeek('1970-01-01')).toBe(4);
      expect(isoDayOfWeek('2028-02-29')).toBe(2);
    });

    it('tanggal tidak valid ditolak', () => {
      expect(() => addDays('2027-02-29', 1)).toThrow(RangeError);
      expect(() => addDays('2027-13-01', 1)).toThrow(RangeError);
      expect(() => addDays('27-01-01', 1)).toThrow(RangeError);
    });
  });

  describe('daily', () => {
    it('tepat hari itu, lalu setiap hari lintas bulan dan tahun', () => {
      expect(occurrences(daily, '2026-12-30', 4)).toEqual([
        '2026-12-30',
        '2026-12-31',
        '2027-01-01',
        '2027-01-02',
      ]);
    });
  });

  describe('weekly', () => {
    // Mulai Rabu 2027-01-06: dayOfWeek 3 (Rabu) = hari itu, sisanya maju ≤ 6 hari.
    it.each([
      [1, '2027-01-11'],
      [2, '2027-01-12'],
      [3, '2027-01-06'],
      [4, '2027-01-07'],
      [5, '2027-01-08'],
      [6, '2027-01-09'],
      [7, '2027-01-10'],
    ])('dayOfWeek %i dari Rabu 2027-01-06 → %s', (day, expected) => {
      const first = firstOccurrenceOnOrAfter(weekly(day), '2027-01-06');
      expect(first).toBe(expected);
      expect(isoDayOfWeek(first)).toBe(day);
      expect(nextOccurrenceAfter(weekly(day), first)).toBe(addDays(first, 7));
    });

    it('lintas tahun', () => {
      // 2026-12-28 = Senin.
      expect(occurrences(weekly(5), '2026-12-28', 3)).toEqual([
        '2027-01-01',
        '2027-01-08',
        '2027-01-15',
      ]);
    });
  });

  describe('monthly', () => {
    it('tanggal 31: Januari 31, Februari 28 (bukan kabisat), Maret 31, April 30', () => {
      expect(occurrences(monthly(31), '2027-01-31', 4)).toEqual([
        '2027-01-31',
        '2027-02-28',
        '2027-03-31',
        '2027-04-30',
      ]);
    });

    it('tanggal 29: 29 Februari kabisat → 29 Maret; bukan kabisat → 28 Februari', () => {
      expect(occurrences(monthly(29), '2028-02-01', 2)).toEqual([
        '2028-02-29',
        '2028-03-29',
      ]);
      expect(occurrences(monthly(29), '2027-02-01', 2)).toEqual([
        '2027-02-28',
        '2027-03-29',
      ]);
    });

    it('tanggal 30 dan 31 pada Februari kabisat → 29 Februari, lalu kembali ke tanggalnya', () => {
      expect(occurrences(monthly(30), '2028-02-01', 2)).toEqual([
        '2028-02-29',
        '2028-03-30',
      ]);
      expect(occurrences(monthly(31), '2028-02-01', 2)).toEqual([
        '2028-02-29',
        '2028-03-31',
      ]);
    });

    it('kemunculan berikutnya tidak "terjebak" pada tanggal yang dijepit', () => {
      // 28 Feb dijepit dari 31; berikutnya 31 Mar (bukan 28 Mar).
      expect(nextOccurrenceAfter(monthly(31), '2027-02-28')).toBe('2027-03-31');
      // 29 Feb kabisat dijepit dari 31; berikutnya 31 Mar.
      expect(nextOccurrenceAfter(monthly(31), '2028-02-29')).toBe('2028-03-31');
    });

    it('tanggal 1: tepat hari itu, dan dari hari kedua maju ke bulan berikutnya', () => {
      expect(firstOccurrenceOnOrAfter(monthly(1), '2027-03-01')).toBe(
        '2027-03-01',
      );
      expect(firstOccurrenceOnOrAfter(monthly(1), '2027-03-02')).toBe(
        '2027-04-01',
      );
    });

    it('batas: tepat pada hari jatuh tempo = hari itu; sehari sesudahnya = bulan depan', () => {
      expect(firstOccurrenceOnOrAfter(monthly(15), '2027-05-15')).toBe(
        '2027-05-15',
      );
      expect(firstOccurrenceOnOrAfter(monthly(15), '2027-05-16')).toBe(
        '2027-06-15',
      );
      expect(firstOccurrenceOnOrAfter(monthly(15), '2027-05-14')).toBe(
        '2027-05-15',
      );
    });

    it('lintas tahun dari Desember', () => {
      expect(occurrences(monthly(31), '2026-12-31', 3)).toEqual([
        '2026-12-31',
        '2027-01-31',
        '2027-02-28',
      ]);
      expect(firstOccurrenceOnOrAfter(monthly(10), '2026-12-11')).toBe(
        '2027-01-10',
      );
    });

    it('tahun kelipatan 100 bukan kabisat, kelipatan 400 kabisat', () => {
      expect(firstOccurrenceOnOrAfter(monthly(31), '2100-02-01')).toBe(
        '2100-02-28',
      );
      expect(firstOccurrenceOnOrAfter(monthly(31), '2000-02-01')).toBe(
        '2000-02-29',
      );
    });
  });

  it('field jadwal yang hilang atau di luar rentang ditolak (bukan tanggal acak)', () => {
    expect(() =>
      firstOccurrenceOnOrAfter({ ...weekly(1), dayOfWeek: null }, '2027-01-01'),
    ).toThrow(RangeError);
    expect(() => firstOccurrenceOnOrAfter(monthly(32), '2027-01-01')).toThrow(
      RangeError,
    );
  });
});
