import { UserOwnedEntity } from 'src/common/bases/user-owned.entity';
import { bigintTransformer } from 'src/common/transformers/bigint.transformer';
import { Account } from 'src/modules/accounts/entities/account.entity';
import { Categories } from 'src/modules/categories/entities/categories.entity';
import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import {
  TRANSACTION_SOURCES,
  TransactionSource,
} from '../enums/transaction-source.enum';
import {
  TRANSACTION_TYPES,
  TransactionType,
} from '../enums/transaction-type.enum';

export const TRANSACTION_NOTE_MAX_LENGTH = 200;

/** Sequence global; `syncSeq` diisi `nextval` di setiap tulis (K-2, D-27). Dibuat di migrasi CreateTransactions. */
export const TRANSACTIONS_SYNC_SEQ = 'transactions_sync_seq';

/** Nama FK eksplisit supaya service bisa memetakan 23503 per constraint (mis. 409 `accountHasTransactions`). */
export const TRANSACTIONS_ACCOUNT_FK = 'FK_transactions_accountId';
export const TRANSACTIONS_TO_ACCOUNT_FK = 'FK_transactions_toAccountId';
export const TRANSACTIONS_CATEGORY_FK = 'FK_transactions_categoryId';

const sqlList = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * Transaksi (F05, D-09, D-10, D-30). Soft delete (`deletedAt`) = tombstone sinkron (D-17), tidak
 * pernah dihapus selama MVP. FK ke `accounts`/`categories` sengaja `NO ACTION` (D-30): akun atau
 * kategori yang masih dirujuk tidak bisa dihapus, tetapi `DELETE FROM users` tetap bisa
 * meng-cascade ke semuanya (dibuktikan `test/account-deletion.e2e-spec.ts`).
 */
@Entity('transactions')
@Index('UQ_transactions_userId_clientId', ['userId', 'clientId'], {
  unique: true,
})
@Index('IDX_transactions_userId_occurredOn', ['userId', 'occurredOn'])
@Index('IDX_transactions_userId_categoryId_occurredOn', [
  'userId',
  'categoryId',
  'occurredOn',
])
@Index('UQ_transactions_userId_syncSeq', ['userId', 'syncSeq'], {
  unique: true,
})
@Index('IDX_transactions_accountId', ['accountId'])
@Index('IDX_transactions_toAccountId', ['toAccountId'])
// Kandidat pemicu notifikasi/saran: pengguna dengan transaksi berubah ≤ 10 menit (kontrak S4 §3).
@Index('IDX_transactions_userId_updatedAt', ['userId', 'updatedAt'])
@Check('CHK_transactions_amount', `"amount" > 0`)
@Check('CHK_transactions_type', `"type" IN (${sqlList(TRANSACTION_TYPES)})`)
@Check(
  'CHK_transactions_source',
  `"source" IN (${sqlList(TRANSACTION_SOURCES)})`,
)
// transfer ⇔ ada akun tujuan (D-09)
@Check(
  'CHK_transactions_transfer_target',
  `("type" = 'transfer') = ("toAccountId" IS NOT NULL)`,
)
@Check(
  'CHK_transactions_transfer_distinct',
  `"toAccountId" IS NULL OR "toAccountId" <> "accountId"`,
)
// transfer: tanpa kategori dan selalu manual (D-09, D-10)
@Check(
  'CHK_transactions_transfer_shape',
  `"type" <> 'transfer' OR ("categoryId" IS NULL AND "source" = 'manual')`,
)
// pengeluaran selain penyesuaian (manual maupun recurring) wajib berkategori (D-09, kontrak S3 §6)
@Check(
  'CHK_transactions_expense_category',
  `"type" <> 'expense' OR "source" = 'adjustment' OR "categoryId" IS NOT NULL`,
)
// pemasukan tanpa kategori: semua kategori bertipe pengeluaran (K-8, D-29)
@Check(
  'CHK_transactions_income_category',
  `"type" <> 'income' OR "categoryId" IS NULL`,
)
// penyesuaian saldo: income/expense, tanpa kategori dan tujuan (D-10)
@Check(
  'CHK_transactions_adjustment_shape',
  `"source" <> 'adjustment' OR ("type" IN ('income', 'expense') AND "categoryId" IS NULL AND "toAccountId" IS NULL)`,
)
export class Transaction extends UserOwnedEntity {
  @Column('uuid')
  accountId: string;

  @ManyToOne(() => Account, {
    onDelete: 'NO ACTION',
    nullable: false,
    createForeignKeyConstraints: true,
  })
  @JoinColumn({
    name: 'accountId',
    foreignKeyConstraintName: TRANSACTIONS_ACCOUNT_FK,
  })
  account?: Account;

  /** Akun tujuan; hanya untuk `transfer`. */
  @Column({ type: 'uuid', nullable: true })
  toAccountId: string | null;

  @ManyToOne(() => Account, { onDelete: 'NO ACTION', nullable: true })
  @JoinColumn({
    name: 'toAccountId',
    foreignKeyConstraintName: TRANSACTIONS_TO_ACCOUNT_FK,
  })
  toAccount?: Account | null;

  @Column({ type: 'uuid', nullable: true })
  categoryId: string | null;

  @ManyToOne(() => Categories, { onDelete: 'NO ACTION', nullable: true })
  @JoinColumn({
    name: 'categoryId',
    foreignKeyConstraintName: TRANSACTIONS_CATEGORY_FK,
  })
  category?: Categories | null;

  @Column({ type: 'varchar', length: 16 })
  type: TransactionType;

  @Column({ type: 'varchar', length: 16 })
  source: TransactionSource;

  /** Rupiah bigint (D-13), selalu > 0. */
  @Column({ type: 'bigint', transformer: bigintTransformer })
  amount: number;

  /** Tanggal anggaran lokal pengguna `YYYY-MM-DD` (sumber U dan periode, K-4, D-28). */
  @Column({ type: 'date' })
  occurredOn: string;

  /** Instan dicatat di perangkat; hanya untuk urutan dalam satu hari (K-4). */
  @Column({ type: 'timestamp with time zone' })
  occurredAt: Date;

  @Column({
    type: 'varchar',
    length: TRANSACTION_NOTE_MAX_LENGTH,
    nullable: true,
  })
  note: string | null;

  /** `clientId` operasi create (anti duplikat sinkron, D-17); unik per pengguna. */
  @Column('uuid')
  clientId: string;

  /** 1 saat dibuat, +1 di setiap perubahan server. Dinaikkan eksplisit oleh writer (bukan `@VersionColumn`). */
  @Column({ type: 'int', default: 1 })
  version: number;

  /**
   * Kursor pull (K-2, D-27): `nextval('transactions_sync_seq')` di setiap tulis (create/update/delete)
   * di bawah `lockUserWrites`. Writer wajib mengisinya ulang pada update dan hapus.
   */
  @Column({
    type: 'bigint',
    transformer: bigintTransformer,
    default: () => `nextval('${TRANSACTIONS_SYNC_SEQ}')`,
  })
  syncSeq: number;
}
