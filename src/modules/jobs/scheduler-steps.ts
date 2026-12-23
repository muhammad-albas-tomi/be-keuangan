import { AdviceService } from '../advice/advice.service';
import { SnapshotService } from '../daily-limit/snapshot.service';
import { NotificationDispatchService } from '../notifications/dispatch/notification-dispatch.service';
import { RecurringService } from '../recurring/recurring.service';
import { UsersService } from '../users/users.service';
import { SchedulerStep } from './interfaces/scheduler-step.interface';

/**
 * Langkah tick berurutan (kontrak S3 §7, S4 §8): zona waktu tertunda dulu supaya langkah
 * berikutnya memakai zona efektif yang baru, lalu transaksi berulang sebelum snapshot supaya
 * transaksi yang jatuh tempo kemarin (catch-up) sudah ikut terhitung di snapshot kemarin. Saran
 * (R01 membaca snapshot) dan notifikasi (status hari ini, termasuk transaksi berulang hari ini)
 * berjalan setelahnya. Method dipanggil lewat properti saat langkah jalan (tidak di-bind), jadi
 * spy tes pada instance service tetap berlaku.
 */
export function schedulerSteps(
  users: UsersService,
  recurring: RecurringService,
  snapshots: SnapshotService,
  advice: AdviceService,
  notifications: NotificationDispatchService,
): SchedulerStep[] {
  return [
    {
      name: 'pending-timezones',
      run: async (now) => {
        const result = await users.applyPendingTimezones(now);
        return { done: result.applied, failed: result.failed, counts: result };
      },
    },
    {
      name: 'recurring-transactions',
      run: async (now) => {
        const result = await recurring.generateDue(now);
        // `skipped` ikut dihitung: aturan dimajukan dan `lastError` terisi, layak muncul di log.
        return {
          done: result.created + result.skipped,
          failed: result.failed,
          counts: { ...result },
        };
      },
    },
    {
      name: 'daily-snapshots',
      run: async (now) => {
        const result = await snapshots.generateMissing(now);
        return {
          done: result.created,
          failed: result.failed,
          counts: { ...result },
        };
      },
    },
    {
      name: 'advice',
      run: async (now) => {
        const result = await advice.evaluate(now);
        return {
          done: result.created,
          failed: result.failed,
          counts: { ...result },
        };
      },
    },
    {
      name: 'notifications',
      run: async (now) => {
        const result = await notifications.dispatch(now);
        // `failed` langkah = pengguna gagal; pengiriman gagal per langganan hanya di `counts`.
        return {
          done: result.notifications,
          failed: result.failedUsers,
          counts: { ...result },
        };
      },
    },
  ];
}
