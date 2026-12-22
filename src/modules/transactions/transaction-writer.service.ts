import { Injectable } from '@nestjs/common';
import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { UnauthorizedException } from 'src/common/bases/exceptions/templates/unauthorized.exception';
import { toLocalDate } from 'src/shared/budget-engine/budget-engine';
import { Account } from 'src/modules/accounts/entities/account.entity';
import { Categories } from 'src/modules/categories/entities/categories.entity';
import { User } from 'src/modules/users/entities/user.entity';
import { EntityManager, In } from 'typeorm';
import { TransactionInputDto } from './dto/transaction-input.dto';
import {
  Transaction,
  TRANSACTIONS_SYNC_SEQ,
} from './entities/transaction.entity';
import { TransactionSource } from './enums/transaction-source.enum';
import {
  SystemWriteResult,
  TransactionWriteOptions,
  TransactionWriteResult,
} from './interfaces/sync-operation.interface';
import {
  mapWriteFailure,
  SyncErrorCode,
  syncError,
  validateOccurredOn,
  validateShape,
  validateSource,
  WriteOrigin,
} from './transaction-rules';
import {
  ParsedOperation,
  parseSyncOperation,
  parseTransactionInput,
} from './validation';

const NEXT_SYNC_SEQ = () => `nextval('${TRANSACTIONS_SYNC_SEQ}')`;
const NEXT_VERSION = () => '"version" + 1';

const rejected = (
  errors: BaseExceptionResponse[],
  transaction: Transaction | null = null,
): TransactionWriteResult => ({ status: 'rejected', transaction, errors });

const applied = (
  status: 'created' | 'updated' | 'deleted' | 'conflict' | 'duplicate',
  transaction: Transaction,
): SystemWriteResult => ({ status, transaction, errors: null });

/**
 * Penulis tunggal tabel `transactions` untuk satu operasi sinkron (kontrak §3.4, D-17, D-27).
 *
 * **Pemanggil wajib** sudah berada di dalam transaksi DB dan memegang `lockUserWrites(manager, userId)`:
 * kunci itulah yang membuat urutan commit per pengguna sama dengan urutan `syncSeq` (K-2), dan
 * membuat pemeriksaan-lalu-tulis di sini bebas balapan untuk pengguna yang sama. Penulis tidak
 * mengurus receipt sinkron (`duplicate` sinkron milik `SyncService`, S2-BE-5).
 *
 * Satu operasi yang salah tidak pernah melempar: hasilnya `rejected` + `errors` (bukan 400).
 * Tulis memakai query builder (`INSERT`/`UPDATE … version + 1, syncSeq = nextval`), karena
 * `repository.update()` tidak menaikkan versi dan default `syncSeq` tidak berlaku pada UPDATE.
 *
 * Dua jalur (kontrak S3 §3.1, §4), validasi selebihnya identik:
 * - **sinkron** (`apply(manager, userId, operation)`): create `source: 'recurring'` →
 *   `sourceNotAllowed`.
 * - **internal** (`apply(…, { origin: 'system' })`, worker transaksi berulang): create `recurring`
 *   diizinkan; create ulang dengan `id` + `clientId` yang sama → `duplicate` (idempoten).
 * Keduanya: update yang mengganti `source` baris server → `sourceImmutable`.
 */
@Injectable()
export class TransactionWriter {
  apply(
    manager: EntityManager,
    userId: string,
    operation: unknown,
  ): Promise<TransactionWriteResult>;
  apply(
    manager: EntityManager,
    userId: string,
    operation: unknown,
    options: TransactionWriteOptions,
  ): Promise<SystemWriteResult>;
  async apply(
    manager: EntityManager,
    userId: string,
    operation: unknown,
    { origin = 'sync' }: TransactionWriteOptions = {},
  ): Promise<SystemWriteResult> {
    const parsed = await parseSyncOperation(operation);
    if (Array.isArray(parsed)) return rejected(parsed);

    const existing = await this.findById(manager, parsed.id);
    const own = existing?.userId === userId ? existing : null;

    switch (parsed.kind) {
      case 'create':
        return this.create(manager, userId, parsed, existing, origin);
      case 'update':
        return this.update(manager, userId, parsed, own, origin);
      case 'delete':
        return this.remove(manager, userId, parsed, own);
    }
  }

