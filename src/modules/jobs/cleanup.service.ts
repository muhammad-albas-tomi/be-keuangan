import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { EnvironmentVariables } from 'src/config/env.validation';
import { DataSource, EntityTarget, ObjectLiteral } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { SyncReceipt } from '../sync/entities/sync-receipt.entity';
import { withAdvisoryLock } from './advisory-lock';
import {
  CLEANUP_BATCH_SIZE,
  CLEANUP_CRON,
  CLEANUP_LOCK_KEY,
  REFRESH_TOKEN_RETENTION_DAYS,
  SYNC_RECEIPT_RETENTION_DAYS,
} from './jobs.constants';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Jumlah baris yang dihapus satu putaran pembersihan. */
export interface CleanupResult {
  syncReceipts: number;
  refreshTokens: number;
}

/**
 * Pembersihan harian (kontrak S3 §7, NFR): `sync_receipts` dengan `createdAt` < now − 90 hari dan
 * `refresh_tokens` dengan `expiresAt` < now − 7 hari (token dicabut yang belum kedaluwarsa tetap
 * disimpan untuk deteksi pemakaian ulang). Cron 03:00 UTC, mematuhi `SCHEDULER_ENABLED`, satu pelari
 * lewat kunci advisory sendiri (`CLEANUP_LOCK_KEY`). Hapus per batch `CLEANUP_BATCH_SIZE` baris,
 * tiap batch commit sendiri, sampai habis.
 */
@Injectable()
export class CleanupService {
  private readonly logger = new Logger(CleanupService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  @Cron(CLEANUP_CRON, { name: 'daily-cleanup', timeZone: 'UTC' })
  async tick(): Promise<void> {
    if (!this.config.get('SCHEDULER_ENABLED', { infer: true })) return;
    try {
      await this.run(new Date());
    } catch (error) {
      this.logger.error(
        'Pembersihan harian gagal',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * Satu putaran pembersihan dengan `now` yang disuntik. `null` bila kunci dipegang pelari lain
   * (tidak ada yang dihapus). Tes memanggil ini langsung, tanpa cron.
   */
  async run(now: Date): Promise<CleanupResult | null> {
    const locked = await withAdvisoryLock(
      this.dataSource,
      CLEANUP_LOCK_KEY,
      async (): Promise<CleanupResult> => ({
        syncReceipts: await this.deleteOlderThan(
          SyncReceipt,
          'createdAt',
          new Date(now.getTime() - SYNC_RECEIPT_RETENTION_DAYS * DAY_MS),
        ),
        refreshTokens: await this.deleteOlderThan(
          RefreshToken,
          'expiresAt',
          new Date(now.getTime() - REFRESH_TOKEN_RETENTION_DAYS * DAY_MS),
        ),
      }),
    );
    if (!locked.acquired) return null;

    const { syncReceipts, refreshTokens } = locked.value;
    if (syncReceipts + refreshTokens > 0) {
      this.logger.log(
        `Pembersihan ${now.toISOString()}: syncReceipts=${syncReceipts} refreshTokens=${refreshTokens}`,
      );
    }
    return locked.value;
  }

  /** Hapus baris dengan `column` < `cutoff` per batch sampai habis; jumlah baris terhapus. */
  private async deleteOlderThan<T extends ObjectLiteral>(
    entity: EntityTarget<T>,
    column: keyof T & string,
    cutoff: Date,
  ): Promise<number> {
    const { tableName } = this.dataSource.getMetadata(entity);
    let total = 0;
    for (;;) {
      const { affected } = await this.dataSource
        .createQueryBuilder()
        .delete()
        .from(entity)
        .where(
          `"id" IN (SELECT "id" FROM "${tableName}" WHERE "${column}" < :cutoff LIMIT :limit)`,
          { cutoff, limit: CLEANUP_BATCH_SIZE },
        )
        .execute();
      total += affected ?? 0;
      if ((affected ?? 0) < CLEANUP_BATCH_SIZE) return total;
    }
  }
}
