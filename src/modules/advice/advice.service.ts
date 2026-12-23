import { Injectable, Logger } from '@nestjs/common';
import { UnauthorizedException } from 'src/common/bases/exceptions/templates/unauthorized.exception';
import { lockUserWrites } from 'src/common/database/user-lock';
import { bigintTransformer } from 'src/common/transformers/bigint.transformer';
import {
  toLocalDate,
  type LocalDate,
} from 'src/shared/budget-engine/budget-engine';
import {
  DataSource,
  EntityManager,
  IsNull,
  LessThanOrEqual,
  MoreThanOrEqual,
  Not,
} from 'typeorm';
import { BudgetFixedItem } from '../budgets/entities/budget-fixed-item.entity';
import { Budget } from '../budgets/entities/budget.entity';
import { CategoryKind } from '../categories/enums/kind.enum';
import { DailyLimitStatus } from '../daily-limit/enums/daily-limit-status.enum';
import { SnapshotService } from '../daily-limit/snapshot.service';
import { RecurringRule } from '../recurring/entities/recurring-rule.entity';
import { RecurringRuleType } from '../recurring/enums/recurring-rule-type.enum';
import { addDays } from '../recurring/schedule';
import { TransactionSource } from '../transactions/enums/transaction-source.enum';
import { TransactionType } from '../transactions/enums/transaction-type.enum';
import { User } from '../users/entities/user.entity';
import { adviceNotFound } from './advice.exceptions';
import { AdviceLog } from './entities/advice-log.entity';
import { AdviceFeedback } from './enums/advice-feedback.enum';
import {
  ADVICE_RULE_CODES,
  AdviceRuleCode,
} from './enums/advice-rule-code.enum';
import { EvaluateAdviceResult } from './interfaces/evaluate-advice-result.interface';
import {
  ADVICE_MAX_PER_DAY,
  ADVICE_PRIORITY,
  AdviceCandidate,
  cooldownFrom,
  R01_RED_DAYS,
  R01_WINDOW_DAYS,
  R02_FROM_MINUTE,
  ruleR01,
  ruleR02,
  ruleR03,
  ruleR04,
  ruleR05,
  selectAdvice,
} from './rules';

/** Slot pagi: tick pertama jam lokal ≥ 00:10 (setelah snapshot 00:05, kontrak S4 §4.1). */
export const ADVICE_MORNING_FROM_MINUTE = 10;
/** Slot sore: tick pertama jam lokal ≥ 18:00 (R02). */
export const ADVICE_EVENING_FROM_MINUTE = R02_FROM_MINUTE;
/** Transaksi besar dihitung bila `updatedAt` dalam jendela ini sebelum `now`. */
export const ADVICE_LARGE_TRANSACTION_WINDOW_MS = 10 * 60_000;
/** Ukuran halaman pengguna (kursor `id`); pengguna tidak dimuat sekaligus. */
const USER_BATCH_SIZE = 100;

/** Baris halaman kandidat evaluasi. */
interface AdviceUser {
  id: string;
  timezone: string;
  trackingStartOn: LocalDate | null;
  /** Nominal terbesar pengeluaran fleksibel yang berubah ≤ 10 menit sebelum `now`; `null` = tidak ada. */
  recentMaxAmount: string | null;
}

/** Slot hari lokal `date` yang sudah selesai dievaluasi (penanda di memori proses). */
interface SlotState {
  date: LocalDate;
  morning: boolean;
  evening: boolean;
}

/** Formatter jam lokal per zona (hanya zona yang valid; daftar zona IANA terbatas). */
const clockFormats = new Map<string, Intl.DateTimeFormat>();

/** Menit sejak 00:00 waktu dinding `timeZone` pada `now`. Zona tak dikenal → `RangeError`. */
function localMinute(now: Date, timeZone: string): number {
  let format = clockFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
    });
    clockFormats.set(timeZone, format);
  }
  const parts = format.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value);
  return part('hour') * 60 + part('minute');
}

