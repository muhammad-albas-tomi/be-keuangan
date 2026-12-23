import { RecurringFrequency } from '../recurring/enums/recurring-frequency.enum';
import { ADVICE_MESSAGE_MAX_LENGTH } from './entities/advice-log.entity';
import { AdviceRuleCode } from './enums/advice-rule-code.enum';
import {
  AdviceCandidate,
  cooldownFrom,
  FixedItemBill,
  formatRupiah,
  RecurringBill,
  ruleR01,
  ruleR02,
  ruleR03,
  ruleR04,
  ruleR05,
  selectAdvice,
} from './rules';

describe('formatRupiah', () => {
  it('memakai titik sebagai pemisah ribuan', () => {
    expect(formatRupiah(0)).toBe('Rp 0');
    expect(formatRupiah(999)).toBe('Rp 999');
    expect(formatRupiah(12_500)).toBe('Rp 12.500');
    expect(formatRupiah(1_000_000)).toBe('Rp 1.000.000');
  });
});

describe('R01 kategori terboros setelah 3 hari merah', () => {
  const r01 = (
    categories: { name: string; recent: number; previous: number }[],
    redStreak = true,
  ) => ruleR01({ redStreak, categories });

  it('kenaikan tepat 1% memenuhi; X dibulatkan ke bawah, Y = belanja 7 hari sebelumnya', () => {
    expect(
      r01([{ name: 'makan', recent: 101_000, previous: 100_000 }]),
    ).toEqual({
      ruleCode: AdviceRuleCode.R01,
      message:
        'Pengeluaran makan naik 1% minggu ini. Batasi sekitar Rp 100.000 sampai akhir pekan.',
      amount: 100_000,
    });
    expect(
      r01([{ name: 'makan', recent: 130_000, previous: 120_000 }])?.message,
    ).toBe(
      'Pengeluaran makan naik 8% minggu ini. Batasi sekitar Rp 120.000 sampai akhir pekan.',
    );
  });

  it('kenaikan di bawah 1% (dibulatkan ke 0) atau turun dilewati', () => {
    expect(r01([{ name: 'makan', recent: 100_999, previous: 100_000 }])).toBe(
      null,
    );
    expect(r01([{ name: 'makan', recent: 90_000, previous: 100_000 }])).toBe(
      null,
    );
  });

  it('tanpa 3 hari merah tidak muncul', () => {
    expect(
      r01([{ name: 'makan', recent: 200_000, previous: 100_000 }], false),
    ).toBe(null);
  });

  it('kategori terboros dengan pembanding 0 dilewati (tidak pindah ke kategori lain)', () => {
    expect(
      r01([
        { name: 'hiburan', recent: 300_000, previous: 0 },
        { name: 'makan', recent: 200_000, previous: 100_000 },
      ]),
    ).toBe(null);
  });

  it('kategori dengan belanja 7 hari terakhir terbesar; seri: nama', () => {
    expect(
      r01([
        { name: 'transport', recent: 200_000, previous: 100_000 },
        { name: 'makan', recent: 200_000, previous: 50_000 },
        { name: 'hiburan', recent: 150_000, previous: 10_000 },
      ]),
    ).toMatchObject({
      message:
        'Pengeluaran makan naik 300% minggu ini. Batasi sekitar Rp 50.000 sampai akhir pekan.',
      amount: 50_000,
    });
  });

  it('nama kategori dipotong supaya pesan ≤ 300 karakter', () => {
    const result = r01([
      { name: 'x'.repeat(400), recent: 200_000, previous: 100_000 },
    ]);
    expect([...result!.message]).toHaveLength(ADVICE_MESSAGE_MAX_LENGTH);
    expect(result!.message).toMatch(
      /^Pengeluaran x+… naik 100% minggu ini\. Batasi sekitar Rp 100\.000 sampai akhir pekan\.$/,
    );
  });
});

describe('R02 sisa batas sore hari', () => {
  const base = { localMinute: 18 * 60, limit: 100_000, spentToday: 49_999 };

  it('tepat 18:00 dan s·2 tepat di bawah limit memenuhi', () => {
    expect(ruleR02(base)).toEqual({
      ruleCode: AdviceRuleCode.R02,
      message: 'Sisa Rp 50.001 hari ini bisa ditabung atau dibawa ke besok.',
      amount: 50_001,
    });
  });

  it('17:59, s·2 = limit, atau limit 0 tidak memenuhi', () => {
    expect(ruleR02({ ...base, localMinute: 18 * 60 - 1 })).toBe(null);
    expect(ruleR02({ ...base, spentToday: 50_000 })).toBe(null);
    expect(ruleR02({ ...base, limit: 0, spentToday: 0 })).toBe(null);
  });
});

