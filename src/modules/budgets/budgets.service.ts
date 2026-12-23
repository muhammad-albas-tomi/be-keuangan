import { Injectable } from '@nestjs/common';
import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { BadRequestException } from 'src/common/bases/exceptions/templates/bad-request.exception';
import { UnauthorizedException } from 'src/common/bases/exceptions/templates/unauthorized.exception';
import {
  flexibleFund,
  periodAfter,
  periodFor,
  periodProgress,
  savingsNeed,
  toLocalDate,
  type LocalDate,
  type PrimaryGoal,
} from 'src/shared/budget-engine/budget-engine';
import {
  DataSource,
  EntityManager,
  In,
  IsNull,
  LessThan,
  LessThanOrEqual,
  MoreThanOrEqual,
  Not,
} from 'typeorm';
import { Categories } from '../categories/entities/categories.entity';
import { CategoryKind } from '../categories/enums/kind.enum';
import { Goal } from '../goals/entities/goal.entity';
import { GoalType } from '../goals/enums/goal-type.enum';
import { User } from '../users/entities/user.entity';
import { FixedItemInputDto } from './dto/fixed-item-input.dto';
import { parseFixedItems } from './dto/parse-fixed-items';
import { ResponseBudgetDto } from './dto/response-budget.dto';
import { UpdateBudgetDto } from './dto/update-budget.dto';
import { BudgetFixedItem } from './entities/budget-fixed-item.entity';
import { Budget } from './entities/budget.entity';
import { CategoryAllocation } from './entities/category-allocation.entity';

/** Tanggal "hari ini" menurut zona waktu pengguna dan hari mulai periodenya (D-06). */
interface UserClock {
  today: LocalDate;
  periodStartDay: number;
}

interface PeriodRange {
  start: LocalDate;
  end: LocalDate;
}

type FixedItemFields = Pick<
  BudgetFixedItem,
  'name' | 'amount' | 'categoryId' | 'dueDay'
>;

interface PeriodSeed {
  income: number | null;
  fixedTotal: number;
  fixedItems: FixedItemFields[];
}

const EMPTY_SEED: PeriodSeed = { income: null, fixedTotal: 0, fixedItems: [] };

/**
 * Anggaran per periode (F02, D-08, D-32): periode eksplisit, salin lazy dari periode terakhir,
 * butir tagihan tetap (T), S terkunci (D-31), dan F (D-03). Semua metode yang menerima `manager`
 * berjalan di transaksi pemanggil; tanpa `manager`, baca memakai koneksi biasa dan penulisan
 * (salin periode) membuka transaksinya sendiri.
 */
@Injectable()
export class BudgetsService {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Anggaran periode yang memuat hari ini. Bila belum ada tetapi pernah ada anggaran, periode
   * berikutnya dibuat dengan menyalin periode terakhir (F02-5). `null` = belum pernah ada anggaran.
   */
  async findCurrent(
    userId: string,
    manager?: EntityManager,
  ): Promise<Budget | null> {
    return (await this.resolveCurrent(userId, manager, false)).budget;
  }

  /** Seperti `findCurrent`, tetapi membuat anggaran pertama (kosong) bila belum pernah ada. */
  async ensureCurrent(userId: string, manager: EntityManager): Promise<Budget> {
    const { budget } = await this.resolveCurrent(userId, manager, true);
    return budget!;
  }

