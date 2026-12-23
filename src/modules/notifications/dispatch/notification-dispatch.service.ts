import { Injectable, Logger } from '@nestjs/common';
import {
  toLocalDate,
  type LocalDate,
} from 'src/shared/budget-engine/budget-engine';
import { DataSource, LessThanOrEqual, MoreThanOrEqual } from 'typeorm';
import { Budget } from '../../budgets/entities/budget.entity';
import { SnapshotService } from '../../daily-limit/snapshot.service';
import { RecurringService } from '../../recurring/recurring.service';
import { NotificationKind } from '../enums/notification-kind.enum';
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  NotificationSettings,
} from '../interfaces/notification-settings.interface';
import { PushPayload } from '../interfaces/push-payload.interface';
import { PushService } from '../push/push.service';
import {
  inBillReminderWindow,
  inSummaryWindow,
  LIMIT_TRIGGER_WINDOW_MS,
  limitState,
} from './dispatch-rules';
import {
  billsPayload,
  limitPayload,
  summaryPayload,
} from './notification-messages';

/** Ukuran halaman kandidat (kursor `id`); pengguna tidak dimuat sekaligus. */
const USER_BATCH_SIZE = 100;
/**
 * Pengguna yang diproses bersamaan. Tiap pengguna memakai paling banyak satu koneksi pool pada satu
 * waktu (query berurutan, tanpa transaksi saat HTTP), jadi 4 aman untuk pool pg bawaan (10) sambil
 * mencegah satu layanan push yang lambat memperpanjang tick untuk semua pengguna.
 */
export const DISPATCH_CONCURRENCY = 4;
/** `GET /recurring/upcoming?days=3`: butir hari ini, besok, dan 2 hari lagi (`remind` ≤ 2 hari). */
const BILL_REMINDER_DAYS = 3;

/** Hasil satu putaran `dispatch` (log langkah worker). */
export interface DispatchResult {
  /** Kandidat yang diperiksa (berlangganan, ber-`income` di sekitar `now`). */
  users: number;
  /** Notifikasi yang diklaim lalu dikirim (satu per jenis per pengguna). */
  notifications: number;
  /** Pengiriman per langganan yang diterima layanan push. */
  sent: number;
  /** Langganan yang dihapus karena 404/410. */
  removed: number;
  /** Pengiriman per langganan yang gagal (tidak diulang). */
  failed: number;
  /** Pengguna yang gagal diproses (mis. zona waktu tak dikenal); pengguna lain tetap jalan. */
  failedUsers: number;
}

interface DispatchUser {
  id: string;
  timezone: string;
  notificationSettings: Partial<NotificationSettings> | null;
  /** Ada transaksi (termasuk terhapus) dengan `updatedAt` dalam 10 menit terakhir. */
  recentChange: boolean;
}

interface Claim {
  kind: NotificationKind;
  refKey: string;
}

/** Formatter jam lokal per zona (daftar zona IANA terbatas). */
const hourFormats = new Map<string, Intl.DateTimeFormat>();

/** Jam dinding 0..23 di `timeZone` pada `now`. Zona tak dikenal → `RangeError`. */
function localHour(now: Date, timeZone: string): number {
  let format = hourFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      hour: '2-digit',
    });
    hourFormats.set(timeZone, format);
  }
  return Number(
    format.formatToParts(now).find(({ type }) => type === 'hour')?.value,
  );
}

/**
 * Langkah worker "pengiriman notifikasi" (kontrak S4 §3, §8 langkah 5; D-55, D-59). At-most-once:
 * tiap notifikasi diklaim di `notification_log` (`ON CONFLICT DO NOTHING RETURNING`, commit) SEBELUM
 * dikirim, hanya pemenang klaim yang mengirim, dan kegagalan kirim tidak diulang. Tidak ada
 * transaksi atau kunci DB yang dipegang selama HTTP.
 */
