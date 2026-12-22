import { Injectable } from '@nestjs/common';
import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { BadRequestException } from 'src/common/bases/exceptions/templates/bad-request.exception';
import { ConflictException } from 'src/common/bases/exceptions/templates/conflict.exception';
import { NotFoundException } from 'src/common/bases/exceptions/templates/not-found.exception';
import { UnauthorizedException } from 'src/common/bases/exceptions/templates/unauthorized.exception';
import { UserScopedService } from 'src/common/bases/user-scoped.service';
import { lockUserWrites } from 'src/common/database/user-lock';
import {
  flexibleFund,
  periodFor,
  savingsNeed,
  toLocalDate,
  type LocalDate,
} from 'src/shared/budget-engine/budget-engine';
import { EntityManager, FindOptionsWhere, IsNull, Not } from 'typeorm';
import { BudgetsService } from '../budgets/budgets.service';
import { TransactionsService } from '../transactions/transactions.service';
import { User } from '../users/entities/user.entity';
import { CreateGoalDto } from './dto/create-goal.dto';
import { FilteringGoalDto, GoalStatusFilter } from './dto/filtering-goal.dto';
import { ResponseGoalDto } from './dto/response-goal.dto';
import { UpdateGoalDto } from './dto/update-goal.dto';
import { Goal } from './entities/goal.entity';
import { GoalType } from './enums/goal-type.enum';
import {
  estimateSavingsDate,
  savingsProgressPercent,
  spendingCapProgressPercent,
} from './goal-progress';
import { withPrimaryConflict } from './goal-errors';
import { GoalsRepository } from './goals.repository';

/** Maks target dengan `archivedAt IS NULL` per pengguna (D-12, §3.5). */
export const MAX_ACTIVE_GOALS = 3;

/** Tanggal "hari ini" menurut zona waktu pengguna dan hari mulai periodenya (D-06). */
interface UserClock {
  today: LocalDate;
  periodStartDay: number;
  timeZone: string;
}

interface SavingsFields {
  targetAmount: number;
  savedAmount: number;
  deadline: LocalDate;
}

const STATUS_WHERE: Record<GoalStatusFilter, FindOptionsWhere<Goal>> = {
  [GoalStatusFilter.ACTIVE]: { archivedAt: IsNull() },
  [GoalStatusFilter.ARCHIVED]: { archivedAt: Not(IsNull()) },
  [GoalStatusFilter.ALL]: {},
};

const ACTIVE = { archivedAt: IsNull() } as const;

const goalLimitReached = () =>
  new ConflictException(
    `Target aktif sudah ${MAX_ACTIVE_GOALS}. Arsipkan atau hapus satu target dulu.`,
    'goals',
    'goalLimitReached',
  );

const validationError = (code: string, detail: string, attr: string) =>
  new BaseExceptionResponse(code, detail, attr);

/**
 * Target (F03, D-03, D-04, D-12). Semua penulisan berjalan dalam satu transaksi di bawah
 * `lockUserWrites`: batas 3 aktif, tepat satu utama (turunkan yang lama dulu, baru naikkan yang
 * baru, kalau tidak indeks unik parsial 23505), dan `recomputeSavingsTarget` (S, D-31) memakai
 * transaksi yang sama. S hanya dihitung ulang bila **definisi** target utama berubah (buat,
 * hapus, arsip, ganti utama, `targetAmount`, `deadline`); `savedAmount` saja tidak (K-6).
 */
@Injectable()
export class GoalsService extends UserScopedService<Goal> {
  constructor(
    private readonly goals: GoalsRepository,
    private readonly budgets: BudgetsService,
    private readonly transactions: TransactionsService,
  ) {
    super(goals);
  }

  async findAll(
    userId: string,
    { status, ...query }: FilteringGoalDto,
  ): Promise<[ResponseGoalDto[], number]> {
    const [goals, total] = await this.findAllForUser(
      userId,
      query,
      STATUS_WHERE[status],
    );
    return [await this.toDtos(userId, goals), total];
  }

