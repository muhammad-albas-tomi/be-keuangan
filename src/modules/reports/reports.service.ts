import { Injectable } from '@nestjs/common';
import { bigintTransformer } from 'src/common/transformers/bigint.transformer';
import { UnauthorizedException } from 'src/common/bases/exceptions/templates/unauthorized.exception';
import {
  toLocalDate,
  type LocalDate,
} from 'src/shared/budget-engine/budget-engine';
import { DataSource, EntityManager, In, IsNull, Not } from 'typeorm';
import { budgetNotFound } from '../allocations/allocations.exceptions';
import { BudgetsService } from '../budgets/budgets.service';
import { Budget } from '../budgets/entities/budget.entity';
import { Categories } from '../categories/entities/categories.entity';
import { CategoryKind } from '../categories/enums/kind.enum';
import { incomeRequired } from '../daily-limit/daily-limit.exceptions';
import { DailyLimitStatus } from '../daily-limit/enums/daily-limit-status.enum';
import { TransactionSource } from '../transactions/enums/transaction-source.enum';
import { TransactionType } from '../transactions/enums/transaction-type.enum';
import { addDays } from '../transactions/transaction-rules';
import { TransactionsService } from '../transactions/transactions.service';
import { User } from '../users/entities/user.entity';
import {
  ResponseMonthlyReportDto,
  ResponseReportCategoryExpenseDto,
  ResponseReportDaysDto,
  ResponseReportPeriodDto,
} from './dto/response-reports.dto';

/** Maks periode di `GET /reports/periods` (kontrak §5 #38). */
export const REPORT_PERIODS_LIMIT = 24;

const MS_PER_DAY = 86_400_000;

type ReportUser = Pick<User, 'timezone' | 'trackingStartOn'>;

