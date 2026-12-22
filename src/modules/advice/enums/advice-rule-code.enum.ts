/** Kode aturan saran (F09-2, kontrak S4 §4.1). Urutan enum bukan prioritas (lihat kontrak). */
export enum AdviceRuleCode {
  R01 = 'R01',
  R02 = 'R02',
  R03 = 'R03',
  R04 = 'R04',
  R05 = 'R05',
}

export const ADVICE_RULE_CODES: readonly AdviceRuleCode[] =
  Object.values(AdviceRuleCode);
