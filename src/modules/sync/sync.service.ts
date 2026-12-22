import { Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { UnauthorizedException } from 'src/common/bases/exceptions/templates/unauthorized.exception';
import { lockUserWrites } from 'src/common/database/user-lock';
import { Transaction } from 'src/modules/transactions/entities/transaction.entity';
import { TransactionWriter } from 'src/modules/transactions/transaction-writer.service';
import { isPlainObject } from 'src/modules/transactions/validation';
import { User } from 'src/modules/users/entities/user.entity';
import { DataSource, EntityManager } from 'typeorm';
import { SyncReceipt, SyncStatus } from './entities/sync-receipt.entity';

/** Hasil satu operasi untuk lapisan HTTP (controller memetakannya ke `SyncResultDto`). */
export interface SyncResult {
  clientId: string;
  id: string;
  status: SyncStatus;
  transaction: Transaction | null;
  errors: BaseExceptionResponse[] | null;
}

export interface SyncPullPage {
  rows: Transaction[];
  nextCursor: string;
  hasMore: boolean;
}

/** Kursor untuk pull pertama tanpa kursor dan tanpa baris: setara "dari awal". */
const CURSOR_FROM_START = '0';

const asString = (value: unknown): string =>
  typeof value === 'string' ? value : '';

/**
 * Sinkron transaksi (F05-6, D-17, D-27). Dua jalur:
 *
 * - **Push** — tiap operasi punya transaksi DB sendiri (batch tidak atomik): kunci per pengguna
 *   (`lockUserWrites`) → cek `sync_receipts` → `TransactionWriter.apply` → simpan receipt. Kunci
 *   dipegang sebelum cek receipt, sehingga dua push serentak yang membawa `clientId` sama
 *   tidak bisa sama-sama lolos cek (satu `created`, satu `duplicate`), dan `syncSeq` yang
 *   diambil writer di bawah kunci yang sama berurutan sesuai commit.
 * - **Pull** — baca `syncSeq > kursor` tanpa kunci. Aman karena baris tersebut hanya terlihat
 *   setelah commit dan commit per pengguna berurutan (hal yang sama dijamin kunci): kursor yang
 *   sudah melewati `syncSeq` n tidak pernah mendahului baris ber-`syncSeq` < n yang belum commit.
 *
 * `userId` selalu dari token; semua baca/tulis di sini dibatasi `userId` (D-15).
 */
@Injectable()
export class SyncService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly writer: TransactionWriter,
  ) {}

  /**
   * `users.timezone` untuk `occurredAt` respons; dibaca sekali per request, bukan per baris.
   * Pengguna tidak ada = token milik akun terhapus (D-20) → 401 `tokenInvalid`, sama dengan writer.
   */
  async timeZoneOf(userId: string): Promise<string> {
    const user = await this.dataSource.getRepository(User).findOne({
      select: { id: true, timezone: true },
      where: { id: userId },
    });
    if (!user) {
      throw new UnauthorizedException(
        'tokenInvalid',
        'Access token is invalid or expired.',
      );
    }
    return user.timezone;
  }

  /** Berurutan, bukan paralel: urutan hasil = urutan permintaan dan kunci pengguna sama. */
  async push(userId: string, operations: unknown[]): Promise<SyncResult[]> {
    const results: SyncResult[] = [];
    for (const operation of operations) {
      results.push(await this.pushOne(userId, operation));
    }
    return results;
  }

  async pull(
    userId: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<SyncPullPage> {
    const after = cursor ?? CURSOR_FROM_START;
    const rows = await this.dataSource
      .getRepository(Transaction)
      .createQueryBuilder('t')
      .withDeleted()
      .where('t."userId" = :userId AND t."syncSeq" > :after', { userId, after })
      .orderBy('t."syncSeq"', 'ASC')
      .limit(limit)
      .getMany();

    const last = rows.at(-1);
    return {
      rows,
      nextCursor: last ? String(last.syncSeq) : after,
      hasMore: rows.length === limit,
    };
  }

  private pushOne(userId: string, operation: unknown): Promise<SyncResult> {
    const clientId = isPlainObject(operation)
      ? asString(operation.clientId)
      : '';
    const id = isPlainObject(operation) ? asString(operation.id) : '';
    // Receipt hanya bisa dikunci pada `clientId` UUID; operasi tanpa itu tetap `rejected`.
    const receiptKey = isUUID(clientId) ? clientId : null;

    return this.dataSource.transaction(async (manager) => {
      await lockUserWrites(manager, userId);

      const receipt = receiptKey
        ? await manager.findOne(SyncReceipt, {
            where: { userId, clientId: receiptKey },
          })
        : null;
      if (receipt) {
        return this.replay(manager, userId, receipt, clientId, id);
      }

      const { status, transaction, errors } = await this.writer.apply(
        manager,
        userId,
        operation,
      );
      if (receiptKey) {
        // Galat DB (termasuk 23503) tidak ditangkap di sini: FK `userId` (akun terhapus, D-20)
        // dipetakan ke 401 `tokenInvalid` oleh `AllExceptionFilter` (`isMissingUserForeignKey`),
        // FK lain tetap 500.
        await manager.insert(SyncReceipt, {
          userId,
          clientId: receiptKey,
          transactionId: transaction?.id ?? null,
          status,
          errors,
        });
      }
      return { clientId, id, status, transaction, errors };
    });
  }

  /**
   * `clientId` sudah pernah diproses (K-3): hasil awal yang sukses dibalas `duplicate`; `conflict`
   * dan `rejected` diulang apa adanya (termasuk `errors`). Baris yang dikembalikan selalu keadaan
   * server terkini milik pengguna ini, bukan salinan saat itu.
   */
  private async replay(
    manager: EntityManager,
    userId: string,
    receipt: SyncReceipt,
    clientId: string,
    id: string,
  ): Promise<SyncResult> {
    const transaction = receipt.transactionId
      ? await manager.findOne(Transaction, {
          where: { id: receipt.transactionId, userId },
          withDeleted: true,
        })
      : null;
    const repeatsOutcome =
      receipt.status === 'conflict' || receipt.status === 'rejected';

    return {
      clientId,
      id,
      status: repeatsOutcome ? receipt.status : 'duplicate',
      transaction,
      errors: receipt.status === 'rejected' ? receipt.errors : null,
    };
  }
}