  /**
   * `PUT /budgets/current` (§3.3 #14): tulis P dan/atau ganti seluruh butir tagihan tetap. `income`
   * terisi (termasuk 0) pertama kali juga mengisi `users.trackingStartOn` (kontrak S4 §7).
   */
  async updateCurrent(
    userId: string,
    dto: UpdateBudgetDto,
  ): Promise<ResponseBudgetDto> {
    const fixedItems =
      dto.fixedItems === undefined
        ? undefined
        : parseFixedItems(dto.fixedItems);

    const budget = await this.dataSource.transaction(async (manager) => {
      const resolved = await this.resolveCurrent(userId, manager, true);
      const current = resolved.budget!;
      // Mengunci baris anggaran: dua PUT serentak tidak boleh saling menyisip hapus + insert butir.
      await manager.findOneOrFail(Budget, {
        where: { id: current.id, userId },
        lock: { mode: 'pessimistic_write' },
      });

      const changes: Partial<Pick<Budget, 'income' | 'fixedTotal'>> = {};
      if (dto.income !== undefined) changes.income = dto.income;
      if (dto.income !== undefined && dto.income !== null) {
        await this.markTrackingStart(manager, userId, resolved.clock);
      }

      if (fixedItems) {
        await this.assertFixedCategories(manager, userId, fixedItems);
        await manager.delete(BudgetFixedItem, { budgetId: current.id, userId });
        await this.insertFixedItems(manager, userId, current.id, fixedItems);
        changes.fixedTotal = fixedItems.reduce((sum, i) => sum + i.amount, 0);
      }

      if (Object.keys(changes).length > 0) {
        await manager.update(Budget, { id: current.id, userId }, changes);
      }
      return manager.findOneByOrFail(Budget, { id: current.id, userId });
    });

    return this.toDto(userId, budget);
  }

  /**
   * Menghitung ulang `savingsTarget` (S) anggaran periode berjalan dari target tabungan utama
   * (K-6). Dipanggil BE-8 hanya saat definisi target berubah (buat, hapus, arsip, ganti utama,
   * `targetAmount`, `deadline`), di transaksi yang sama. Tanpa anggaran: tidak ada yang dikunci.
   */
  async recomputeSavingsTarget(
    userId: string,
    manager: EntityManager,
  ): Promise<void> {
    const { budget, clock } = await this.resolveCurrent(userId, manager, false);
    if (!budget) return;

    const { savingsTarget } = await this.lockSavings(manager, userId, clock);
    if (savingsTarget !== budget.savingsTarget) {
      await manager.update(
        Budget,
        { id: budget.id, userId },
        { savingsTarget },
      );
    }
  }

  /** `BudgetDto` kontrak §3.2 untuk anggaran milik `userId`. */
  async toDto(
    userId: string,
    budget: Budget,
    manager?: EntityManager,
  ): Promise<ResponseBudgetDto> {
    const em = manager ?? this.dataSource.manager;
    // Berurutan: `manager` transaksi memakai satu koneksi pg, dan query paralel pada koneksi
    // yang sama dilarang (deprecated, error di pg 9).
    const fixedItems = await em.find(BudgetFixedItem, {
      where: { budgetId: budget.id, userId },
      order: {
        dueDay: { direction: 'ASC', nulls: 'LAST' },
        name: 'ASC',
        id: 'ASC',
      },
    });
    const allocations = await em.find(CategoryAllocation, {
      where: { budgetId: budget.id, userId },
      order: { categoryId: 'ASC' },
    });
    const goal = await this.findPrimaryGoal(em, userId);

    const allocationTotal = allocations.reduce((sum, a) => sum + a.amount, 0);
    let fund: number | null = null;
    let maxRealistic: number | null = null;
    let savingsRejected = false;
    if (budget.income !== null) {
      const result = flexibleFund({
        income: budget.income,
        fixedTotal: budget.fixedTotal,
        primaryGoal: toPrimaryGoal(goal, budget.savingsTarget),
      });
      fund = result.F;
      maxRealistic = result.maxRealistic;
      savingsRejected = result.rejected;
    }

    return {
      id: budget.id,
      periodStart: budget.periodStart,
      periodEnd: budget.periodEnd,
      // `today` = awal periode: panjang periode tidak bergantung pada jam, dan selalu dalam rentang.
      totalDays: periodProgress({
        today: budget.periodStart,
        start: budget.periodStart,
        end: budget.periodEnd,
      }).totalDays,
      income: budget.income,
      fixedTotal: budget.fixedTotal,
      fixedItems: fixedItems.map(
        ({ id, name, amount, categoryId, dueDay }) => ({
          id,
          name,
          amount,
          categoryId,
          dueDay,
        }),
      ),
      savingsTarget: budget.savingsTarget,
      primaryGoalId: goal?.id ?? null,
      flexibleFund: fund,
      maxRealistic,
      savingsRejected,
      allocations: allocations.map(({ categoryId, amount }) => ({
        categoryId,
        amount,
      })),
      allocationTotal,
      // Jatah tidak pernah "melebihi" dana yang negatif bila tidak ada jatah sama sekali.
      overAllocated: fund !== null && allocationTotal > Math.max(fund, 0),
      createdAt: budget.createdAt,
      updatedAt: budget.updatedAt,
    };
  }

