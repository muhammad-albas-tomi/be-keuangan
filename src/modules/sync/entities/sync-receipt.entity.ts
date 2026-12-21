import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { UserOwnedEntity } from 'src/common/bases/user-owned.entity';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

/** Status hasil operasi sinkron (D-17, D-27). */
export const SYNC_STATUSES = [
  'created',
  'updated',
  'deleted',
  'duplicate',
  'conflict',
  'rejected',
] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

/**
 * Tanda terima operasi sinkron (K-3, D-27): menyimpan hasil **awal** setiap `clientId`
 * (create, update, maupun hapus) agar pengiriman ulang dibalas idempoten, termasuk `rejected`
 * yang balasannya hilang di jaringan. Pembersihan baris lama dijadwalkan di Sprint 3.
 */
@Entity('sync_receipts')
@Index('UQ_sync_receipts_userId_clientId', ['userId', 'clientId'], {
  unique: true,
})
@Index('IDX_sync_receipts_transactionId', ['transactionId'])
@Check(
  'CHK_sync_receipts_status',
  `"status" IN (${SYNC_STATUSES.map((status) => `'${status}'`).join(', ')})`,
)
export class SyncReceipt extends UserOwnedEntity {
  @Column('uuid')
  clientId: string;

  /** `null` bila operasi ditolak tanpa baris (mis. update untuk `id` yang tidak ada). */
  @Column({ type: 'uuid', nullable: true })
  transactionId: string | null;

  @ManyToOne(() => Transaction, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'transactionId' })
  transaction?: Transaction | null;

  @Column({ type: 'varchar', length: 16 })
  status: SyncStatus;

  /** Galat per operasi (hanya `rejected`/`conflict` bila ada), bentuk `{ code, detail, attr }`. */
  @Column({ type: 'jsonb', nullable: true })
  errors: BaseExceptionResponse[] | null;
}
