import { Injectable } from '@nestjs/common';
import { bigintTransformer } from 'src/common/transformers/bigint.transformer';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';
import { DataSource, EntityManager } from 'typeorm';
import { TransactionSource } from './enums/transaction-source.enum';
import { TransactionType } from './enums/transaction-type.enum';

export interface FlexibleSpent {
  /** U_prev: pengeluaran fleksibel `occurredOn ∈ [periodStart, today − 1]`. */
  spentBeforeToday: number;
  /** s: pengeluaran fleksibel `occurredOn = today`. */
  spentToday: number;
}

@Injectable()
export class TransactionsService {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Pengeluaran fleksibel periode berjalan untuk engine batas harian (F06-2, BR-2, §3.5).
   * Satu query agregat `SUM … FILTER`. Hanya `expense` bukan `adjustment` (jadi `manual` dan
   * `recurring`, kontrak S3 §4), tidak dihapus,
   * dengan `kind` kategori yang **berlaku sekarang** (A-17); pemasukan dan transfer tidak masuk.
   * Transaksi bertanggal setelah `today` (toleransi hari ini + 1, A-22) belum dihitung.
   * `periodStart`/`today` adalah `LocalDate` (`YYYY-MM-DD`) pengguna.
   */
  async flexibleSpent(
    userId: string,
    { periodStart, today }: { periodStart: string; today: string },
    manager: EntityManager = this.dataSource.manager,
  ): Promise<FlexibleSpent> {
    const [row] = await manager.query<
      { spentBeforeToday: string; spentToday: string }[]
    >(
      `SELECT
         COALESCE(SUM(t."amount") FILTER (WHERE t."occurredOn" < $3::date), 0) AS "spentBeforeToday",
         COALESCE(SUM(t."amount") FILTER (WHERE t."occurredOn" = $3::date), 0) AS "spentToday"
       FROM "transactions" t
       JOIN "categories" c ON c."id" = t."categoryId" AND c."userId" = t."userId"
       WHERE t."userId" = $1
         AND t."deletedAt" IS NULL
         AND t."type" = $4
         AND t."source" <> $5
         AND c."kind" = $6
         AND t."occurredOn" >= $2::date
         AND t."occurredOn" <= $3::date`,
      [
        userId,
        periodStart,
        today,
        TransactionType.EXPENSE,
        TransactionSource.ADJUSTMENT,
        CategoryKind.FLEXIBLE,
      ],
    );

    return {
      spentBeforeToday: bigintTransformer.from(row.spentBeforeToday) as number,
      spentToday: bigintTransformer.from(row.spentToday) as number,
    };
  }
}
