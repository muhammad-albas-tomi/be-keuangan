import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { RequestOptions } from 'web-push';
import {
  PushPayload,
  PushSendResult,
} from '../interfaces/push-payload.interface';
import { PushSubscription } from '../entities/push-subscription.entity';
import { PushSender, VapidConfig } from './push-sender';

/** Umur pesan di layanan push bila perangkat offline (kontrak S4 §2.1): 6 jam. */
export const PUSH_TTL_SECONDS = 6 * 60 * 60;
/** Timeout soket per permintaan ke layanan push. */
export const PUSH_TIMEOUT_MS = 10_000;
/** Maks permintaan ke layanan push yang berjalan bersamaan per `send`. */
export const PUSH_MAX_PARALLEL = 10;

/** Satu langganan beserta versi barisnya (`xmin`) saat dibaca. */
interface SubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  version: string;
}

type Outcome = keyof PushSendResult;

/** Host saja untuk log: endpoint lengkap memuat token perangkat. */
function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return 'invalid';
  }
}

/** Ringkasan error tanpa pesan bebas (bisa memuat URL lengkap): kode Node atau nama kelas. */
function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const { code } = error as NodeJS.ErrnoException;
  return typeof code === 'string' ? code : error.name;
}

/**
 * Pengiriman Web Push ke semua langganan seorang pengguna (kontrak S4 §2.1). At-most-once
 * (K-S4-8): tidak ada percobaan ulang. Dipakai `POST /me/notifications/test` dan slice pengiriman
 * notifikasi terjadwal (yang wajib memeriksa `isConfigured()` sebelum mengklaim log).
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly vapidConfig: VapidConfig,
    private readonly sender: PushSender,
  ) {}

  /** `false` = `VAPID_*` kosong, Web Push mati. */
  isConfigured(): boolean {
    return this.vapidConfig.details() !== null;
  }

  /**
   * Kirim `payload` ke setiap langganan `userId`, maks `PUSH_MAX_PARALLEL` sekaligus. 2xx → `sent`;
   * 404/410 → langganan dihapus (`removed`); selain itu → `failed`, dicatat tanpa endpoint lengkap,
   * kunci, atau isi pesan. Tidak pernah melempar karena kegagalan satu langganan. Web Push mati →
   * tidak mengirim apa pun, hasil nol semua.
   */
  async send(userId: string, payload: PushPayload): Promise<PushSendResult> {
    const result: PushSendResult = { sent: 0, removed: 0, failed: 0 };
    const vapidDetails = this.vapidConfig.details();
    if (!vapidDetails) {
      this.logger.warn(`Push dilewati untuk userId=${userId}: VAPID kosong`);
      return result;
    }

    const subscriptions = await this.dataSource.query<SubscriptionRow[]>(
      `SELECT "id", "endpoint", "p256dh", "auth", "xmin"::text AS "version"
       FROM "push_subscriptions"
       WHERE "userId" = $1
       ORDER BY "updatedAt" DESC, "id"`,
      [userId],
    );
    if (subscriptions.length === 0) return result;

    const body = JSON.stringify(payload);
    const options: RequestOptions = {
      vapidDetails,
      TTL: PUSH_TTL_SECONDS,
      urgency: 'normal',
      timeout: PUSH_TIMEOUT_MS,
    };

    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < subscriptions.length) {
        const subscription = subscriptions[next++];
        const outcome = await this.deliver(userId, subscription, body, options);
        result[outcome] += 1;
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(PUSH_MAX_PARALLEL, subscriptions.length) },
        worker,
      ),
    );
    return result;
  }

  /** Kirim ke satu langganan; semua error ditangkap dan dipetakan ke hasil. */
  private async deliver(
    userId: string,
    { id, endpoint, p256dh, auth, version }: SubscriptionRow,
    body: string,
    options: RequestOptions,
  ): Promise<Outcome> {
    const context = `userId=${userId} subscriptionId=${id} host=${endpointHost(endpoint)}`;
    let status: number;
    try {
      status = await this.sender.send(
        { endpoint, keys: { p256dh, auth } },
        body,
        options,
      );
    } catch (error) {
      this.logger.warn(`Push gagal (${errorKind(error)}): ${context}`);
      return 'failed';
    }

    if (status >= 200 && status < 300) return 'sent';
    if (status !== 404 && status !== 410) {
      this.logger.warn(`Push ditolak (HTTP ${status}): ${context}`);
      return 'failed';
    }

    // Langganan kedaluwarsa/dicabut. Hapus hanya versi baris yang dibaca: bila endpoint sudah
    // didaftarkan ulang (kunci baru) atau berpindah pemilik sejak dibaca, `xmin` berubah dan
    // barisnya dipertahankan (Postgres mengevaluasi ulang kondisi atas versi baris terbaru).
    try {
      const { affected } = await this.dataSource
        .createQueryBuilder()
        .delete()
        .from(PushSubscription)
        .where('id = :id AND "userId" = :userId AND xmin::text = :version', {
          id,
          userId,
          version,
        })
        .execute();
      if (affected) return 'removed';
    } catch (error) {
      this.logger.error(
        `Gagal menghapus langganan push kedaluwarsa (${errorKind(error)}): ${context}`,
      );
      return 'failed';
    }
    this.logger.warn(
      `Push HTTP ${status}, langganan tidak dihapus karena sudah didaftarkan ulang: ${context}`,
    );
    return 'failed';
  }
}