  // ── Periode berjalan dan salin lazy ──────────────────────────────────────────

  private async resolveCurrent(
    userId: string,
    manager: EntityManager | undefined,
    createFirst: boolean,
  ): Promise<{ budget: Budget | null; clock: UserClock }> {
    const em = manager ?? this.dataSource.manager;
    const clock = await this.loadClock(em, userId);

    const existing = await em.findOne(Budget, {
      where: {
        userId,
        periodStart: LessThanOrEqual(clock.today),
        periodEnd: MoreThanOrEqual(clock.today),
      },
      order: { periodStart: 'DESC' },
    });
    if (existing) return { budget: existing, clock };

    const create = (m: EntityManager) =>
      this.createMissingPeriod(m, userId, clock, createFirst);
    const budget = manager
      ? await create(manager)
      : await this.dataSource.transaction(create);
    return { budget, clock };
  }

  /**
   * Membuat periode yang memuat hari ini: salinan periode terakhir bila ada (F02-5, K-5),
   * selain itu anggaran pertama bila `createFirst`. Balapan dua pembuat → `ON CONFLICT DO
   * NOTHING` pada `(userId, periodStart)`; yang kalah membaca baris pemenang.
   */
  private async createMissingPeriod(
    manager: EntityManager,
    userId: string,
    clock: UserClock,
    createFirst: boolean,
  ): Promise<Budget | null> {
    const previous = await manager.findOne(Budget, {
      where: { userId, periodEnd: LessThan(clock.today) },
      order: { periodStart: 'DESC' },
    });
    if (!previous && !createFirst) return null;

    const period = previous
      ? nextPeriod(previous.periodEnd, clock)
      : periodFor({
          today: clock.today,
          periodStartDay: clock.periodStartDay,
        });
    const seed = previous
      ? await this.copySeed(manager, userId, previous)
      : EMPTY_SEED;

    const { savingsTarget } = await this.lockSavings(manager, userId, clock);
    const inserted = await manager
      .createQueryBuilder()
      .insert()
      .into(Budget)
      .values({
        userId,
        periodStart: period.start,
        periodEnd: period.end,
        income: seed.income,
        fixedTotal: seed.fixedTotal,
        savingsTarget,
      })
      .orIgnore()
      .returning('id')
      .execute();
    const [row] = inserted.raw as { id: string }[];

    if (row) {
      await this.insertFixedItems(manager, userId, row.id, seed.fixedItems);
      await this.insertDefaultAllocations(manager, userId, row.id);
    }
    // Salinan yang langsung berpemasukan bisa menjadi `income` pertama pengguna (kontrak S4 §7).
    if (seed.income !== null) {
      await this.markTrackingStart(manager, userId, clock);
    }
    return manager.findOneByOrFail(Budget, {
      userId,
      periodStart: period.start,
    });
  }

  /**
   * `users.trackingStartOn` = hari ini lokal saat `income` pertama kali terisi (D-56). UPDATE
   * bersyarat `IS NULL`: sekali terisi tidak berubah, dan dari dua transaksi serentak yang kedua
   * menunggu kunci baris lalu tidak lagi cocok (READ COMMITTED mengevaluasi ulang `WHERE`).
   */
  private async markTrackingStart(
    manager: EntityManager,
    userId: string,
    clock: UserClock,
  ): Promise<void> {
    await manager.update(
      User,
      { id: userId, trackingStartOn: IsNull() },
      { trackingStartOn: clock.today },
    );
  }

  private async copySeed(
    manager: EntityManager,
    userId: string,
    previous: Budget,
  ): Promise<PeriodSeed> {
    const items = await manager.find(BudgetFixedItem, {
      where: { budgetId: previous.id, userId },
    });
    return {
      income: previous.income,
      fixedTotal: previous.fixedTotal,
      fixedItems: items.map(({ name, amount, categoryId, dueDay }) => ({
        name,
        amount,
        categoryId,
        dueDay,
      })),
    };
  }