describe('R03 proyeksi melebihi F', () => {
  /** Periode 30 hari, hari ke-3 (daysLeft 28), F 3.000.000: P = F tepat pada U_prev + s = 300.000. */
  const base = {
    flexibleFund: 3_000_000,
    spentBeforeToday: 200_000,
    spentToday: 100_000,
    totalDays: 30,
    daysLeft: 28,
  };

  it('P tepat sama dengan F tidak memenuhi; Rp 1 di atasnya memenuhi dengan X dan Y dibulatkan ke atas', () => {
    expect(ruleR03(base)).toBe(null);
    // P − F = (300.001 · 30 − 3.000.000 · 3) / 3 = 30 / 3 = 10; Y = ⌈10 / 28⌉ = 1.
    expect(ruleR03({ ...base, spentToday: 100_001 })).toEqual({
      ruleCode: AdviceRuleCode.R03,
      message:
        'Dengan laju sekarang tabungan kurang Rp 10. Kurangi Rp 1 per hari.',
      amount: 10,
    });
  });

  it('pembulatan ke atas pada X dan Y', () => {
    // (400.000 · 31 − 3.000.000 · 3) / 3 = 1.133.333,3 → 1.133.334; / 29 → 39.080,5 → 39.081.
    expect(
      ruleR03({
        flexibleFund: 3_000_000,
        spentBeforeToday: 400_000,
        spentToday: 0,
        totalDays: 31,
        daysLeft: 29,
      }),
    ).toMatchObject({
      message:
        'Dengan laju sekarang tabungan kurang Rp 1.133.334. Kurangi Rp 39.081 per hari.',
      amount: 1_133_334,
    });
  });

  it('hari berjalan ke-2 tidak memenuhi walau proyeksi melebihi F', () => {
    expect(ruleR03({ ...base, daysLeft: 29, spentToday: 1_000_000 })).toBe(
      null,
    );
  });
});

