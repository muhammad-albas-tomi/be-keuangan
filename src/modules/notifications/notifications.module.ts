import { Module } from '@nestjs/common';
import { DailyLimitModule } from '../daily-limit/daily-limit.module';
import { RecurringModule } from '../recurring/recurring.module';
import { NotificationDispatchService } from './dispatch/notification-dispatch.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { PushSender, VapidConfig, WebPushSender } from './push/push-sender';
import { PushService } from './push/push.service';

/**
 * Notifikasi (F10-2, F10-3): `/push/config`, `/me/notification-settings`,
 * `/me/push-subscriptions`, `/me/notifications/test`, `PushService`, dan
 * `NotificationDispatchService` (langkah worker 5, diekspor untuk `JobsModule`). `PushSender` =
 * token DI pengirim HTTP; e2e menggantinya tanpa jaringan. Query lewat `DataSource`/`EntityManager`,
 * tanpa `forFeature`. Batas harian dari `SnapshotService`, butir tagihan dari `RecurringService`.
 */
@Module({
  imports: [DailyLimitModule, RecurringModule],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    PushService,
    VapidConfig,
    { provide: PushSender, useClass: WebPushSender },
    NotificationDispatchService,
  ],
  exports: [PushService, NotificationDispatchService],
})
export class NotificationsModule {}