  async create(userId: string, dto: CreateGoalDto): Promise<ResponseGoalDto> {
    const goal = await withPrimaryConflict(
      this.goals.manager.transaction(async (manager) => {
        await lockUserWrites(manager, userId);
        const clock = await this.loadClock(manager, userId);
        const isSavings = dto.type === GoalType.SAVINGS;
        const savedAmount = dto.savedAmount ?? 0;
        const deadline = dto.deadline ?? null;

        const errors: BaseExceptionResponse[] = [];
        if (isSavings) {
          if (deadline === null) {
            errors.push(
              validationError('isNotEmpty', 'deadline wajib diisi', 'deadline'),
            );
          } else if (deadline < clock.today) {
            errors.push(deadlineInPast());
          }
        } else {
          if (deadline !== null) errors.push(deadlineNotAllowed());
          if (savedAmount !== 0) errors.push(savedAmountNotAllowed());
        }
        if (errors.length > 0) throw new BadRequestException(errors);

        const active = await manager.countBy(Goal, { userId, ...ACTIVE });
        if (active >= MAX_ACTIVE_GOALS) throw goalLimitReached();

        if (isSavings) {
          await this.assertRealistic(manager, userId, clock, {
            targetAmount: dto.targetAmount,
            savedAmount,
            deadline: deadline!,
          });
        }

        // Target aktif pertama otomatis utama; `isPrimary: true` mengambil alih dari yang lama.
        const isPrimary = active === 0 || dto.isPrimary === true;
        if (isPrimary) await this.demotePrimary(manager, userId);

        const created = await this.createForUser(
          userId,
          {
            type: dto.type,
            name: dto.name,
            targetAmount: dto.targetAmount,
            savedAmount,
            startSavedAmount: savedAmount,
            deadline,
            isPrimary,
            archivedAt: null,
            createdBy: userId,
          },
          manager,
        );
        if (isPrimary)
          await this.budgets.recomputeSavingsTarget(userId, manager);
        return created;
      }),
    );
    return (await this.toDtos(userId, [goal]))[0];
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateGoalDto,
  ): Promise<ResponseGoalDto> {
    const goal = await withPrimaryConflict(
      this.goals.manager.transaction(async (manager) => {
        await lockUserWrites(manager, userId);
        const goal = await this.findOwned(manager, userId, id);
        const clock = await this.loadClock(manager, userId);

        const wasActive = goal.archivedAt === null;
        const willBeActive =
          dto.archived === undefined ? wasActive : !dto.archived;
        const isSavings = goal.type === GoalType.SAVINGS;
        const targetChanged =
          dto.targetAmount !== undefined &&
          dto.targetAmount !== goal.targetAmount;
        const deadlineChanged =
          dto.deadline !== undefined && dto.deadline !== goal.deadline;

        const errors: BaseExceptionResponse[] = [];
        if (
          dto.savedAmount !== undefined &&
          !isSavings &&
          dto.savedAmount !== 0
        ) {
          errors.push(savedAmountNotAllowed());
        }
        if (dto.deadline !== undefined) {
          if (!isSavings) {
            if (dto.deadline !== null) errors.push(deadlineNotAllowed());
          } else if (dto.deadline === null) {
            errors.push(
              validationError('isNotEmpty', 'deadline wajib diisi', 'deadline'),
            );
          } else if (deadlineChanged && dto.deadline < clock.today) {
            errors.push(deadlineInPast());
          }
        }
        if (dto.isPrimary && !willBeActive) {
          errors.push(
            validationError(
              'goalArchived',
              'Target yang diarsipkan tidak bisa menjadi utama.',
              'isPrimary',
            ),
          );
        }
        if (errors.length > 0) throw new BadRequestException(errors);

        // Buka arsip: ikut hitungan 3 aktif; tanpa target aktif lain ia menjadi utama.
        const reopened = !wasActive && willBeActive;
        let othersActive = 0;
        if (reopened) {
          othersActive = await manager.countBy(Goal, { userId, ...ACTIVE });
          if (othersActive >= MAX_ACTIVE_GOALS) throw goalLimitReached();
        }

        const next = {
          targetAmount: dto.targetAmount ?? goal.targetAmount,
          savedAmount: dto.savedAmount ?? goal.savedAmount,
          deadline: dto.deadline === undefined ? goal.deadline : dto.deadline,
        };
        if (
          isSavings &&
          willBeActive &&
          (reopened || targetChanged || deadlineChanged)
        ) {
          await this.assertRealistic(manager, userId, clock, {
            ...next,
            deadline: next.deadline!,
          });
        }

        const changes: Partial<Goal> = {};
        if (dto.name !== undefined) changes.name = dto.name;
        if (dto.targetAmount !== undefined)
          changes.targetAmount = dto.targetAmount;
        if (dto.deadline !== undefined) changes.deadline = dto.deadline;
        if (dto.savedAmount !== undefined) {
          changes.savedAmount = dto.savedAmount;
          // Koreksi turun di bawah titik awal: setoran tidak boleh negatif (A-19).
          changes.startSavedAmount = Math.min(
            goal.startSavedAmount,
            dto.savedAmount,
          );
        }

        const wasPrimary = wasActive && goal.isPrimary;
        let isPrimary = false;
        if (wasActive && !willBeActive) {
          changes.archivedAt = new Date();
          changes.isPrimary = false;
        } else if (willBeActive) {
          const firstActive = reopened && othersActive === 0;
          isPrimary = wasPrimary || dto.isPrimary === true || firstActive;
          if (reopened) changes.archivedAt = null;
          if (isPrimary !== goal.isPrimary || reopened) {
            if (isPrimary && !wasPrimary)
              await this.demotePrimary(manager, userId);
            changes.isPrimary = isPrimary;
          }
        }

        if (Object.keys(changes).length > 0) {
          await manager.update(Goal, { id, userId }, changes);
        }

        // Utama diarsip: target aktif tertua naik (`isPrimary` akhir target ini false).
        if (wasPrimary && !willBeActive)
          await this.promoteOldest(manager, userId);
        if (
          wasPrimary !== isPrimary ||
          (isPrimary && (targetChanged || deadlineChanged))
        ) {
          await this.budgets.recomputeSavingsTarget(userId, manager);
        }
        return this.findOwned(manager, userId, id);
      }),
    );
    return (await this.toDtos(userId, [goal]))[0];
  }

