/** Tipe akun/dompet (F04-1). Kartu kredit ditunda pasca-MVP. */
export enum AccountType {
  CASH = 'cash',
  BANK = 'bank',
  EWALLET = 'ewallet',
}

export const ACCOUNT_TYPES: readonly AccountType[] = Object.values(AccountType);
