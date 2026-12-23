import { Injectable, Logger } from '@nestjs/common';
import { lockUserWrites } from 'src/common/database/user-lock';
import {
  dailyLimit,
  dailySnapshot,
  periodProgress,
  toLocalDate,
  type DailyLimit,
  type LocalDate,
  type Status,
} from 'src/shared/budget-engine/budget-engine';
import {
  DataSource,
  EntityManager,
  LessThanOrEqual,
  MoreThanOrEqual,
} from 'typeorm';
import { BudgetsService } from '../budgets/budgets.service';
import { Budget } from '../budgets/entities/budget.entity';
import { TransactionsService } from '../transactions/transactions.service';
import { DailySnapshot } from './entities/daily-snapshot.entity';
import { DailyLimitStatus } from './enums/daily-limit-status.enum';
import {
  GenerateMissingResult,
  SnapshotValues,
} from './interfaces/snapshot-values.interface';

/** Snapshot tanggal D baru dibuat setelah 00:05 lokal hari D + 1 (kontrak S3 §7.3). */
const SNAPSHOT_DELAY_MS = 5 * 60_000;
/** Penyusulan maks per pengguna per pemanggilan (D-39). */
export const SNAPSHOT_MAX_DATES_PER_USER = 62;
/** Ukuran halaman pengguna (kursor `id`); pengguna tidak dimuat sekaligus. */
const USER_BATCH_SIZE = 100;

const STATUS: Record<Status, DailyLimitStatus> = {
  green: DailyLimitStatus.GREEN,
  yellow: DailyLimitStatus.YELLOW,
  red: DailyLimitStatus.RED,
};

/** Hasil engine untuk satu tanggal: nilai baris snapshot + keluaran `dailyLimit` (sisa hari/periode). */
export interface DailyComputation {
  values: SnapshotValues;
  result: DailyLimit;
}

interface SnapshotUser {
  id: string;
  timezone: string;
}

/**
 * Batas harian per tanggal (F07) dan snapshot harian (F07-3, F07-5, D-39). F berasal dari
 * `BudgetsService.toDto`, U_prev dan s dari `TransactionsService.flexibleSpent`, rumus dari engine
 * (`periodProgress`, `dailyLimit`, `dailySnapshot`); tidak ada rumus yang ditulis ulang di sini.
 */
@Injectable()
export class SnapshotService {
  private readonly logger = new Logger(SnapshotService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly budgets: BudgetsService,
    private readonly transactions: TransactionsService,
  ) {}

  /**
   * Nilai snapshot `userId` pada `date` dengan data keadaan sekarang. `null` bila tidak ada baris
   * anggaran yang memuat `date` atau anggarannya tanpa `income` (A-S3-8).
   */
  async computeFor(
    manager: EntityManager,
    userId: string,
    date: LocalDate,
  ): Promise<SnapshotValues | null> {
    const budget = await manager.findOne(Budget, {
      where: {
        userId,
        periodStart: LessThanOrEqual(date),
        periodEnd: MoreThanOrEqual(date),
      },
      order: { periodStart: 'DESC' },
    });
    if (!budget) return null;
    return (await this.compute(userId, budget, date, manager))?.values ?? null;
  }

  /**
   * Engine untuk `date` di dalam periode `budget` (dipakai juga `GET /daily-limit` live).
   * `null` = `income` belum diisi (F `null`). `manager` opsional: tanpa itu koneksi biasa.
   */
  async compute(
    userId: string,
    budget: Budget,
    date: LocalDate,
    manager?: EntityManager,
  ): Promise<DailyComputation | null> {
    // Berurutan: `manager` transaksi memakai satu koneksi pg (lihat `BudgetsService.toDto`).
    const { flexibleFund: F } = await this.budgets.toDto(
      userId,
      budget,
      manager,
    );
    if (F === null) return null;
    const { spentBeforeToday, spentToday } =
      await this.transactions.flexibleSpent(
        userId,
        { periodStart: budget.periodStart, today: date },
        manager,
      );

    const { totalDays, daysLeft } = periodProgress({
      today: date,
      start: budget.periodStart,
      end: budget.periodEnd,
    });
    const result = dailyLimit({
      F,
      spentBeforeToday,
      spentToday,
      daysLeft,
      totalDays,
    });
    const snapshot = dailySnapshot({
      limit: result.limit,
      spentToday,
      status: result.status,
    });

    return {
      result,
      values: {
        date,
        daysLeft,
        totalDays,
        flexibleFund: F,
        spentBeforeToday,
        spent: snapshot.spent,
        plannedLimit: snapshot.plannedLimit,
        carryOver: snapshot.carryOver,
        initialPlan: result.initialPlan,
        status: STATUS[snapshot.status],
      },
    };
  }

