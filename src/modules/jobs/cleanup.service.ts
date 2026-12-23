import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { EnvironmentVariables } from 'src/config/env.validation';
import { DataSource, EntityTarget, ObjectLiteral } from 'typeorm';
import { AdviceLog } from '../advice/entities/advice-log.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { NotificationLog } from '../notifications/entities/notification-log.entity';
import { SyncReceipt } from '../sync/entities/sync-receipt.entity';
import { withAdvisoryLock } from './advisory-lock';
import {
  ADVICE_LOG_RETENTION_DAYS,
  CLEANUP_BATCH_SIZE,
  CLEANUP_CRON,
  CLEANUP_LOCK_KEY,
  NOTIFICATION_LOG_RETENTION_DAYS,
  REFRESH_TOKEN_RETENTION_DAYS,
  SYNC_RECEIPT_RETENTION_DAYS,
} from './jobs.constants';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Jumlah baris yang dihapus satu putaran pembersihan. */
export interface CleanupResult {
  syncReceipts: number;
  refreshTokens: number;
  notificationLogs: number;
  adviceLogs: number;
}

/** Tanggal UTC `YYYY-MM-DD` dari `now` − `days` hari (batas kolom `date`). */
function utcDateDaysBefore(now: Date, days: number): string {
  return new Date(now.getTime() - days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Pembersihan harian (kontrak S3 §7, S4 §8, NFR): `sync_receipts` dengan `createdAt` < now − 90
 * hari, `refresh_tokens` dengan `expiresAt` < now − 7 hari (token dicabut yang belum kedaluwarsa
 * tetap disimpan untuk deteksi pemakaian ulang), `notification_log` dengan `sentOn` lebih dari 60
 * hari dan `advice_log` dengan `shownOn` lebih dari 180 hari sebelum tanggal UTC `now` (kolom
 * `date` tanggal lokal pengguna; selisih zona ≤ 1 hari tidak berarti untuk retensi sepanjang ini).
 * Cron 03:00 UTC, mematuhi `SCHEDULER_ENABLED`, satu pelari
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
        notificationLogs: await this.deleteOlderThan(
          NotificationLog,
          'sentOn',
          utcDateDaysBefore(now, NOTIFICATION_LOG_RETENTION_DAYS),
        ),
        adviceLogs: await this.deleteOlderThan(
          AdviceLog,
          'shownOn',
          utcDateDaysBefore(now, ADVICE_LOG_RETENTION_DAYS),
        ),
      }),
    );
    if (!locked.acquired) return null;

    const counts = Object.entries(locked.value);
    if (counts.some(([, deleted]) => deleted > 0)) {
      this.logger.log(
        `Pembersihan ${now.toISOString()}: ${counts.map(([key, deleted]) => `${key}=${deleted}`).join(' ')}`,
      );
    }
    return locked.value;
  }

  /**
   * Hapus baris dengan `column` < `cutoff` per batch sampai habis; jumlah baris terhapus. `cutoff`
   * `Date` untuk kolom `timestamptz`, `YYYY-MM-DD` untuk kolom `date`.
   */
  private async deleteOlderThan<T extends ObjectLiteral>(
    entity: EntityTarget<T>,
    column: keyof T & string,
    cutoff: Date | string,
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