/**
 * Laporan bulanan (F10-5, kontrak S4 §5 #38–#39). Hanya membaca: tidak pernah membuat anggaran.
 * Angka ditarik dari transaksi (bukan snapshot, K-S3-2); F/T/S dari `BudgetsService.toDto`, U dari
 * `TransactionsService.flexibleSpent`. Satu transaksi `REPEATABLE READ` per laporan sehingga semua
 * angka berasal dari snapshot data yang sama (Σ kategori fleksibel = `flexibleSpent`).
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly budgets: BudgetsService,
    private readonly transactions: TransactionsService,
  ) {}

  async periods(userId: string): Promise<ResponseReportPeriodDto[]> {
    const today = localToday(
      await this.loadUser(this.dataSource.manager, userId),
    );
    const rows = await this.dataSource.manager.find(Budget, {
      select: { id: true, periodStart: true, periodEnd: true },
      where: { userId, income: Not(IsNull()) },
      order: { periodStart: 'DESC' },
      take: REPORT_PERIODS_LIMIT,
    });
    return rows.map(({ periodStart, periodEnd }) => ({
      periodStart,
      periodEnd,
      isComplete: periodEnd < today,
    }));
  }

  /**
   * `periodStart` kosong → periode ber-income terbaru (tidak ada → 404). `periodStart` diisi →
   * anggaran persis pada tanggal itu (tidak ada → 404, income kosong → 400 `incomeRequired`).
   */
  monthly(
    userId: string,
    periodStart?: LocalDate,
  ): Promise<ResponseMonthlyReportDto> {
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      const user = await this.loadUser(manager, userId);
      const budget = periodStart
        ? await manager.findOneBy(Budget, { userId, periodStart })
        : await manager.findOne(Budget, {
            where: { userId, income: Not(IsNull()) },
            order: { periodStart: 'DESC' },
          });
      if (!budget) throw budgetNotFound();
      if (budget.income === null) throw incomeRequired();

      const today = localToday(user);
      // Periode berjalan: hanya s/d hari ini, sama dengan batas `flexibleSpent` (A-22).
      const spentUntil = budget.periodEnd < today ? budget.periodEnd : today;

      const dto = await this.budgets.toDto(userId, budget, manager);
      const spent = await this.transactions.flexibleSpent(
        userId,
        { periodStart: budget.periodStart, today: spentUntil },
        manager,
      );
      const flexibleSpent = spent.spentBeforeToday + spent.spentToday;
      const expenseByCategory = await this.expenseByCategory(
        manager,
        userId,
        { from: budget.periodStart, to: spentUntil },
        dto.allocations,
      );
      const days = await this.days(manager, userId, budget, user, today);

      return {
        periodStart: budget.periodStart,
        periodEnd: budget.periodEnd,
        totalDays: dto.totalDays,
        isComplete: budget.periodEnd < today,
        income: budget.income,
        fixedTotal: dto.fixedTotal,
        savingsTarget: dto.savingsTarget,
        // `income` terisi → `toDto` selalu menghitung F.
        flexibleFund: dto.flexibleFund!,
        flexibleSpent,
        expenseByCategory,
        days,
        savings: {
          target: dto.savingsTarget,
          // D-60 (K-S4-7a).
          achieved: Math.min(
            dto.savingsTarget,
            Math.max(0, budget.income - dto.fixedTotal - flexibleSpent),
          ),
        },
      };
    });
  }

  /**
   * Σ `expense` bukan penyesuaian, tidak terhapus, `occurredOn ∈ [from, to]` per kategori
   * (termasuk kategori diarsip), ditambah kategori fleksibel yang punya jatah periode itu walau
   * belum ada belanja. `kind` = yang berlaku sekarang, seperti `flexibleSpent` (A-17).
   */
  private async expenseByCategory(
    manager: EntityManager,
    userId: string,
    { from, to }: { from: LocalDate; to: LocalDate },
    allocations: readonly { categoryId: string; amount: number }[],
  ): Promise<ResponseReportCategoryExpenseDto[]> {
    const spent = await manager.query<
      { categoryId: string; name: string; kind: CategoryKind; amount: string }[]
    >(
      `SELECT c."id" AS "categoryId", c."name", c."kind", SUM(t."amount") AS "amount"
       FROM "transactions" t
       JOIN "categories" c ON c."id" = t."categoryId" AND c."userId" = t."userId"
       WHERE t."userId" = $1
         AND t."deletedAt" IS NULL
         AND t."type" = $4
         AND t."source" <> $5
         AND t."occurredOn" >= $2::date
         AND t."occurredOn" <= $3::date
       GROUP BY c."id"`,
      [userId, from, to, TransactionType.EXPENSE, TransactionSource.ADJUSTMENT],
    );

    const allocated = new Map(
      allocations.map(({ categoryId, amount }) => [categoryId, amount]),
    );
    const rows = new Map<string, ResponseReportCategoryExpenseDto>(
      spent.map((row) => [
        row.categoryId,
        {
          categoryId: row.categoryId,
          name: row.name,
          kind: row.kind,
          amount: bigintTransformer.from(row.amount) as number,
          allocated: null,
        },
      ]),
    );

    const allocatedOnly = [...allocated.keys()].filter((id) => !rows.has(id));
    if (allocatedOnly.length > 0) {
      const categories = await manager.find(Categories, {
        select: { id: true, name: true, kind: true },
        where: { id: In(allocatedOnly), userId },
        withDeleted: true,
      });
      for (const { id, name, kind } of categories) {
        rows.set(id, {
          categoryId: id,
          name,
          kind,
          amount: 0,
          allocated: null,
        });
      }
    }

    return [...rows.values()]
      .map((row) => ({
        ...row,
        allocated:
          row.kind === CategoryKind.FLEXIBLE
            ? (allocated.get(row.categoryId) ?? null)
            : null,
      }))
      .filter((row) => row.amount > 0 || row.allocated !== null)
      .sort(
        (a, b) =>
          b.amount - a.amount ||
          a.name.localeCompare(b.name, 'id') ||
          a.categoryId.localeCompare(b.categoryId),
      );
  }

  /**
   * Tanggal ≥ max(periodStart, trackingStartOn) dan < min(hari ini, periodEnd + 1) (kontrak §5,
   * §7). Snapshot lama di bawah `trackingStartOn` tidak dibaca; `trackingStartOn` null → semua 0.
   */
  private async days(
    manager: EntityManager,
    userId: string,
    { periodStart, periodEnd }: Budget,
    { trackingStartOn }: ReportUser,
    today: LocalDate,
  ): Promise<ResponseReportDaysDto> {
    const days: ResponseReportDaysDto = {
      green: 0,
      yellow: 0,
      red: 0,
      tracked: 0,
      untracked: 0,
    };
    if (trackingStartOn === null) return days;

    const start = trackingStartOn > periodStart ? trackingStartOn : periodStart;
    const afterPeriod = addDays(periodEnd, 1);
    const end = today < afterPeriod ? today : afterPeriod;
    if (start >= end) return days;

    const counts = await manager.query<
      { status: DailyLimitStatus; count: number }[]
    >(
      `SELECT "status", count(*)::int AS "count"
       FROM "daily_snapshots"
       WHERE "userId" = $1
         AND "deletedAt" IS NULL
         AND "date" >= $2::date
         AND "date" < $3::date
       GROUP BY "status"`,
      [userId, start, end],
    );
    for (const { status, count } of counts) {
      days[status] = count;
      days.tracked += count;
    }
    days.untracked =
      (Date.parse(end) - Date.parse(start)) / MS_PER_DAY - days.tracked;
    return days;
  }

  private async loadUser(
    manager: EntityManager,
    userId: string,
  ): Promise<ReportUser> {
    const user = await manager.findOne(User, {
      select: { id: true, timezone: true, trackingStartOn: true },
      where: { id: userId },
    });
    if (!user) {
      // Token stateless milik akun yang sudah dihapus (D-20), seperti `GET /me`.
      throw new UnauthorizedException(
        'tokenInvalid',
        'Access token is invalid or expired.',
      );
    }
    return user;
  }
}

function localToday({ timezone }: Pick<User, 'timezone'>): LocalDate {
  return toLocalDate({ instant: new Date().toISOString(), timeZone: timezone });
}
