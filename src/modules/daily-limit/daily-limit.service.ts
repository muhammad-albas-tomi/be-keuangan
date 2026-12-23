import { Injectable } from '@nestjs/common';
import { UnauthorizedException } from 'src/common/bases/exceptions/templates/unauthorized.exception';
import {
  toLocalDate,
  type LocalDate,
} from 'src/shared/budget-engine/budget-engine';
import { DataSource } from 'typeorm';
import { budgetNotFound } from '../allocations/allocations.exceptions';
import { BudgetsService } from '../budgets/budgets.service';
import { addDays } from '../transactions/transaction-rules';
import { User } from '../users/entities/user.entity';
import {
  dateInFuture,
  incomeRequired,
  snapshotNotFound,
} from './daily-limit.exceptions';
import {
  DailyLimitSource,
  ResponseDailyLimitDto,
} from './dto/response-daily-limit.dto';
import { DailySnapshot } from './entities/daily-snapshot.entity';
import { SnapshotValues } from './interfaces/snapshot-values.interface';
import { SnapshotService } from './snapshot.service';

/**
 * `GET /daily-limit` (kontrak S3 §2 #23): hari ini dihitung live dari data server (A-S3-3),
 * tanggal lampau hanya dari snapshot dan tidak dihitung ulang (A-S3-1, F07-5), dan hanya sejak
 * `users.trackingStartOn` (kontrak S4 §7, D-56).
 */
@Injectable()
export class DailyLimitService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly budgets: BudgetsService,
    private readonly snapshots: SnapshotService,
  ) {}

  async find(userId: string, date?: LocalDate): Promise<ResponseDailyLimitDto> {
    const { timezone, trackingStartOn } = await this.loadUser(userId);
    const today = localToday(timezone);
    const target = date ?? today;

    if (target > today) throw dateInFuture();
    if (target === today) return this.live(userId, timezone, today);
    // Snapshot di bawah batas (pengisian mundur S3, D-47) tetap di tabel tetapi tidak dibaca.
    if (trackingStartOn === null || target < trackingStartOn) {
      throw snapshotNotFound();
    }
    return this.fromSnapshot(userId, target);
  }

  private async live(
    userId: string,
    timeZone: string,
    today: LocalDate,
  ): Promise<ResponseDailyLimitDto> {
    // Seperti `GET /budgets/current`: membuat periode berjalan (salinan) bila perlu (A-25).
    const budget = await this.budgets.findCurrent(userId);
    if (!budget) throw budgetNotFound();
    // `findCurrent` membaca jamnya sendiri; bila tengah malam batas periode lewat di antaranya,
    // anggaran yang didapat milik hari baru.
    const date = budget.periodStart > today ? localToday(timeZone) : today;

    const computed = await this.snapshots.compute(userId, budget, date);
    if (!computed) throw incomeRequired();
    const { values, result } = computed;
    return toDto('live', budget, values, {
      remainingToday: result.remainingToday,
      remainingPeriod: result.remainingPeriod,
    });
  }

  private async fromSnapshot(
    userId: string,
    date: LocalDate,
  ): Promise<ResponseDailyLimitDto> {
    const row = await this.dataSource.manager.findOneBy(DailySnapshot, {
      userId,
      date,
    });
    if (!row) throw snapshotNotFound();

    // Periode diturunkan dari snapshot itu sendiri (N dan panjang periode), bukan dari anggaran
    // sekarang: `daysLeft = periodEnd − date + 1`, `totalDays = periodEnd − periodStart + 1`.
    const periodEnd = addDays(row.date, row.daysLeft - 1);
    const period = {
      periodStart: addDays(periodEnd, 1 - row.totalDays),
      periodEnd,
    };
    return toDto('snapshot', period, row, {
      remainingToday: row.plannedLimit - row.spent,
      remainingPeriod: row.flexibleFund - row.spentBeforeToday - row.spent,
    });
  }

  private async loadUser(
    userId: string,
  ): Promise<Pick<User, 'timezone' | 'trackingStartOn'>> {
    const user = await this.dataSource.manager.findOne(User, {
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

function localToday(timeZone: string): LocalDate {
  return toLocalDate({ instant: new Date().toISOString(), timeZone });
}

function toDto(
  source: DailyLimitSource,
  { periodStart, periodEnd }: { periodStart: string; periodEnd: string },
  values: SnapshotValues,
  remaining: { remainingToday: number; remainingPeriod: number },
): ResponseDailyLimitDto {
  return {
    date: values.date,
    source,
    periodStart,
    periodEnd,
    totalDays: values.totalDays,
    daysLeft: values.daysLeft,
    flexibleFund: values.flexibleFund,
    spentBeforeToday: values.spentBeforeToday,
    spentToday: values.spent,
    limit: values.plannedLimit,
    remainingToday: remaining.remainingToday,
    remainingPeriod: remaining.remainingPeriod,
    status: values.status,
    initialPlan: values.initialPlan,
    carryOver: values.carryOver,
  };
}
