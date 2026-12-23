import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import { NotificationSettings } from '../interfaces/notification-settings.interface';
import { PushSendResult } from '../interfaces/push-payload.interface';

/** `NotificationSettings` kontrak S4 §2 (#31, #32). */
export class ResponseNotificationSettingsDto implements NotificationSettings {
  @ApiProperty({ example: true })
  @Expose()
  limit80: boolean;

  @ApiProperty({ example: true })
  @Expose()
  limit100: boolean;

  @ApiProperty({ example: true })
  @Expose()
  dailySummary: boolean;

  @ApiProperty({ minimum: 0, maximum: 23, example: 20 })
  @Expose()
  summaryHour: number;

  @ApiProperty({ example: true })
  @Expose()
  billReminder: boolean;
}

/** `PushConfigDto` kontrak S4 §2 (#30). */
export class ResponsePushConfigDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Kunci publik VAPID base64url untuk `applicationServerKey`; null = Web Push belum dikonfigurasi di server',
  })
  @Expose()
  vapidPublicKey: string | null;
}

/** `PushSubscriptionDto` kontrak S4 §2 (#33). Tanpa `p256dh`/`auth`. */
export class ResponsePushSubscriptionDto {
  @ApiProperty({ format: 'uuid' })
  @Expose()
  id: string;

  @ApiProperty({ example: 'https://fcm.googleapis.com/fcm/send/dXyZ:APA91b' })
  @Expose()
  endpoint: string;

  @ApiProperty({ type: String, nullable: true })
  @Expose()
  userAgent: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2026-12-22T09:15:00.000+07:00',
    description: 'ISO 8601 ber-offset zona efektif pengguna',
  })
  @Expose()
  createdAt: string;
}

/** `TestNotificationDto` kontrak S4 §2 (#35). */
export class ResponseTestNotificationDto implements PushSendResult {
  @ApiProperty({ description: 'Diterima layanan push (2xx)' })
  @Expose()
  sent: number;

  @ApiProperty({
    description: 'Layanan push membalas 404/410; langganan dihapus',
  })
  @Expose()
  removed: number;

  @ApiProperty({ description: 'Gagal lain; tidak diulang' })
  @Expose()
  failed: number;
}