@Injectable()
export class NotificationDispatchService {
  private readonly logger = new Logger(NotificationDispatchService.name);
  private disabledLogged = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly push: PushService,
    private readonly snapshots: SnapshotService,
    private readonly recurring: RecurringService,
  ) {}

  /**
   * Satu putaran untuk semua kandidat pada `now`. VAPID kosong → dilewati seluruhnya tanpa klaim
   * (dicatat sekali per proses). Kandidat dimuat berhalaman dan diproses `DISPATCH_CONCURRENCY`
   * sekaligus; kegagalan satu pengguna dicatat dan tidak menghentikan lainnya.
   */
  async dispatch(now: Date): Promise<DispatchResult> {
    const total: DispatchResult = {
      users: 0,
      notifications: 0,
      sent: 0,
      removed: 0,
      failed: 0,
      failedUsers: 0,
    };
    if (!this.push.isConfigured()) {
      if (!this.disabledLogged) {
        this.disabledLogged = true;
        this.logger.warn(
          'Pengiriman notifikasi dilewati: VAPID tidak dikonfigurasi',
        );
      }
      return total;
    }

    let cursor: string | null = null;
    for (;;) {
      const page = await this.candidates(now, cursor);
      let next = 0;
      const worker = async (): Promise<void> => {
        while (next < page.length) {
          const user = page[next++];
          total.users += 1;
          try {
            await this.dispatchUser(user, now, total);
          } catch (error) {
            total.failedUsers += 1;
            this.logger.error(
              `Pengiriman notifikasi gagal untuk userId=${user.id}`,
              error instanceof Error ? error.stack : String(error),
            );
          }
        }
      };
      await Promise.all(
        Array.from(
          { length: Math.min(DISPATCH_CONCURRENCY, page.length) },
          worker,
        ),
      );
      if (page.length < USER_BATCH_SIZE) return total;
      cursor = page[page.length - 1].id;
    }
  }

  /**
   * Satu halaman kandidat: punya ≥ 1 langganan dan anggaran ber-`income` yang periodenya bisa memuat
   * hari ini di zona mana pun (UTC−12..UTC+14; dipastikan per pengguna). `recentChange` memakai
   * indeks `(userId, updatedAt)` dan sengaja tidak menyaring `deletedAt` (hapus juga memicu).
   */
  private candidates(
    now: Date,
    cursor: string | null,
  ): Promise<DispatchUser[]> {
    return this.dataSource.query<DispatchUser[]>(
      `SELECT u."id", u."timezone", u."notificationSettings",
              EXISTS (
                SELECT 1 FROM "transactions" t
                WHERE t."userId" = u."id"
                  AND t."updatedAt" > $2::timestamptz
                  AND t."updatedAt" <= $1::timestamptz
              ) AS "recentChange"
       FROM "users" u
       WHERE ($3::uuid IS NULL OR u."id" > $3::uuid)
         AND EXISTS (SELECT 1 FROM "push_subscriptions" p WHERE p."userId" = u."id")
         AND EXISTS (
           SELECT 1 FROM "budgets" b
           WHERE b."userId" = u."id"
             AND b."deletedAt" IS NULL
             AND b."income" IS NOT NULL
             AND b."periodStart" <= (($1::timestamptz AT TIME ZONE 'UTC') + interval '14 hours')::date
             AND b."periodEnd" >= (($1::timestamptz AT TIME ZONE 'UTC') - interval '12 hours')::date
         )
       ORDER BY u."id"
       LIMIT $4`,
      [
        now.toISOString(),
        new Date(now.getTime() - LIMIT_TRIGGER_WINDOW_MS).toISOString(),
        cursor,
        USER_BATCH_SIZE,
      ],
    );
  }

  /** Klaim lalu kirim notifikasi yang jatuh tempo untuk satu pengguna; hasil ditambahkan ke `total`. */
  private async dispatchUser(
    user: DispatchUser,
    now: Date,
    total: DispatchResult,
  ): Promise<void> {
    const userId = user.id;
    // Zona tak dikenal melempar `RangeError` di sini dan hanya menggagalkan pengguna ini.
    const today = toLocalDate({
      instant: now.toISOString(),
      timeZone: user.timezone,
    });
    const hour = localHour(now, user.timezone);
    const settings: NotificationSettings = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      ...user.notificationSettings,
    };

    let limitDue = user.recentChange && (settings.limit80 || settings.limit100);
    let summaryDue =
      settings.dailySummary && inSummaryWindow(hour, settings.summaryHour);
    let billsDue = settings.billReminder && inBillReminderWindow(hour);
    if (!limitDue && !summaryDue && !billsDue) return;

    // Klaim hari ini dibaca dulu: jenis yang sudah terkirim tidak menghitung ulang batas harian.
    const claimedToday = await this.claimedToday(userId, today);
    limitDue &&= !claimedToday.has(NotificationKind.LIMIT_100);
    summaryDue &&= !claimedToday.has(NotificationKind.DAILY_SUMMARY);
    billsDue &&= !claimedToday.has(NotificationKind.BILL_REMINDER);
    if (!limitDue && !summaryDue && !billsDue) return;

    const budget = await this.dataSource.manager.findOne(Budget, {
      where: {
        userId,
        periodStart: LessThanOrEqual(today),
        periodEnd: MoreThanOrEqual(today),
      },
      order: { periodStart: 'DESC' },
    });
    if (!budget || budget.income === null) return;

    const outgoing: PushPayload[] = [];
    if (limitDue || summaryDue) {
      const computed = await this.snapshots.compute(userId, budget, today);
      if (!computed) return;
      const limit = computed.result.limit;
      const spent = computed.values.spent;

      if (limitDue) {
        const payload = await this.claimLimit(
          userId,
          today,
          settings,
          spent,
          limit,
        );
        if (payload) outgoing.push(payload);
      }
      if (summaryDue) {
        const won = await this.claim(userId, today, [
          { kind: NotificationKind.DAILY_SUMMARY, refKey: today },
        ]);
        if (won.size > 0) outgoing.push(summaryPayload(today, spent, limit));
      }
    }
    if (billsDue) {
      const payload = await this.claimBills(userId, today, now);
      if (payload) outgoing.push(payload);
    }

    // Klaim sudah commit; kirim di luar transaksi. `send` tidak melempar per langganan.
    for (const payload of outgoing) {
      const result = await this.push.send(userId, payload);
      total.notifications += 1;
      total.sent += result.sent;
      total.removed += result.removed;
      total.failed += result.failed;
    }
  }

  /**
   * 100% (jenis aktif) → klaim `limit100` sekaligus menandai `limit80`; selain itu 80% (jenis aktif)
   * → klaim `limit80`. `limit100` dimatikan tetapi `limit80` aktif: 80% tetap boleh terkirim.
   */
  private async claimLimit(
    userId: string,
    today: LocalDate,
    settings: NotificationSettings,
    spent: number,
    limit: number,
  ): Promise<PushPayload | null> {
    const { near, over } = limitState(spent, limit);
    if (over && settings.limit100) {
      const won = await this.claim(userId, today, [
        { kind: NotificationKind.LIMIT_100, refKey: today },
        { kind: NotificationKind.LIMIT_80, refKey: today },
      ]);
      return won.has(`${NotificationKind.LIMIT_100}|${today}`)
        ? limitPayload(NotificationKind.LIMIT_100, today, spent, limit)
        : null;
    }
    if (near && settings.limit80) {
      const won = await this.claim(userId, today, [
        { kind: NotificationKind.LIMIT_80, refKey: today },
      ]);
      return won.size > 0
        ? limitPayload(NotificationKind.LIMIT_80, today, spent, limit)
        : null;
    }
    return null;
  }

  /**
   * Satu pengingat per pengguna per hari lokal untuk butir `remind` yang belum pernah diklaim
   * (`ruleId:dueOn`). Cek "sudah ada pengingat hari ini" dan klaim semua butir yang diwakili
   * berada di satu transaksi pendek di bawah kunci advisory per pengguna, sehingga dua putaran
   * serentak tidak mengirim dua pengingat berbeda pada hari yang sama.
   */
  private async claimBills(
    userId: string,
    today: LocalDate,
    now: Date,
  ): Promise<PushPayload | null> {
    const items = (
      await this.recurring.upcoming(userId, BILL_REMINDER_DAYS, now)
    ).filter(({ remind }) => remind);
    if (items.length === 0) return null;

    const won = await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('notification-bills:' || $1, 0))`,
        [userId],
      );
      const [{ sent }] = await manager.query<{ sent: boolean }[]>(
        `SELECT EXISTS (
           SELECT 1 FROM "notification_log"
           WHERE "userId" = $1 AND "kind" = $2 AND "sentOn" = $3::date
         ) AS "sent"`,
        [userId, NotificationKind.BILL_REMINDER, today],
      );
      if (sent) return new Set<string>();
      return this.claim(
        userId,
        today,
        items.map(({ ruleId, dueOn }) => ({
          kind: NotificationKind.BILL_REMINDER,
          refKey: `${ruleId}:${dueOn}`,
        })),
        manager,
      );
    });

    const claimed = items.filter(({ ruleId, dueOn }) =>
      won.has(`${NotificationKind.BILL_REMINDER}|${ruleId}:${dueOn}`),
    );
    return claimed.length > 0 ? billsPayload(today, claimed) : null;
  }

  /** Jenis yang sudah diklaim untuk hari lokal `today` (tagihan: ada butir dengan `sentOn` hari ini). */
  private async claimedToday(
    userId: string,
    today: LocalDate,
  ): Promise<Set<NotificationKind>> {
    const rows = await this.dataSource.query<{ kind: NotificationKind }[]>(
      `SELECT DISTINCT "kind" FROM "notification_log"
       WHERE "userId" = $1
         AND ("refKey" = $2 OR ("kind" = $3 AND "sentOn" = $2::date))`,
      [userId, today, NotificationKind.BILL_REMINDER],
    );
    return new Set(rows.map(({ kind }) => kind));
  }

  /**
   * `INSERT … ON CONFLICT ("userId", "kind", "refKey") DO NOTHING RETURNING`: kunci `kind|refKey`
   * yang dimenangkan pemanggil ini. Tanpa `manager` = auto-commit (klaim sudah tahan lama saat
   * fungsi kembali).
   */
  private async claim(
    userId: string,
    today: LocalDate,
    claims: Claim[],
    manager = this.dataSource.manager,
  ): Promise<Set<string>> {
    const rows = await manager.query<Claim[]>(
      `INSERT INTO "notification_log" ("userId", "kind", "refKey", "sentOn")
       SELECT $1, c."kind", c."refKey", $2::date
       FROM unnest($3::varchar[], $4::varchar[]) AS c("kind", "refKey")
       ON CONFLICT ("userId", "kind", "refKey") DO NOTHING
       RETURNING "kind", "refKey"`,
      [
        userId,
        today,
        claims.map(({ kind }) => kind),
        claims.map(({ refKey }) => refKey),
      ],
    );
    return new Set(rows.map(({ kind, refKey }) => `${kind}|${refKey}`));
  }
}
