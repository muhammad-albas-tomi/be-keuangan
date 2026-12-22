import {
  estimateSavingsDate,
  MAX_ESTIMATE_PERIODS,
  savingsProgressPercent,
  spendingCapProgressPercent,
} from './goal-progress';

describe('kemajuan target (F03-4)', () => {
  it('tabungan: dibulatkan ke bawah dan dijepit 100', () => {
    expect(savingsProgressPercent(0, 12_000_000)).toBe(0);
    expect(savingsProgressPercent(1_199_999, 12_000_000)).toBe(9);
    expect(savingsProgressPercent(12_000_000, 12_000_000)).toBe(100);
    expect(savingsProgressPercent(13_000_000, 12_000_000)).toBe(100);
  });

  it('batas belanja: boleh melebihi 100 (A-27)', () => {
    expect(spendingCapProgressPercent(0, 800_000)).toBe(0);
    expect(spendingCapProgressPercent(1_000_000, 800_000)).toBe(125);
    expect(spendingCapProgressPercent(799_999, 800_000)).toBe(99);
  });

  it('nominal mendekati MAX_SAFE_INTEGER tidak kehilangan presisi', () => {
    const max = Number.MAX_SAFE_INTEGER;
    expect(savingsProgressPercent(max - 1, max)).toBe(99);
    expect(spendingCapProgressPercent(max, max)).toBe(100);
  });
});

describe('estimateSavingsDate (A-19)', () => {
  const base = {
    targetAmount: 12_000_000,
    savedAmount: 1_000_000,
    startSavedAmount: 0,
    createdOn: '2027-01-10',
    today: '2027-03-15',
    periodStartDay: 1,
  };

  it('laju = setoran / periode penuh yang berakhir; periode ke-1 = periode berjalan', () => {
    // Periode penuh: Februari saja (Januari tempat dibuat tidak penuh) → 1 juta/periode.
    // Sisa 11 juta → 11 periode mulai Maret → berakhir akhir Januari 2028.
    expect(estimateSavingsDate(base)).toBe('2028-01-31');
  });

  it('dua periode penuh membagi laju: 1 juta selama 2 periode = 500 ribu/periode', () => {
    // Dibuat 1 Januari: Januari dan Februari penuh → sisa 11 juta / 500 ribu = 22 periode.
    expect(estimateSavingsDate({ ...base, createdOn: '2027-01-01' })).toBe(
      '2028-12-31',
    );
  });

  it('dibuat tepat di awal periode: periode itu langsung penuh', () => {
    // Februari penuh (dibuat 2027-02-01) → 1 periode, sama dengan dibuat pertengahan Januari.
    expect(estimateSavingsDate({ ...base, createdOn: '2027-02-01' })).toBe(
      '2028-01-31',
    );
  });

  it('pembulatan ke atas: sisa 11 juta + 1 dengan laju 1 juta → 12 periode', () => {
    expect(estimateSavingsDate({ ...base, targetAmount: 12_000_001 })).toBe(
      '2028-02-29',
    );
  });

  it('belum ada periode penuh → null', () => {
    expect(
      estimateSavingsDate({ ...base, createdOn: '2027-02-10' }),
    ).toBeNull();
    expect(
      estimateSavingsDate({ ...base, createdOn: '2027-03-01' }),
    ).toBeNull();
    expect(
      estimateSavingsDate({ ...base, createdOn: '2027-03-15' }),
    ).toBeNull();
  });

  it('tanpa setoran sejak dibuat (atau dikoreksi turun) → null', () => {
    expect(estimateSavingsDate({ ...base, savedAmount: 0 })).toBeNull();
    expect(
      estimateSavingsDate({ ...base, startSavedAmount: 1_000_000 }),
    ).toBeNull();
  });

  it('setoran awal tidak dihitung sebagai laju', () => {
    // 3 juta saat dibuat, kini 4 juta: setoran 1 juta, sisa 8 juta → 8 periode.
    expect(
      estimateSavingsDate({
        ...base,
        savedAmount: 4_000_000,
        startSavedAmount: 3_000_000,
      }),
    ).toBe('2027-10-31');
  });

  it('sudah tercapai → hari ini, walau belum ada periode penuh', () => {
    expect(
      estimateSavingsDate({
        ...base,
        savedAmount: 12_000_000,
        createdOn: '2027-03-15',
      }),
    ).toBe('2027-03-15');
  });

  it('terlalu jauh (> 1200 periode) → null', () => {
    expect(
      estimateSavingsDate({
        ...base,
        targetAmount: 1_000_000 * (MAX_ESTIMATE_PERIODS + 2),
      }),
    ).toBeNull();
    expect(
      estimateSavingsDate({
        ...base,
        targetAmount: 1_000_000 * MAX_ESTIMATE_PERIODS,
        savedAmount: 1_000_000,
      }),
    ).not.toBeNull();
  });

  it('mengikuti periodStartDay pengguna', () => {
    // Hari mulai 25: dibuat 2027-01-10 (periode 25 Des–24 Jan), penuh: 25 Jan–24 Feb dan
    // 25 Feb–24 Mar belum berakhir pada 15 Mar → 1 periode penuh; periode berjalan 25 Feb–24 Mar.
    // 11 periode dari periode berjalan → berakhir 24 Jan 2028.
    expect(estimateSavingsDate({ ...base, periodStartDay: 25 })).toBe(
      '2028-01-24',
    );
  });
});