  /**
   * Langkah worker "snapshot harian" (kontrak S3 §7.3): untuk tiap pengguna ber-anggaran, tulis
   * snapshot tanggal yang belum ada dengan `trackingStartOn ≤ D < toLocalDate(now − 5 menit)` di
   * zona pengguna (kontrak S4 §7; `trackingStartOn = null` → tidak ada), dari tanggal tertua, maks
   * 62 per pengguna. Satu transaksi DB per pengguna di bawah
   * `lockUserWrites`; kegagalan satu pengguna di-rollback, dicatat, dan tidak menghentikan lainnya.
   * Idempoten: `ON CONFLICT ("userId", "date") DO NOTHING`, baris lama tidak pernah ditulis ulang.
   */
  async generateMissing(now: Date): Promise<GenerateMissingResult> {
    const total: GenerateMissingResult = { users: 0, created: 0, failed: 0 };
    let cursor: string | null = null;

    for (;;) {
      const page = await this.usersWithBudgets(cursor);
      for (const user of page) {
        total.users += 1;
        try {
          total.created += await this.generateForUser(user, now);
        } catch (error) {
          total.failed += 1;
          this.logger.error(
            `Snapshot harian gagal untuk userId=${user.id}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }
      if (page.length < USER_BATCH_SIZE) return total;
      cursor = page[page.length - 1].id;
    }
  }

  private usersWithBudgets(cursor: string | null): Promise<SnapshotUser[]> {
    return this.dataSource.query<SnapshotUser[]>(
      `SELECT u."id", u."timezone"
       FROM "users" u
       WHERE ($1::uuid IS NULL OR u."id" > $1::uuid)
         AND EXISTS (SELECT 1 FROM "budgets" b WHERE b."userId" = u."id")
       ORDER BY u."id"
       LIMIT $2`,
      [cursor, USER_BATCH_SIZE],
    );
  }

  /** Jumlah snapshot yang ditulis untuk satu pengguna. */
  private async generateForUser(
    user: SnapshotUser,
    now: Date,
  ): Promise<number> {
    // Zona efektif = `users.timezone`; zona tertunda diterapkan langkah worker sebelumnya (D-40).
    const today = toLocalDate({
      instant: now.toISOString(),
      timeZone: user.timezone,
    });
    const before = toLocalDate({
      instant: new Date(now.getTime() - SNAPSHOT_DELAY_MS).toISOString(),
      timeZone: user.timezone,
    });

    // Baca tanpa kunci dulu: pengguna yang sudah lengkap tidak membuka transaksi atau kunci tulis.
    const reader = this.dataSource.manager;
    if (
      !(await this.periodEnded(reader, user.id, today)) &&
      (await this.missingDates(reader, user.id, before, 1)).length === 0
    ) {
      return 0;
    }

    return this.dataSource.transaction(async (manager) => {
      await lockUserWrites(manager, user.id);
      if (await this.periodEnded(manager, user.id, today)) {
        // Periode baru (salinan periode terakhir, F02-5) supaya hari-hari berikutnya punya anggaran.
        // Salinan berpemasukan bisa mengisi `trackingStartOn`, jadi batasnya dibaca sesudah ini.
        await this.budgets.ensureCurrent(user.id, manager);
      }

      const dates = await this.missingDates(
        manager,
        user.id,
        before,
        SNAPSHOT_MAX_DATES_PER_USER,
      );
      const rows: (SnapshotValues & { userId: string })[] = [];
      for (const date of dates) {
        const values = await this.computeFor(manager, user.id, date);
        if (values) rows.push({ userId: user.id, ...values });
      }
      if (rows.length === 0) return 0;

      const inserted = await manager
        .createQueryBuilder()
        .insert()
        .into(DailySnapshot)
        .values(rows)
        .orIgnore()
        .returning('id')
        .execute();
      return (inserted.raw as unknown[]).length;
    });
  }

  /** Hari ini pengguna sudah melewati `periodEnd` anggaran terakhirnya. */
  private async periodEnded(
    manager: EntityManager,
    userId: string,
    today: LocalDate,
  ): Promise<boolean> {
    const [row] = await manager.query<{ ended: boolean }[]>(
      `SELECT COALESCE(MAX(b."periodEnd") < $2::date, false) AS "ended"
       FROM "budgets" b
       WHERE b."userId" = $1 AND b."deletedAt" IS NULL`,
      [userId, today],
    );
    return row.ended;
  }

  /**
   * Tanggal tanpa snapshot sebelum `before` dan sejak `users.trackingStartOn` (kosong bila `null`,
   * D-56), hanya yang dimuat baris anggaran ber-`income` (tanggal lain dilewati, A-S3-8), urut
   * dari yang tertua. Batas dibaca di query ini, sehingga di dalam transaksi ikut melihat
   * `trackingStartOn` yang baru diisi salinan periode.
   */
  private async missingDates(
    manager: EntityManager,
    userId: string,
    before: LocalDate,
    limit: number,
  ): Promise<LocalDate[]> {
    const rows = await manager.query<{ date: string }[]>(
      `SELECT DISTINCT to_char(d."day", 'YYYY-MM-DD') AS "date"
       FROM "budgets" b
       JOIN "users" u ON u."id" = b."userId"
       CROSS JOIN LATERAL generate_series(
         GREATEST(b."periodStart", u."trackingStartOn")::timestamp,
         LEAST(b."periodEnd", $2::date - 1)::timestamp,
         interval '1 day'
       ) AS d("day")
       WHERE b."userId" = $1
         AND u."trackingStartOn" IS NOT NULL
         AND b."deletedAt" IS NULL
         AND b."income" IS NOT NULL
         AND b."periodStart" < $2::date
         AND NOT EXISTS (
           SELECT 1 FROM "daily_snapshots" s
           WHERE s."userId" = b."userId" AND s."date" = d."day"::date
         )
       ORDER BY 1
       LIMIT $3`,
      [userId, before, limit],
    );
    return rows.map(({ date }) => date);
  }
}