  /** Jatah awal periode = `monthlyLimit` kategori fleksibel aktif (D-11), bukan jatah periode lalu. */
  private async insertDefaultAllocations(
    manager: EntityManager,
    userId: string,
    budgetId: string,
  ): Promise<void> {
    const categories = await manager.find(Categories, {
      where: {
        userId,
        kind: CategoryKind.FLEXIBLE,
        archivedAt: IsNull(),
        monthlyLimit: Not(IsNull()),
      },
    });
    if (categories.length === 0) return;

    await manager.insert(
      CategoryAllocation,
      categories.map(({ id, monthlyLimit }) => ({
        userId,
        budgetId,
        categoryId: id,
        amount: monthlyLimit!,
      })),
    );
  }

  private async insertFixedItems(
    manager: EntityManager,
    userId: string,
    budgetId: string,
    items: readonly FixedItemFields[],
  ): Promise<void> {
    if (items.length === 0) return;
    await manager.insert(
      BudgetFixedItem,
      items.map(({ name, amount, categoryId, dueDay }) => ({
        userId,
        budgetId,
        name,
        amount,
        categoryId: categoryId ?? null,
        dueDay: dueDay ?? null,
      })),
    );
  }

  /** Kategori butir wajib milik pengguna dan `kind = fixed` (A-26); DB tidak menegakkannya. */
  private async assertFixedCategories(
    manager: EntityManager,
    userId: string,
    items: readonly FixedItemInputDto[],
  ): Promise<void> {
    const ids = [
      ...new Set(
        items.flatMap((item) => (item.categoryId ? [item.categoryId] : [])),
      ),
    ];
    if (ids.length === 0) return;

    const valid = new Set(
      (
        await manager.find(Categories, {
          select: { id: true },
          where: { id: In(ids), userId, kind: CategoryKind.FIXED },
        })
      ).map(({ id }) => id),
    );
    const errors = items.flatMap((item, index) =>
      item.categoryId && !valid.has(item.categoryId)
        ? [
            new BaseExceptionResponse(
              'fixedItemCategoryInvalid',
              'Kategori tagihan harus kategori tetap milik pengguna.',
              `fixedItems[${index}].categoryId`,
            ),
          ]
        : [],
    );
    if (errors.length > 0) throw new BadRequestException(errors);
  }

  // ── S dan target utama ───────────────────────────────────────────────────────

  private findPrimaryGoal(
    manager: EntityManager,
    userId: string,
  ): Promise<Goal | null> {
    return manager.findOneBy(Goal, {
      userId,
      isPrimary: true,
      archivedAt: IsNull(),
    });
  }

  /** S periode ini (D-31): `savingsNeed` target tabungan utama dengan `savedAmount` saat ini; 0 selain itu. */
  private async lockSavings(
    manager: EntityManager,
    userId: string,
    clock: UserClock,
  ): Promise<{ savingsTarget: number }> {
    const goal = await this.findPrimaryGoal(manager, userId);
    if (goal?.type !== GoalType.SAVINGS || goal.deadline === null) {
      return { savingsTarget: 0 };
    }
    const { amount } = savingsNeed({
      targetAmount: goal.targetAmount,
      savedAmount: goal.savedAmount,
      deadline: goal.deadline,
      today: clock.today,
      periodStartDay: clock.periodStartDay,
    });
    return { savingsTarget: amount };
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
    };
  }
}

/**
 * Periode setelah `previousEnd` (K-5a). Pengguna yang absen melewati periode itu langsung
 * mendapat periode yang memuat hari ini.
 */
function nextPeriod(previousEnd: LocalDate, clock: UserClock): PeriodRange {
  const after = periodAfter({
    previousEnd,
    periodStartDay: clock.periodStartDay,
  });
  return after.end < clock.today
    ? periodFor({
        today: clock.today,
        periodStartDay: clock.periodStartDay,
      })
    : after;
}

function toPrimaryGoal(goal: Goal | null, savingsTarget: number): PrimaryGoal {
  if (goal?.type === GoalType.SAVINGS) {
    return { type: 'savings', monthlyNeed: savingsTarget };
  }
  if (goal?.type === GoalType.SPENDING_CAP) {
    return { type: 'spending_cap', cap: goal.targetAmount };
  }
  return null;
}
