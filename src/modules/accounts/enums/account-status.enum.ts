/** Filter `status` pada `GET /accounts` (kontrak §2.3 #8). */
export enum AccountStatus {
  ACTIVE = 'active',
  ARCHIVED = 'archived',
  ALL = 'all',
}

export const ACCOUNT_STATUSES: readonly AccountStatus[] =
  Object.values(AccountStatus);