describe('R04 tagihan ≤ 5 hari', () => {
  const recurring = (overrides: Partial<RecurringBill>): RecurringBill => ({
    name: 'Internet',
    categoryId: 'cat-internet',
    amount: 300_000,
    frequency: RecurringFrequency.MONTHLY,
    dayOfWeek: null,
    dayOfMonth: 2,
    nextRunOn: null,
    lastRunOn: null,
    lastError: null,
    pausedAt: null,
    ...overrides,
  });
  const fixed = (overrides: Partial<FixedItemBill>): FixedItemBill => ({
    name: 'Sewa',
    categoryId: 'cat-sewa',
    amount: 1_500_000,
    dueDay: 2,
    ...overrides,
  });

  it('butir tetap: hari ini + 5 masuk, + 6 tidak; dueDay 31 dijepit ke akhir bulan', () => {
    // 2027-01-28: dueDay 31 → 01-31 (3 hari), 2 → 02-02 (5 hari), 3 → 02-03 (6 hari).
    expect(
      ruleR04({
        today: '2027-01-28',
        recurring: [],
        fixedItems: [
          fixed({ name: 'A', amount: 100_000, dueDay: 31 }),
          fixed({ name: 'B', amount: 20_000, dueDay: 2 }),
          fixed({ name: 'C', amount: 3_000, dueDay: 3 }),
        ],
      }),
    ).toEqual({
      ruleCode: AdviceRuleCode.R04,
      message: 'Siapkan Rp 120.000 untuk tagihan 5 hari ke depan.',
      amount: 120_000,
    });
    // Februari 2027: dueDay 30 → 02-28.
    expect(
      ruleR04({
        today: '2027-02-25',
        recurring: [],
        fixedItems: [fixed({ dueDay: 30 })],
      })?.amount,
    ).toBe(1_500_000);
  });

  it('tanpa tagihan dalam jendela tidak memenuhi', () => {
    expect(
      ruleR04({
        today: '2027-01-27',
        recurring: [recurring({})],
        fixedItems: [fixed({ dueDay: 3 })],
      }),
    ).toBe(null);
  });

  it('aturan berulang memakai kemunculan berikutnya ≥ max(hari ini, nextRunOn)', () => {
    const daily = recurring({
      frequency: RecurringFrequency.DAILY,
      dayOfMonth: null,
      amount: 10_000,
    });
    expect(
      ruleR04({
        today: '2027-01-10',
        recurring: [daily, { ...daily, nextRunOn: '2027-01-16' }],
        fixedItems: [],
      })?.amount,
    ).toBe(10_000);
  });

  it('nama sama (ternormalisasi) di tanggal sama dihitung sekali dengan nominal terbesar', () => {
    expect(
      ruleR04({
        today: '2027-01-30',
        recurring: [recurring({ name: '  sewa   KOS ', amount: 1_600_000 })],
        fixedItems: [fixed({ name: 'Sewa kos', categoryId: null })],
      })?.amount,
    ).toBe(1_600_000);
  });

  it('kategori dan nominal sama di tanggal sama dihitung sekali; nominal beda dihitung dua', () => {
    const sameCategory = { categoryId: 'cat-internet', amount: 300_000 };
    expect(
      ruleR04({
        today: '2027-01-30',
        recurring: [recurring({ name: 'Indihome' })],
        fixedItems: [fixed({ name: 'Wifi', ...sameCategory })],
      })?.amount,
    ).toBe(300_000);
    expect(
      ruleR04({
        today: '2027-01-30',
        recurring: [recurring({ name: 'Indihome' })],
        fixedItems: [fixed({ name: 'Wifi', ...sameCategory, amount: 1 })],
      })?.amount,
    ).toBe(300_001);
  });

  describe('hari jatuh tempo, sebelum dan sesudah worker transaksi berulang', () => {
    /** 2027-01-30: sewa jatuh tempo hari ini, internet 2027-02-02 (hari ini + 3). */
    const today = '2027-01-30';
    const sewa = fixed({ name: 'Sewa', dueDay: 30, amount: 1_500_000 });
    const internet = fixed({
      name: 'Internet',
      categoryId: 'cat-internet',
      dueDay: 2,
      amount: 300_000,
    });
    const sewaRule = (overrides: Partial<RecurringBill>) =>
      recurring({
        name: 'sewa',
        categoryId: 'cat-sewa',
        amount: 1_500_000,
        dayOfMonth: 30,
        ...overrides,
      });
    /** Sesudah `generateDue` hari ini: diproses, `nextRunOn` maju ke bulan depan (dijepit). */
    const ran = { lastRunOn: today, nextRunOn: '2027-02-28' };
    const r04 = (rule: RecurringBill, items = [sewa, internet]) =>
      ruleR04({ today, recurring: [rule], fixedItems: items })?.amount ?? null;

    it('sebelum dijalankan: tagihan berpasangan dihitung sekali', () => {
      expect(r04(sewaRule({ nextRunOn: today, lastRunOn: '2026-12-30' }))).toBe(
        1_800_000,
      );
    });

    it('sudah dijalankan dan transaksinya dibuat: butir pasangannya tidak dihitung', () => {
      expect(r04(sewaRule(ran))).toBe(300_000);
      // Pasangan lewat kategori + nominal (nama beda), juga saat aturannya dijeda sesudahnya.
      expect(r04(sewaRule({ ...ran, name: 'Kos Melati' }))).toBe(300_000);
      expect(
        r04(sewaRule({ ...ran, pausedAt: new Date(), nextRunOn: null })),
      ).toBe(300_000);
      // Tidak ada tagihan lain di jendela: tidak ada saran.
      expect(r04(sewaRule(ran), [sewa])).toBe(null);
    });

    it('sudah dijalankan tetapi ditolak (transaksi tidak dibuat): tetap dihitung sekali', () => {
      expect(r04(sewaRule({ ...ran, lastError: 'accountNotFound' }))).toBe(
        1_800_000,
      );
    });

    it('kemunculan yang sudah dijalankan tanpa pasangan tidak dihitung; satu-lawan-satu', () => {
      expect(r04(sewaRule(ran), [internet])).toBe(300_000);
      expect(
        r04(sewaRule(ran), [sewa, { ...sewa, name: 'sewa' }, internet]),
      ).toBe(1_800_000);
    });

    it('aturan harian yang sudah jalan hari ini: kemunculan besok tetap dihitung', () => {
      expect(
        r04(
          sewaRule({
            ...ran,
            frequency: RecurringFrequency.DAILY,
            dayOfMonth: null,
            nextRunOn: '2027-01-31',
            amount: 10_000,
          }),
          [{ ...sewa, amount: 10_000 }],
        ),
      ).toBe(10_000);
    });
  });

  it('tanggal berbeda tidak dipasangkan; pemasangan satu-lawan-satu', () => {
    expect(
      ruleR04({
        today: '2027-01-30',
        recurring: [recurring({ name: 'Sewa', dayOfMonth: 1, amount: 100 })],
        fixedItems: [fixed({ name: 'Sewa', dueDay: 2, amount: 200 })],
      })?.amount,
    ).toBe(300);
    expect(
      ruleR04({
        today: '2027-01-30',
        recurring: [recurring({ name: 'Sewa', amount: 100 })],
        fixedItems: [
          fixed({ name: 'Sewa', amount: 100 }),
          fixed({ name: 'sewa', amount: 100 }),
        ],
      })?.amount,
    ).toBe(200);
  });
});