  /** Hapus permanen. Utama yang dihapus → target aktif tertua dinaikkan, S dihitung ulang. */
  async remove(userId: string, id: string): Promise<void> {
    await withPrimaryConflict(
      this.goals.manager.transaction(async (manager) => {
        await lockUserWrites(manager, userId);
        const goal = await this.findOwned(manager, userId, id);
        await manager.delete(Goal, { id, userId });

        if (goal.isPrimary && goal.archivedAt === null) {
          await this.promoteOldest(manager, userId);
          await this.budgets.recomputeSavingsTarget(userId, manager);
        }
      }),
    );
  }

  // ── Aturan utama dan BR-5 ────────────────────────────────────────────────────

  private async findOwned(
    manager: EntityManager,
    userId: string,
    id: string,
  ): Promise<Goal> {
    const goal = await manager.findOneBy(Goal, { id, userId });
    if (!goal) throw new NotFoundException('Goal tidak ditemukan', 'id');
    return goal;
  }

  /** Menurunkan target utama aktif (harus mendahului menaikkan yang lain: indeks unik parsial). */
  private async demotePrimary(
    manager: EntityManager,
    userId: string,
  ): Promise<void> {
    await manager.update(
      Goal,
      { userId, isPrimary: true, ...ACTIVE },
      { isPrimary: false },
    );
  }

