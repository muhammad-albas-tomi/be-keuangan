import { zonedIsoFormatter } from './zoned-iso';

describe('zonedIsoFormatter', () => {
  it.each([
    [
      'Asia/Jakarta',
      '2026-12-22T02:15:00.000Z',
      '2026-12-22T09:15:00.000+07:00',
    ],
    [
      'Asia/Jayapura',
      '2026-12-21T20:30:00.000Z',
      '2026-12-22T05:30:00.000+09:00',
    ],
    [
      'Asia/Kolkata',
      '2026-12-21T18:40:00.000Z',
      '2026-12-22T00:10:00.000+05:30',
    ],
    [
      'Asia/Kathmandu',
      '2026-12-22T00:00:00.000Z',
      '2026-12-22T05:45:00.000+05:45',
    ],
    ['UTC', '2026-12-22T02:15:00.123Z', '2026-12-22T02:15:00.123+00:00'],
    // DST: offset mengikuti instan, bukan musim saat ini.
    [
      'America/New_York',
      '2026-12-22T02:15:00.000Z',
      '2026-12-21T21:15:00.000-05:00',
    ],
    [
      'America/New_York',
      '2026-07-01T02:15:00.000Z',
      '2026-06-30T22:15:00.000-04:00',
    ],
    [
      'America/New_York',
      '2026-03-08T06:59:59.999Z',
      '2026-03-08T01:59:59.999-05:00',
    ],
    [
      'America/New_York',
      '2026-03-08T07:00:00.000Z',
      '2026-03-08T03:00:00.000-04:00',
    ],
    [
      'Australia/Lord_Howe',
      '2026-12-22T00:00:00.000Z',
      '2026-12-22T11:00:00.000+11:00',
    ],
    [
      'Australia/Lord_Howe',
      '2026-07-01T00:00:00.000Z',
      '2026-07-01T10:30:00.000+10:30',
    ],
    // Sebelum epoch: milidetik tetap benar untuk instan negatif.
    [
      'Asia/Jakarta',
      '1969-12-31T23:59:59.250Z',
      '1970-01-01T06:59:59.250+07:00',
    ],
  ])('%s: %s → %s (instan sama)', (timeZone, input, expected) => {
    const formatted = zonedIsoFormatter(timeZone)(new Date(input));

    expect(formatted).toBe(expected);
    expect(Date.parse(formatted)).toBe(Date.parse(input));
  });

  it('satu formatter dipakai ulang untuk banyak instan', () => {
    const format = zonedIsoFormatter('Asia/Jakarta');

    expect(format(new Date('2026-12-21T17:00:00Z'))).toBe(
      '2026-12-22T00:00:00.000+07:00',
    );
    expect(format(new Date('2026-12-21T16:59:59Z'))).toBe(
      '2026-12-21T23:59:59.000+07:00',
    );
  });

  it('zona yang tidak bisa diparse → UTC `Z`', () => {
    const instant = new Date('2026-12-22T02:15:00.000Z');

    expect(zonedIsoFormatter('Bukan/Zona')(instant)).toBe(
      '2026-12-22T02:15:00.000Z',
    );
  });

  it('offset bersejarah berdetik (LMT) tidak bisa ditulis ±HH:MM → UTC `Z`, instan tidak bergeser', () => {
    const instant = new Date('1900-01-01T00:00:00.000Z');

    expect(zonedIsoFormatter('Asia/Jakarta')(instant)).toBe(
      '1900-01-01T00:00:00.000Z',
    );
  });
});
