import { Injectable } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { UnauthorizedException } from 'src/common/bases/exceptions/templates/unauthorized.exception';
import { lockUserWrites } from 'src/common/database/user-lock';
import { DataSource } from 'typeorm';
import { zonedIsoFormatter } from '../transactions/zoned-iso';
import { User } from '../users/entities/user.entity';
import { UpdateNotificationSettingsDto } from './dto/notification-settings.dto';
import { CreatePushSubscriptionDto } from './dto/push-subscription.dto';
import {
  ResponseNotificationSettingsDto,
  ResponsePushConfigDto,
  ResponsePushSubscriptionDto,
  ResponseTestNotificationDto,
} from './dto/response-notifications.dto';
import { PushSubscription } from './entities/push-subscription.entity';
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  NotificationSettings,
} from './interfaces/notification-settings.interface';
import { PushPayload } from './interfaces/push-payload.interface';
import {
  noPushSubscription,
  pushNotConfigured,
} from './notifications.exceptions';
import { VapidConfig } from './push/push-sender';
import { PushService } from './push/push.service';

/** Maks langganan push per pengguna (kontrak S4 §2); kelebihannya dihapus permanen. */
export const MAX_PUSH_SUBSCRIPTIONS = 10;

/** Muatan `POST /me/notifications/test` (kontrak S4 §2.1). */
export const TEST_PUSH_PAYLOAD: PushPayload = {
  kind: 'test',
  title: 'Notifikasi uji',
  body: 'Notifikasi Batas Harian sudah aktif di perangkat ini.',
  url: '/',
  tag: 'test',
};

/** Hasil upsert langganan; `created` dari `xmax = 0` (baris baru, bukan hasil `DO UPDATE`). */
interface UpsertedSubscription {
  id: string;
  endpoint: string;
  userAgent: string | null;
  createdAt: Date;
  created: boolean;
}

export interface SubscribeResult {
  subscription: ResponsePushSubscriptionDto;
  /** `true` = endpoint baru (201); `false` = endpoint sudah ada, diperbarui/dipindahkan (200). */
  created: boolean;
}

/** Token valid tetapi akun sudah dihapus (D-20) → 401 `tokenInvalid`, sama dengan `GET /me`. */
const tokenInvalid = (): UnauthorizedException =>
  new UnauthorizedException(
    'tokenInvalid',
    'Access token is invalid or expired.',
  );

