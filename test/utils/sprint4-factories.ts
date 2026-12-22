import { randomUUID } from 'node:crypto';
import { AdviceLog } from 'src/modules/advice/entities/advice-log.entity';
import { AdviceRuleCode } from 'src/modules/advice/enums/advice-rule-code.enum';
import { NotificationLog } from 'src/modules/notifications/entities/notification-log.entity';
import { PushSubscription } from 'src/modules/notifications/entities/push-subscription.entity';
import { NotificationKind } from 'src/modules/notifications/enums/notification-kind.enum';
import { DataSource, DeepPartial } from 'typeorm';

type UserOwned<T> = DeepPartial<T> & { userId: string };

/**
 * Saran R02 tanpa umpan balik pada 2027-01-01. Nilai eksplisit (termasuk `null`) tidak pernah
 * ditimpa, sehingga uji constraint bisa membangun baris yang sengaja tidak valid.
 */
export async function createAdviceLog(
  ds: DataSource,
  overrides: UserOwned<AdviceLog>,
): Promise<AdviceLog> {
  const repository = ds.getRepository(AdviceLog);
  return repository.save(
    repository.create({
      ruleCode: AdviceRuleCode.R02,
      message: 'Sisa Rp 50.000 hari ini bisa ditabung atau dibawa ke besok.',
      amount: 50_000,
      shownOn: '2027-01-01',
      feedback: null,
      feedbackAt: null,
      ...overrides,
    }),
  );
}

/** Langganan FCM dengan endpoint unik acak (endpoint unik global). */
export async function createPushSubscription(
  ds: DataSource,
  overrides: UserOwned<PushSubscription>,
): Promise<PushSubscription> {
  const repository = ds.getRepository(PushSubscription);
  return repository.save(
    repository.create({
      endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
      p256dh: `B${'p'.repeat(86)}`,
      auth: 'a'.repeat(22),
      userAgent: null,
      ...overrides,
    }),
  );
}

/** Peringatan 80% untuk tanggal lokal 2027-01-01. */
export async function createNotificationLog(
  ds: DataSource,
  overrides: UserOwned<NotificationLog>,
): Promise<NotificationLog> {
  const repository = ds.getRepository(NotificationLog);
  return repository.save(
    repository.create({
      kind: NotificationKind.LIMIT_80,
      refKey: '2027-01-01',
      sentOn: '2027-01-01',
      ...overrides,
    }),
  );
}