/**
 * Mesin saran F09 (kontrak S4 §4, §4.1, D-58): `GET /advice`, umpan balik, dan langkah worker
 * `evaluate`. Rumus di `rules.ts` (murni); service ini hanya menyiapkan data dan menulis
 * `advice_log`. Batas harian (limit, s, U_prev, F, N) dari `SnapshotService.compute`.
 */
@Injectable()
export class AdviceService {
  private readonly logger = new Logger(AdviceService.name);
  /**
   * Penanda slot per pengguna untuk hari lokalnya. Diganti utuh tiap putaran `evaluate` lengkap,
   * jadi hanya memuat pengguna kandidat putaran terakhir (tidak tumbuh tanpa batas). Restart
   * proses = evaluasi ulang, aman karena idempoten lewat `advice_log`.
   */
  private slots = new Map<string, SlotState>();

  constructor(
    private readonly dataSource: DataSource,
    private readonly snapshots: SnapshotService,
  ) {}

  // ── Endpoint (#36, #37) ──────────────────────────────────────────────────────

  /** Saran dengan `shownOn` = hari ini (zona pengguna), terbaru dulu; seri: prioritas. */
  async findToday(userId: string): Promise<AdviceLog[]> {
    const manager = this.dataSource.manager;
    const user = await manager.findOne(User, {
      select: { id: true, timezone: true },
      where: { id: userId },
    });
    if (!user) {
      // Token stateless milik akun yang sudah dihapus (D-20), seperti `GET /me`.
      throw new UnauthorizedException(
        'tokenInvalid',
        'Access token is invalid or expired.',
      );
    }
    const today = toLocalDate({
      instant: new Date().toISOString(),
      timeZone: user.timezone,
    });
    const rows = await manager.find(AdviceLog, {
      where: { userId, shownOn: today },
    });
    // Saran satu evaluasi ditulis dalam satu transaksi: `createdAt` sama, urutan = prioritas.
    return rows.sort(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() ||
        ADVICE_PRIORITY.indexOf(a.ruleCode) -
          ADVICE_PRIORITY.indexOf(b.ruleCode),
    );
  }

  /** Menimpa umpan balik saran milik `userId`; saran pengguna lain → 404. */
  async setFeedback(
    userId: string,
    id: string,
    feedback: AdviceFeedback,
  ): Promise<AdviceLog> {
    const manager = this.dataSource.manager;
    const { affected } = await manager.update(
      AdviceLog,
      { id, userId },
      { feedback, feedbackAt: new Date(), updatedBy: userId },
    );
    if (!affected) throw adviceNotFound();
    return manager.findOneByOrFail(AdviceLog, { id, userId });
  }

  // ── Worker (kontrak S4 §4.1, §8 langkah 4) ───────────────────────────────────

  /**
   * Langkah worker "evaluasi saran". Pengguna ber-anggaran dengan `income` di sekitar `now`
   * dimuat berhalaman (kursor `id`); per pengguna dievaluasi bila slot pagi (≥ 00:10 lokal) atau
   * sore (≥ 18:00 lokal) hari ini belum selesai, atau ada pengeluaran fleksibel yang berubah
   * ≤ 10 menit dengan `amount · 2 > limit` hari ini. Satu transaksi DB per pengguna di bawah
   * `lockUserWrites`; kegagalan satu pengguna (termasuk zona waktu tak dikenal) di-rollback,
   * dicatat, dan tidak menghentikan lainnya.
   */
  async evaluate(now: Date): Promise<EvaluateAdviceResult> {
    const total: EvaluateAdviceResult = { users: 0, created: 0, failed: 0 };
    const slots = new Map<string, SlotState>();
    let cursor: string | null = null;
    let complete = false;

    try {
      for (;;) {
        const page = await this.candidateUsers(now, cursor);
        for (const user of page) {
          try {
            const created = await this.evaluateUser(user, now, slots);
            if (created === null) continue;
            total.users += 1;
            total.created += created;
          } catch (error) {
            total.users += 1;
            total.failed += 1;
            this.logger.error(
              `Evaluasi saran gagal untuk userId=${user.id}`,
              error instanceof Error ? error.stack : String(error),
            );
          }
        }
        if (page.length < USER_BATCH_SIZE) {
          complete = true;
          return total;
        }
        cursor = page[page.length - 1].id;
      }
    } finally {
      if (complete) {
        this.slots = slots;
      } else {
        // Putaran terputus: pengguna yang belum dicapai mempertahankan penanda lamanya.
        for (const [userId, state] of slots) this.slots.set(userId, state);
      }
    }
  }