/**
 * Pengaturan notifikasi dan langganan Web Push (F10-2, F10-3, kontrak S4 §2 #30–#35). `userId`
 * selalu dari token; langganan pengguna lain tidak pernah terbaca atau terhapus lewat rute ini.
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly vapidConfig: VapidConfig,
    private readonly pushService: PushService,
  ) {}

  getPushConfig(): ResponsePushConfigDto {
    return plainToInstance(
      ResponsePushConfigDto,
      { vapidPublicKey: this.vapidConfig.details()?.publicKey ?? null },
      { excludeExtraneousValues: true },
    );
  }

  /** Kunci yang hilang dari kolom diisi default; kunci asing dibuang DTO respons. */
  async getSettings(userId: string): Promise<ResponseNotificationSettingsDto> {
    const user = await this.dataSource.getRepository(User).findOne({
      select: { id: true, notificationSettings: true },
      where: { id: userId },
    });
    if (!user) throw tokenInvalid();
    return plainToInstance(
      ResponseNotificationSettingsDto,
      { ...DEFAULT_NOTIFICATION_SETTINGS, ...user.notificationSettings },
      { excludeExtraneousValues: true },
    );
  }

  /** Menimpa seluruh pengaturan; hanya kunci `NotificationSettings` yang disimpan. */
  async updateSettings(
    userId: string,
    dto: UpdateNotificationSettingsDto,
  ): Promise<ResponseNotificationSettingsDto> {
    const { limit80, limit100, dailySummary, summaryHour, billReminder } = dto;
    const settings: NotificationSettings = {
      limit80,
      limit100,
      dailySummary,
      summaryHour,
      billReminder,
    };
    const { affected } = await this.dataSource
      .getRepository(User)
      .update({ id: userId }, { notificationSettings: settings });
    if (!affected) throw tokenInvalid();
    return plainToInstance(ResponseNotificationSettingsDto, settings, {
      excludeExtraneousValues: true,
    });
  }

  /**
   * Upsert atomik pada `endpoint` (unik global): baris baru, atau baris lama diperbarui dan
   * dipindahkan ke pengguna ini. Di bawah kunci tulis per pengguna, sehingga dua pendaftaran
   * serentak milik pengguna yang sama berurutan dan batas `MAX_PUSH_SUBSCRIPTIONS` selalu benar:
   * kelebihan dihapus mulai yang paling lama tidak didaftarkan (`updatedAt`), tidak pernah baris
   * yang baru saja didaftarkan.
   */
  async subscribe(
    userId: string,
    dto: CreatePushSubscriptionDto,
  ): Promise<SubscribeResult> {
    if (!this.pushService.isConfigured()) throw pushNotConfigured();

    return this.dataSource.transaction(async (manager) => {
      await lockUserWrites(manager, userId);
      const user = await manager.findOne(User, {
        select: { id: true, timezone: true },
        where: { id: userId },
      });
      if (!user) throw tokenInvalid();

      const [row] = await manager.query<UpsertedSubscription[]>(
        `INSERT INTO "push_subscriptions" ("userId", "endpoint", "p256dh", "auth", "userAgent")
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT ("endpoint") DO UPDATE SET
           "userId" = EXCLUDED."userId",
           "p256dh" = EXCLUDED."p256dh",
           "auth" = EXCLUDED."auth",
           "userAgent" = EXCLUDED."userAgent",
           "updatedAt" = now()
         RETURNING "id", "endpoint", "userAgent", "createdAt", ("xmax" = 0) AS "created"`,
        [
          userId,
          dto.endpoint,
          dto.keys.p256dh,
          dto.keys.auth,
          dto.userAgent ?? null,
        ],
      );

      // `"userId" = $1` juga di luar subquery: bila baris berpindah pemilik secara serentak,
      // Postgres mengevaluasi ulang kondisi luar atas versi terbaru dan tidak menghapusnya.
      await manager.query(
        `DELETE FROM "push_subscriptions"
         WHERE "userId" = $1 AND "id" IN (
           SELECT "id" FROM "push_subscriptions"
           WHERE "userId" = $1 AND "id" <> $2
           ORDER BY "updatedAt" DESC, "createdAt" DESC, "id" DESC
           OFFSET $3
         )`,
        [userId, row.id, MAX_PUSH_SUBSCRIPTIONS - 1],
      );

      const subscription = plainToInstance(
        ResponsePushSubscriptionDto,
        {
          id: row.id,
          endpoint: row.endpoint,
          userAgent: row.userAgent,
          createdAt: zonedIsoFormatter(user.timezone)(row.createdAt),
        },
        { excludeExtraneousValues: true },
      );
      return { subscription, created: row.created };
    });
  }

  /** Idempoten: endpoint tidak ada atau milik pengguna lain = tidak ada yang dihapus. */
  async unsubscribe(userId: string, endpoint: string): Promise<void> {
    await this.dataSource
      .getRepository(PushSubscription)
      .delete({ userId, endpoint });
  }

  /** Kirim `TEST_PUSH_PAYLOAD` ke semua langganan pengguna. */
  async sendTest(userId: string): Promise<ResponseTestNotificationDto> {
    if (!this.pushService.isConfigured()) throw pushNotConfigured();
    const result = await this.pushService.send(userId, TEST_PUSH_PAYLOAD);
    if (result.sent + result.removed + result.failed === 0) {
      throw noPushSubscription();
    }
    return plainToInstance(ResponseTestNotificationDto, result, {
      excludeExtraneousValues: true,
    });
  }
}