describe('R05 amplop habis', () => {
  it('terpakai tepat sama dengan jatah memenuhi, kurang Rp 1 tidak', () => {
    expect(
      ruleR05({
        envelopes: [{ name: 'makan', allocation: 500_000, used: 500_000 }],
      }),
    ).toEqual({
      ruleCode: AdviceRuleCode.R05,
      message:
        'Amplop makan sudah habis: terpakai Rp 500.000 dari jatah Rp 500.000. Pindahkan jatah atau tahan pengeluaran kategori ini.',
      amount: 500_000,
    });
    expect(
      ruleR05({
        envelopes: [{ name: 'makan', allocation: 500_000, used: 499_999 }],
      }),
    ).toBe(null);
  });

  it('jatah 0 dan terpakai 0 bukan "habis"', () => {
    expect(
      ruleR05({ envelopes: [{ name: 'makan', allocation: 0, used: 0 }] }),
    ).toBe(null);
  });

  it('kelebihan terbesar dipilih; seri: nama', () => {
    expect(
      ruleR05({
        envelopes: [
          { name: 'makan', allocation: 100_000, used: 150_000 },
          { name: 'transport', allocation: 10_000, used: 70_000 },
          { name: 'hiburan', allocation: 50_000, used: 110_000 },
        ],
      }),
    ).toMatchObject({
      message:
        'Amplop hiburan sudah habis: terpakai Rp 110.000 dari jatah Rp 50.000. Pindahkan jatah atau tahan pengeluaran kategori ini.',
      amount: 110_000,
    });
  });
});

describe('selectAdvice', () => {
  const candidate = (ruleCode: AdviceRuleCode): AdviceCandidate => ({
    ruleCode,
    message: ruleCode,
    amount: 1,
  });
  const all = [
    candidate(AdviceRuleCode.R02),
    candidate(AdviceRuleCode.R04),
    null,
    candidate(AdviceRuleCode.R03),
    candidate(AdviceRuleCode.R01),
    candidate(AdviceRuleCode.R05),
  ];
  const codes = (selected: AdviceCandidate[]) =>
    selected.map(({ ruleCode }) => ruleCode);

  it('prioritas R05, R01, R03, R04, R02; maks 2 per hari', () => {
    expect(
      codes(
        selectAdvice({ candidates: all, recent: new Set(), shownToday: 0 }),
      ),
    ).toEqual([AdviceRuleCode.R05, AdviceRuleCode.R01]);
    expect(
      codes(
        selectAdvice({ candidates: all, recent: new Set(), shownToday: 1 }),
      ),
    ).toEqual([AdviceRuleCode.R05]);
    expect(
      selectAdvice({ candidates: all, recent: new Set(), shownToday: 2 }),
    ).toEqual([]);
  });

  it('aturan yang sedang jeda dilewati dan kuota jatuh ke prioritas berikutnya', () => {
    expect(
      codes(
        selectAdvice({
          candidates: all,
          recent: new Set([AdviceRuleCode.R05, AdviceRuleCode.R03]),
          shownToday: 0,
        }),
      ),
    ).toEqual([AdviceRuleCode.R01, AdviceRuleCode.R04]);
  });

  it('jendela jeda = hari ini − 2', () => {
    expect(cooldownFrom('2027-03-01')).toBe('2027-02-27');
  });
});