  private async create(
    manager: EntityManager,
    userId: string,
    operation: Extract<ParsedOperation, { kind: 'create' }>,
    existing: Transaction | null,
    origin: WriteOrigin,
  ): Promise<SystemWriteResult> {
    if (existing) {
      // Baris milik pengguna lain tidak boleh bocor: hanya `idConflict`, tanpa baris.
      return existing.userId === userId
        ? this.existingOwn(existing, operation.clientId, origin)
        : rejected([
            syncError(
              SyncErrorCode.ID_CONFLICT,
              'ID transaksi sudah dipakai',
              'id',
            ),
          ]);
    }

    const input = await this.validateInput(manager, userId, operation.data, {
      origin,
      current: null,
    });
    if (Array.isArray(input)) return rejected(input);

    try {
      // Savepoint: galat FK/unik membatalkan transaksi DB pemanggil kecuali ditangkap di sini.
      await manager.transaction((tx) =>
        tx
          .createQueryBuilder()
          .insert()
          .into(Transaction)
          .values({
            ...this.fields(input),
            id: operation.id,
            userId,
            clientId: operation.clientId,
            version: 1,
            syncSeq: NEXT_SYNC_SEQ,
          })
          .execute(),
      );
    } catch (thrown) {
      const failure = mapWriteFailure(thrown);
      if (failure?.kind === 'rejected') return rejected([failure.error]);
      if (failure?.kind === 'unique') {
        // Balapan `id` antarpengguna (kunci berbeda) atau `clientId` sudah dipakai transaksi lain.
        const winner = await this.findById(manager, operation.id);
        return winner?.userId === userId
          ? this.existingOwn(winner, operation.clientId, origin)
          : rejected([
              syncError(
                SyncErrorCode.ID_CONFLICT,
                winner
                  ? 'ID transaksi sudah dipakai'
                  : 'clientId sudah dipakai transaksi lain',
                winner ? 'id' : 'clientId',
              ),
            ]);
      }
      throw thrown;
    }

    return applied('created', await this.reload(manager, operation.id));
  }

  private async update(
    manager: EntityManager,
    userId: string,
    operation: Extract<ParsedOperation, { kind: 'update' }>,
    own: Transaction | null,
    origin: WriteOrigin,
  ): Promise<SystemWriteResult> {
    if (!own) return rejected([this.notFound()]);
    // Hapus menang, lalu server menang (K-1): keduanya `conflict` + baris server.
    if (own.deletedAt || own.version !== operation.baseVersion) {
      return applied('conflict', own);
    }

    const input = await this.validateInput(manager, userId, operation.data, {
      origin,
      current: own.source,
    });
    if (Array.isArray(input)) return rejected(input, own);

    try {
      await manager.transaction((tx) =>
        tx
          .createQueryBuilder()
          .update(Transaction)
          .set({
            ...this.fields(input),
            version: NEXT_VERSION,
            syncSeq: NEXT_SYNC_SEQ,
          })
          .where('"id" = :id AND "userId" = :userId', {
            id: own.id,
            userId,
          })
          .execute(),
      );
    } catch (thrown) {
      const failure = mapWriteFailure(thrown);
      if (failure?.kind === 'rejected') return rejected([failure.error], own);
      throw thrown;
    }

    return applied('updated', await this.reload(manager, own.id));
  }

  private async remove(
    manager: EntityManager,
    userId: string,
    operation: Extract<ParsedOperation, { kind: 'delete' }>,
    own: Transaction | null,
  ): Promise<SystemWriteResult> {
    if (!own) return rejected([this.notFound()]);
    // Idempoten: tombstone yang sudah ada tidak menaikkan `version`/`syncSeq` lagi.
    if (own.deletedAt) return applied('deleted', own);

    await manager
      .createQueryBuilder()
      .update(Transaction)
      .set({
        deletedAt: () => 'now()',
        version: NEXT_VERSION,
        syncSeq: NEXT_SYNC_SEQ,
      })
      .where('"id" = :id AND "userId" = :userId', {
        id: operation.id,
        userId,
      })
      .execute();

    return applied('deleted', await this.reload(manager, operation.id));
  }

  /**
   * Baris milik pengguna ini sudah ada untuk `id` create. Jalur internal dengan `clientId` sama =
   * kemunculan yang sama diproses ulang → `duplicate` (tanpa menulis; tombstone tidak dihidupkan).
   * Selain itu `conflict` + baris server, tanpa menimpa.
   */
  private existingOwn(
    row: Transaction,
    clientId: string,
    origin: WriteOrigin,
  ): SystemWriteResult {
    return origin === 'system' && row.clientId === clientId
      ? applied('duplicate', row)
      : applied('conflict', row);
  }