  /**
   * Kandidat satu halaman: punya anggaran ber-`income` yang periodenya bisa memuat hari ini di
   * zona mana pun (UTC−12..UTC+14), plus nominal pengeluaran fleksibel terbesar yang berubah
   * dalam 10 menit terakhir (indeks `(userId, updatedAt)`), sehingga pengguna tanpa slot jatuh
   * tempo dan tanpa transaksi besar tidak membutuhkan query lain.
   */
  private candidateUsers(
    now: Date,
    cursor: string | null,
  ): Promise<AdviceUser[]> {
    return this.dataSource.query<AdviceUser[]>(
      `SELECT u."id", u."timezone",
              to_char(u."trackingStartOn", 'YYYY-MM-DD') AS "trackingStartOn",
              (SELECT MAX(t."amount")
               FROM "transactions" t
               JOIN "categories" c ON c."id" = t."categoryId" AND c."userId" = t."userId"
               WHERE t."userId" = u."id"
                 AND t."updatedAt" > $2::timestamptz
                 AND t."updatedAt" <= $1::timestamptz
                 AND t."deletedAt" IS NULL
                 AND t."type" = $5
                 AND t."source" <> $6
                 AND c."kind" = $7) AS "recentMaxAmount"
       FROM "users" u
       WHERE ($3::uuid IS NULL OR u."id" > $3::uuid)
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
        new Date(
          now.getTime() - ADVICE_LARGE_TRANSACTION_WINDOW_MS,
        ).toISOString(),
        cursor,
        USER_BATCH_SIZE,
        TransactionType.EXPENSE,
        TransactionSource.ADJUSTMENT,
        CategoryKind.FLEXIBLE,
      ],
    );
  }

  /**
   * Jumlah saran yang ditulis untuk satu pengguna; `null` = tidak dievaluasi (slot hari ini
   * sudah selesai dan tidak ada transaksi besar kandidat). Penanda slot pengguna dibawa ke
   * `slots` dan ditandai selesai hanya setelah evaluasinya commit.
   */
  private async evaluateUser(
    user: AdviceUser,
    now: Date,
    slots: Map<string, SlotState>,
  ): Promise<number | null> {
    const previous = this.slots.get(user.id);
    // Zona tak dikenal melempar `RangeError` di sini dan hanya menggagalkan pengguna ini.
    const today = toLocalDate({
      instant: now.toISOString(),
      timeZone: user.timezone,
    });
    const minute = localMinute(now, user.timezone);

    const state: SlotState =
      previous?.date === today
        ? { ...previous }
        : { date: today, morning: false, evening: false };
    slots.set(user.id, state);
    const morning = minute >= ADVICE_MORNING_FROM_MINUTE && !state.morning;
    const evening = minute >= ADVICE_EVENING_FROM_MINUTE && !state.evening;
    const slotDue = morning || evening;
    if (!slotDue && user.recentMaxAmount === null) return null;

    const largeAmount = slotDue
      ? null
      : (bigintTransformer.from(user.recentMaxAmount) as number);
    const created = await this.dataSource.transaction((manager) =>
      this.evaluateLocked(manager, user, today, minute, largeAmount),
    );
    if (morning) state.morning = true;
    if (evening) state.evening = true;
    return created;
  }

  /**
   * Hitung dan tulis saran satu pengguna di bawah kunci tulis pengguna: kuota dan jeda dibaca
   * dulu (kuota penuh = tanpa query lain), lalu batas harian hari ini. `largeAmount` terisi =
   * dipicu transaksi besar saja: dilewati bila `largeAmount · 2 ≤ limit`.
   */
  private async evaluateLocked(
    manager: EntityManager,
    user: AdviceUser,
    today: LocalDate,
    minute: number,
    largeAmount: number | null,
  ): Promise<number> {
    const userId = user.id;
    await lockUserWrites(manager, userId);

    const shown = await manager.query<
      { ruleCode: AdviceRuleCode; today: boolean }[]
    >(
      `SELECT a."ruleCode", a."shownOn" = $3::date AS "today"
       FROM "advice_log" a
       WHERE a."userId" = $1 AND a."shownOn" >= $2::date AND a."deletedAt" IS NULL`,
      [userId, cooldownFrom(today), today],
    );
    const shownToday = shown.filter((row) => row.today).length;
    const recent = new Set(shown.map(({ ruleCode }) => ruleCode));
    if (
      shownToday >= ADVICE_MAX_PER_DAY ||
      recent.size === ADVICE_RULE_CODES.length
    ) {
      return 0;
    }

    const budget = await manager.findOne(Budget, {
      where: {
        userId,
        periodStart: LessThanOrEqual(today),
        periodEnd: MoreThanOrEqual(today),
      },
      order: { periodStart: 'DESC' },
    });
    if (!budget || budget.income === null) return 0;
    const computed = await this.snapshots.compute(
      userId,
      budget,
      today,
      manager,
    );
    if (!computed) return 0;
    const { values, result } = computed;
    if (largeAmount !== null && largeAmount * 2 <= result.limit) return 0;

    // Berurutan (satu koneksi transaksi); aturan yang sedang jeda tidak dihitung.
    const candidates: (AdviceCandidate | null)[] = [];
    if (!recent.has(AdviceRuleCode.R05)) {
      candidates.push(
        ruleR05({ envelopes: await this.envelopes(manager, budget, today) }),
      );
    }
    if (
      !recent.has(AdviceRuleCode.R01) &&
      (await this.redStreak(manager, user, today))
    ) {
      candidates.push(
        ruleR01({
          redStreak: true,
          categories: await this.categorySpending(manager, userId, today),
        }),
      );
    }
    if (!recent.has(AdviceRuleCode.R03)) {
      candidates.push(
        ruleR03({
          flexibleFund: values.flexibleFund,
          spentBeforeToday: values.spentBeforeToday,
          spentToday: values.spent,
          totalDays: values.totalDays,
          daysLeft: values.daysLeft,
        }),
      );
    }
    if (!recent.has(AdviceRuleCode.R04)) {
      candidates.push(await this.bills(manager, budget, today));
    }
    if (!recent.has(AdviceRuleCode.R02)) {
      candidates.push(
        ruleR02({
          localMinute: minute,
          limit: result.limit,
          spentToday: values.spent,
        }),
      );
    }

    const selected = selectAdvice({ candidates, recent, shownToday });
    if (selected.length === 0) return 0;
    const inserted = await manager
      .createQueryBuilder()
      .insert()
      .into(AdviceLog)
      .values(
        selected.map(({ ruleCode, message, amount }) => ({
          userId,
          ruleCode,
          message,
          amount,
          shownOn: today,
        })),
      )
      .orIgnore()
      .returning('id')
      .execute();
    return (inserted.raw as unknown[]).length;
  }

  /** R05: jatah periode berjalan per kategori fleksibel dan belanjanya s/d hari ini. */
  private async envelopes(
    manager: EntityManager,
    budget: Budget,
    today: LocalDate,
  ) {
    const rows = await manager.query<
      { name: string; allocation: string; used: string }[]
    >(
      `SELECT c."name", a."amount" AS "allocation",
              COALESCE(SUM(t."amount"), 0) AS "used"
       FROM "category_allocations" a
       JOIN "categories" c ON c."id" = a."categoryId" AND c."userId" = a."userId"
       LEFT JOIN "transactions" t
         ON t."userId" = a."userId"
        AND t."categoryId" = a."categoryId"
        AND t."deletedAt" IS NULL
        AND t."type" = $5
        AND t."source" <> $6
        AND t."occurredOn" >= $3::date
        AND t."occurredOn" <= $4::date
       WHERE a."budgetId" = $1 AND a."userId" = $2
         AND a."deletedAt" IS NULL
         AND c."kind" = $7
       GROUP BY a."id", c."name", a."amount"`,
      [
        budget.id,
        budget.userId,
        budget.periodStart,
        today,
        TransactionType.EXPENSE,
        TransactionSource.ADJUSTMENT,
        CategoryKind.FLEXIBLE,
      ],
    );
    return rows.map(({ name, allocation, used }) => ({
      name,
      allocation: bigintTransformer.from(allocation) as number,
      used: bigintTransformer.from(used) as number,
    }));
  }

  /**
   * R01: snapshot kemarin, H-2, H-3 ada, `date ≥ trackingStartOn`, dan semuanya merah (unik
   * `(userId, date)`: tiga baris merah = tiga tanggal). `trackingStartOn = null` → tidak dibaca.
   */
  private async redStreak(
    manager: EntityManager,
    { id, trackingStartOn }: AdviceUser,
    today: LocalDate,
  ): Promise<boolean> {
    if (trackingStartOn === null) return false;
    const [row] = await manager.query<{ red: number }[]>(
      `SELECT COUNT(*)::int AS "red"
       FROM "daily_snapshots" s
       WHERE s."userId" = $1
         AND s."deletedAt" IS NULL
         AND s."date" >= $2::date
         AND s."date" <= $3::date
         AND s."date" >= $4::date
         AND s."status" = $5`,
      [
        id,
        addDays(today, -R01_RED_DAYS),
        addDays(today, -1),
        trackingStartOn,
        DailyLimitStatus.RED,
      ],
    );
    return row.red === R01_RED_DAYS;
  }

  /** R01: belanja per kategori fleksibel H-7..H-1 (`recent`) dan H-14..H-8 (`previous`). */
  private async categorySpending(
    manager: EntityManager,
    userId: string,
    today: LocalDate,
  ) {
    const rows = await manager.query<
      { name: string; recent: string; previous: string }[]
    >(
      `SELECT c."name",
              COALESCE(SUM(t."amount") FILTER (WHERE t."occurredOn" >= $2::date), 0) AS "recent",
              COALESCE(SUM(t."amount") FILTER (WHERE t."occurredOn" < $2::date), 0) AS "previous"
       FROM "transactions" t
       JOIN "categories" c ON c."id" = t."categoryId" AND c."userId" = t."userId"
       WHERE t."userId" = $1
         AND t."deletedAt" IS NULL
         AND t."type" = $5
         AND t."source" <> $6
         AND c."kind" = $7
         AND t."occurredOn" >= $3::date
         AND t."occurredOn" <= $4::date
       GROUP BY c."id", c."name"`,
      [
        userId,
        addDays(today, -R01_WINDOW_DAYS),
        addDays(today, -2 * R01_WINDOW_DAYS),
        addDays(today, -1),
        TransactionType.EXPENSE,
        TransactionSource.ADJUSTMENT,
        CategoryKind.FLEXIBLE,
      ],
    );
    return rows.map(({ name, recent, previous }) => ({
      name,
      recent: bigintTransformer.from(recent) as number,
      previous: bigintTransformer.from(previous) as number,
    }));
  }

  /**
   * R04: aturan berulang `expense` berkategori tetap (termasuk yang dijeda, untuk kemunculan yang
   * sudah dijalankan hari ini) + butir tetap ber-`dueDay` anggaran ini.
   */
  private async bills(
    manager: EntityManager,
    budget: Budget,
    today: LocalDate,
  ): Promise<AdviceCandidate | null> {
    const rules = await manager.find(RecurringRule, {
      where: { userId: budget.userId, type: RecurringRuleType.EXPENSE },
      relations: { category: true },
    });
    const fixedItems = await manager.find(BudgetFixedItem, {
      where: {
        budgetId: budget.id,
        userId: budget.userId,
        dueDay: Not(IsNull()),
      },
    });
    return ruleR04({
      today,
      recurring: rules.filter(
        (rule) => rule.category?.kind === CategoryKind.FIXED,
      ),
      fixedItems: fixedItems.map(({ name, categoryId, amount, dueDay }) => ({
        name,
        categoryId,
        amount,
        dueDay: dueDay!,
      })),
    });
  }
}
