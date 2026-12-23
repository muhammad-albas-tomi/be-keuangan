import { Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { PushSender, VapidConfig, WebPushSender } from './push/push-sender';
import { PushService } from './push/push.service';

/**
 * Notifikasi (F10-2, F10-3): `/push/config`, `/me/notification-settings`,
 * `/me/push-subscriptions`, `/me/notifications/test`, dan `PushService` (diekspor untuk pengiriman
 * terjadwal). `PushSender` = token DI pengirim HTTP; e2e menggantinya tanpa jaringan. Query lewat
 * `DataSource`/`EntityManager`, tanpa `forFeature`.
 */
@Module({
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    PushService,
    VapidConfig,
    { provide: PushSender, useClass: WebPushSender },
  ],
  exports: [PushService],
})
export class NotificationsModule {}