  /**
   * `data` → DTO valid, lalu aturan bisnis: sumber (kontrak S3 §4), kombinasi tipe, tanggal ≤
   * hari ini + 1 (zona waktu pengguna, D-06), dan kepemilikan akun/kategori lewat `id + userId`
   * (anti-IDOR; akun/kategori yang diarsip diterima, A-16). Pemeriksaan DB terakhir, setelah
   * semua pemeriksaan murni lolos. `current` = sumber baris server (update) atau `null` (create).
   */
  private async validateInput(
    manager: EntityManager,
    userId: string,
    data: Record<string, unknown>,
    rules: { origin: WriteOrigin; current: TransactionSource | null },
  ): Promise<TransactionInputDto | BaseExceptionResponse[]> {
    const input = await parseTransactionInput(data);
    if (Array.isArray(input)) return input;

    const errors = [
      ...validateSource(input.source, rules),
      ...validateShape(input),
    ];
    const user = await manager.findOne(User, {
      select: { id: true, timezone: true },
      where: { id: userId },
    });
    if (!user) {
      // Token masih berlaku setelah akun dihapus (D-20): sama dengan filter FK `userId`.
      throw new UnauthorizedException(
        'tokenInvalid',
        'Access token is invalid or expired.',
      );
    }
    const today = toLocalDate({
      instant: new Date().toISOString(),
      timeZone: user.timezone,
    });
    errors.push(...validateOccurredOn(input.occurredOn, today));
    if (errors.length > 0) return errors;

    return (await this.checkOwnership(manager, userId, input)) ?? input;
  }

  private async checkOwnership(
    manager: EntityManager,
    userId: string,
    input: TransactionInputDto,
  ): Promise<BaseExceptionResponse[] | null> {
    const accountIds = [input.accountId];
    if (input.toAccountId !== null) accountIds.push(input.toAccountId);
    // Berurutan: `manager` pemanggil = satu koneksi pg; query paralel pada koneksi yang sama
    // deprecated dan menjadi error di pg 9.
    const accounts = await manager.find(Account, {
      select: { id: true },
      where: { userId, id: In(accountIds) },
    });
    const category =
      input.categoryId === null
        ? null
        : await manager.findOne(Categories, {
            select: { id: true },
            where: { userId, id: input.categoryId },
          });

    const owned = new Set(accounts.map(({ id }) => id));
    const errors: BaseExceptionResponse[] = [];
    if (!owned.has(input.accountId)) {
      errors.push(
        syncError(
          SyncErrorCode.ACCOUNT_NOT_FOUND,
          'Akun tidak ditemukan',
          'accountId',
        ),
      );
    }
    if (input.toAccountId !== null && !owned.has(input.toAccountId)) {
      errors.push(
        syncError(
          SyncErrorCode.ACCOUNT_NOT_FOUND,
          'Akun tujuan tidak ditemukan',
          'toAccountId',
        ),
      );
    }
    if (input.categoryId !== null && !category) {
      errors.push(
        syncError(
          SyncErrorCode.CATEGORY_NOT_FOUND,
          'Kategori tidak ditemukan',
          'categoryId',
        ),
      );
    }
    return errors.length > 0 ? errors : null;
  }

  /** Kolom yang ditulis dari keadaan penuh; kolom sistem (`userId`, `version`, …) tidak pernah dari klien. */
  private fields(input: TransactionInputDto) {
    return {
      type: input.type,
      source: input.source,
      accountId: input.accountId,
      toAccountId: input.toAccountId,
      categoryId: input.categoryId,
      amount: input.amount,
      occurredOn: input.occurredOn,
      occurredAt: new Date(input.occurredAt),
      note: input.note,
    };
  }

  private notFound(): BaseExceptionResponse {
    return syncError(
      SyncErrorCode.NOT_FOUND,
      'Transaksi tidak ditemukan',
      'id',
    );
  }

  /** Baca tanpa filter pengguna dan termasuk tombstone; pemanggil yang menyaring kepemilikan. */
  private findById(
    manager: EntityManager,
    id: string,
  ): Promise<Transaction | null> {
    return manager.findOne(Transaction, { where: { id }, withDeleted: true });
  }

  private reload(manager: EntityManager, id: string): Promise<Transaction> {
    return manager.findOneOrFail(Transaction, {
      where: { id },
      withDeleted: true,
    });
  }
}
