import { NotificationKind } from '../enums/notification-kind.enum';
import {
  inBillReminderWindow,
  inSummaryWindow,
  limitState,
} from './dispatch-rules';
import {
  billsPayload,
  formatRupiah,
  limitPayload,
  summaryPayload,
} from './notification-messages';

describe('limitState', () => {
  it.each([
    [79_999, 100_000, { near: false, over: false }],
    [80_000, 100_000, { near: true, over: false }],
    [100_000, 100_000, { near: true, over: false }],
    [100_001, 100_000, { near: true, over: true }],
    // 5·s ≥ 4·limit tanpa pembulatan: 4 dari 5 tepat, 3 dari 5 tidak.
    [4, 5, { near: true, over: false }],
    [3, 5, { near: false, over: false }],
    [0, 0, { near: false, over: false }],
    [1, 0, { near: false, over: true }],
  ])('s=%d limit=%d', (spent, limit, expected) => {
    expect(limitState(spent, limit)).toEqual(expected);
  });
});

describe('jendela waktu', () => {
  it.each([
    [19, 20, false],
    [20, 20, true],
    [22, 20, true],
    [23, 20, false],
    [23, 23, true],
    [0, 23, false],
    [1, 22, false],
    [0, 0, true],
    [2, 0, true],
    [3, 0, false],
  ])('ringkasan jam %d, summaryHour %d → %s', (hour, summaryHour, expected) => {
    expect(inSummaryWindow(hour, summaryHour)).toBe(expected);
  });

  it.each([
    [7, false],
    [8, true],
    [11, true],
    [12, false],
  ])('tagihan jam %d → %s', (hour, expected) => {
    expect(inBillReminderWindow(hour)).toBe(expected);
  });
});

describe('muatan notifikasi', () => {
  it.each([
    [0, 'Rp 0'],
    [500, 'Rp 500'],
    [12_500, 'Rp 12.500'],
    [1_234_567, 'Rp 1.234.567'],
  ])('formatRupiah(%d) = %s', (amount, text) => {
    expect(formatRupiah(amount)).toBe(text);
  });

  it('peringatan 80% dan 100% berbagi tag per tanggal', () => {
    expect(
      limitPayload(NotificationKind.LIMIT_80, '2027-01-01', 80_000, 100_000),
    ).toEqual({
      kind: 'limit80',
      title: expect.any(String) as unknown,
      body: 'Pemakaian hari ini sudah 80% dari batas (Rp 80.000 dari Rp 100.000)',
      url: '/',
      tag: 'limit-2027-01-01',
    });
    expect(
      limitPayload(NotificationKind.LIMIT_100, '2027-01-01', 125_000, 100_000),
    ).toMatchObject({
      kind: 'limit100',
      body: 'Batas hari ini terlewati (Rp 125.000 dari Rp 100.000)',
      tag: 'limit-2027-01-01',
    });
  });

  it('ringkasan: sisa (termasuk tepat batas) atau terlewat', () => {
    expect(summaryPayload('2027-01-01', 30_000, 100_000)).toMatchObject({
      kind: 'dailySummary',
      body: 'Hari ini terpakai Rp 30.000 dari batas Rp 100.000. Sisa Rp 70.000',
      url: '/',
      tag: 'summary-2027-01-01',
    });
    expect(summaryPayload('2027-01-01', 100_000, 100_000).body).toBe(
      'Hari ini terpakai Rp 100.000 dari batas Rp 100.000. Sisa Rp 0',
    );
    expect(summaryPayload('2027-01-01', 120_000, 100_000).body).toBe(
      'Hari ini terpakai Rp 120.000 dari batas Rp 100.000. Terlewat Rp 20.000',
    );
  });

  const bill = (name: string, amount: number, daysUntil: number) => ({
    name,
    amount,
    daysUntil,
  });

  it('tagihan: maks 3 butir disebut, sisanya dirangkum', () => {
    expect(billsPayload('2027-01-01', [bill('Listrik', 350_000, 0)])).toEqual({
      kind: 'billReminder',
      title: expect.any(String) as unknown,
      body: 'Tagihan jatuh tempo: Listrik Rp 350.000 (hari ini)',
      url: '/recurring',
      tag: 'bills-2027-01-01',
    });
    const five = [
      bill('Listrik', 350_000, 0),
      bill('Internet', 300_000, 1),
      bill('Air', 100_000, 2),
      bill('Kos', 1_500_000, 2),
      bill('Pulsa', 50_000, 2),
    ];
    expect(billsPayload('2027-01-01', five.slice(0, 3)).body).toBe(
      'Tagihan jatuh tempo: Listrik Rp 350.000 (hari ini), Internet Rp 300.000 (besok), Air Rp 100.000 (2 hari lagi)',
    );
    expect(billsPayload('2027-01-01', five.slice(0, 4)).body).toBe(
      'Tagihan jatuh tempo: Listrik Rp 350.000 (hari ini), Internet Rp 300.000 (besok), Air Rp 100.000 (2 hari lagi) dan 1 tagihan lainnya',
    );
    expect(billsPayload('2027-01-01', five).body).toMatch(
      / dan 2 tagihan lainnya$/,
    );
  });
});
