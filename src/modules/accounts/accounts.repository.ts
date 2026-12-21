import { Injectable } from '@nestjs/common';
import { BaseRepository } from 'src/common/bases/base.repository';
import { DataSource } from 'typeorm';
import { Account } from './entities/account.entity';

interface MovementRow {
  accountId: string;
  total: string;
}

/**
 * Pergerakan saldo per akun (F04-4) dari transaksi yang belum dihapus (`deletedAt IS NULL`;
 * tombstone tidak dihitung): pemasukan +, pengeluaran −, transfer − di akun asal dan + di akun
 * tujuan. Penyesuaian saldo (D-10) bertipe income/expense sehingga ikut terhitung. Satu query
 * untuk semua akun yang diminta, tanpa N+1. Dua cabang `UNION ALL` masing-masing memakai indeks
 * `accountId` / `toAccountId`.
 */
const MOVEMENTS_SQL = `
  SELECT "accountId", SUM(
    CASE WHEN "type" = 'income' THEN "amount" ELSE -"amount" END
  )::text AS "total"
  FROM "transactions"
  WHERE "userId" = $1 AND "deletedAt" IS NULL AND "accountId" = ANY($2::uuid[])
  GROUP BY "accountId"
  UNION ALL
  SELECT "toAccountId", SUM("amount")::text
  FROM "transactions"
  WHERE "userId" = $1 AND "deletedAt" IS NULL AND "type" = 'transfer'
    AND "toAccountId" = ANY($2::uuid[])
  GROUP BY "toAccountId"
`;

@Injectable()
export class AccountsRepository extends BaseRepository<Account> {
  constructor(dataSource: DataSource) {
    super(Account, dataSource);
  }

  /**
   * Jumlah pergerakan saldo (bigint, string desimal) per `accountId`; akun tanpa transaksi
   * tidak muncul. `userId` ikut difilter (D-15) walaupun `accountIds` sudah milik pengguna.
   */
  async sumMovements(
    userId: string,
    accountIds: string[],
  ): Promise<Map<string, bigint>> {
    const sums = new Map<string, bigint>();
    if (accountIds.length === 0) return sums;

    const rows = await this.manager.query<MovementRow[]>(MOVEMENTS_SQL, [
      userId,
      accountIds,
    ]);
    for (const { accountId, total } of rows) {
      sums.set(accountId, (sums.get(accountId) ?? 0n) + BigInt(total));
    }
    return sums;
  }
}