  /** Utama hilang (arsip/hapus) → target aktif tertua menjadi utama, bila masih ada. */
  private async promoteOldest(
    manager: EntityManager,
    userId: string,
  ): Promise<void> {
    const oldest = await manager.findOne(Goal, {
      where: { userId, ...ACTIVE },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    if (oldest) {
      await manager.update(
        Goal,
        { id: oldest.id, userId },
        { isPrimary: true },
      );
    }
  }

  /**
   * BR-5 (A-20): kebutuhan tabungan bulanan target tabungan tidak boleh melebihi P − T. Dilewati
   * bila `income` belum diisi. Memakai `savingsNeed` dan `flexibleFund` engine (`rejected`,
   * `maxRealistic`). `maxRealistic` dikirim di `meta` (kontrak); angka di `detail` hanya teks.
   */
  private async assertRealistic(
    manager: EntityManager,
    userId: string,
    clock: UserClock,
    fields: SavingsFields,
  ): Promise<void> {
    const budget = await this.budgets.findCurrent(userId, manager);
    if (!budget || budget.income === null) return;

    const { amount } = savingsNeed({
      ...fields,
      today: clock.today,
      periodStartDay: clock.periodStartDay,
    });
    const { rejected, maxRealistic } = flexibleFund({
      income: budget.income,
      fixedTotal: budget.fixedTotal,
      primaryGoal: { type: 'savings', monthlyNeed: amount },
    });
    if (rejected) {
      throw new BadRequestException([
        new BaseExceptionResponse(
          'goalUnrealistic',
          `Target butuh Rp${amount} per bulan, melebihi sisa pemasukan setelah tagihan tetap. maxRealistic: ${maxRealistic}`,
          'targetAmount',
          { maxRealistic },
        ),
      ]);
    }
  }

  // ── Respons ──────────────────────────────────────────────────────────────────

  private async toDtos(
    userId: string,
    goals: Goal[],
  ): Promise<ResponseGoalDto[]> {
    if (goals.length === 0) return [];

    const clock = await this.loadClock(this.goals.manager, userId);
    const spent = goals.some(({ type }) => type === GoalType.SPENDING_CAP)
      ? await this.periodSpending(userId, clock)
      : 0;
    return goals.map((goal) => toDto(goal, clock, spent));
  }

  /** U periode berjalan (BR-2): `U_prev + s` dari `flexibleSpent`, periode = anggaran berjalan. */
  private async periodSpending(
    userId: string,
    clock: UserClock,
  ): Promise<number> {
    const budget = await this.budgets.findCurrent(userId);
    const periodStart =
      budget?.periodStart ??
      periodFor({ today: clock.today, periodStartDay: clock.periodStartDay })
        .start;
    const { spentBeforeToday, spentToday } =
      await this.transactions.flexibleSpent(userId, {
        periodStart,
        today: clock.today,
      });
    return spentBeforeToday + spentToday;
  }

  private async loadClock(
    manager: EntityManager,
    userId: string,
  ): Promise<UserClock> {
    const user = await manager.findOne(User, {
      select: { id: true, timezone: true, periodStartDay: true },
      where: { id: userId },
    });
    if (!user) {
      // Token stateless milik akun yang sudah dihapus (D-20), seperti `GET /me`.
      throw new UnauthorizedException(
        'tokenInvalid',
        'Access token is invalid or expired.',
      );
    }
    return {
      today: toLocalDate({
        instant: new Date().toISOString(),
        timeZone: user.timezone,
      }),
      periodStartDay: user.periodStartDay,
      timeZone: user.timezone,
    };
  }
}

const deadlineInPast = () =>
  validationError(
    'deadlineInPast',
    'Tenggat tidak boleh sebelum hari ini.',
    'deadline',
  );

const deadlineNotAllowed = () =>
  validationError(
    'deadlineNotAllowed',
    'Target batas belanja tidak punya tenggat.',
    'deadline',
  );

const savedAmountNotAllowed = () =>
  validationError(
    'savedAmountNotAllowed',
    'Target batas belanja tidak punya jumlah tertabung.',
    'savedAmount',
  );

/** `GoalDto` kontrak §3.2 dengan nilai turunannya (F03-2, F03-4). */
function toDto(goal: Goal, clock: UserClock, spent: number): ResponseGoalDto {
  const isSavings = goal.type === GoalType.SAVINGS;
  const active = goal.archivedAt === null;
  return {
    id: goal.id,
    type: goal.type,
    name: goal.name,
    targetAmount: goal.targetAmount,
    savedAmount: goal.savedAmount,
    deadline: goal.deadline,
    isPrimary: goal.isPrimary,
    monthlyNeed:
      isSavings && goal.deadline !== null
        ? savingsNeed({
            targetAmount: goal.targetAmount,
            savedAmount: goal.savedAmount,
            deadline: goal.deadline,
            today: clock.today,
            periodStartDay: clock.periodStartDay,
          }).amount
        : null,
    progressPercent: isSavings
      ? savingsProgressPercent(goal.savedAmount, goal.targetAmount)
      : spendingCapProgressPercent(spent, goal.targetAmount),
    estimatedDate:
      isSavings && active
        ? estimateSavingsDate({
            targetAmount: goal.targetAmount,
            savedAmount: goal.savedAmount,
            startSavedAmount: goal.startSavedAmount,
            createdOn: toLocalDate({
              instant: goal.createdAt.toISOString(),
              timeZone: clock.timeZone,
            }),
            today: clock.today,
            periodStartDay: clock.periodStartDay,
          })
        : null,
    archivedAt: goal.archivedAt,
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
  };
}
