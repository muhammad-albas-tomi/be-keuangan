import { AccountType } from '../enums/account-type.enum';

export interface IAccount {
  name: string;
  type: AccountType;
  icon: string;
  openingBalance: number;
  archivedAt: Date | null;
}
