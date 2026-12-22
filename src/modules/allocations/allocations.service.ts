import { Injectable } from '@nestjs/common';
import { NotFoundException } from 'src/common/bases/exceptions/templates/not-found.exception';
import { lockUserWrites } from 'src/common/database/user-lock';
import { DataSource, EntityManager, In } from 'typeorm';
import { BudgetsService } from '../budgets/budgets.service';
import { ResponseBudgetDto } from '../budgets/dto/response-budget.dto';
import { Budget } from '../budgets/entities/budget.entity';
import { CategoryAllocation } from '../budgets/entities/category-allocation.entity';
import { Categories } from '../categories/entities/categories.entity';
import { CategoryKind } from '../categories/enums/kind.enum';
import {
  allocationExceedsFund,
  allocationInsufficient,
  allocationSameCategory,
  budgetNotFound,
  categoryNotFlexible,
  incomeRequired,
} from './allocations.exceptions';

/**
 * Jatah (amplop) kategori fleksibel periode berjalan (F06-3, F06-5, D-11). Setiap tulis berjalan
 * dalam satu transaksi: kunci tulis per pengguna (advisory), lalu kunci baris anggaran
 * (`FOR UPDATE`). Serialisasi dengan `PUT /budgets/current` berasal dari kunci baris anggaran,
 * karena `BudgetsService.updateCurrent` tidak memakai kunci pengguna; kunci pengguna hanya
 * menambah antrean di depan jalur ini. Cek Σ ≤ F dan penulisannya tidak bisa disalip tulis lain.
 * Respons = `BudgetsService.toDto` (F dan `overAllocated` dihitung di sana, `max(F, 0)`).
 */
@Injectable()
export class AllocationsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly budgetsService: BudgetsService,
  ) {}

  /**
   * `PUT /budgets/current/allocations/:categoryId` (§3.3 #15). `amount: null` menghapus jatah.
   *
   * Σ setelah perubahan harus ≤ `max(F, 0)`, konsisten dengan `overAllocated`. Perubahan yang
   * tidak menaikkan jatah kategori itu tidak dicek: saat F turun di bawah Σ (`overAllocated`),
   * pengguna tetap bisa menurunkan jatah satu per satu tanpa harus langsung lolos ke bawah F.
   */
  async setAllocation(
    userId: string,
    categoryId: string,
    amount: number | null,
  ): Promise<ResponseBudgetDto> {
    return this.dataSource.transaction(async (manager) => {
      const budget = await this.lockCurrentBudget(manager, userId);
      const [category] = await this.loadCategories(manager, userId, [
        [categoryId, 'categoryId'],
      ]);

      if (amount === null) {
        // Penghapusan selalu boleh, juga untuk kategori yang kini bukan fleksibel (sisa jatah lama).
        await manager.delete(CategoryAllocation, {
          budgetId: budget.id,
          userId,
          categoryId,
        });
        return this.budgetsService.toDto(userId, budget, manager);
      }

      if (category.kind !== CategoryKind.FLEXIBLE) {
        throw categoryNotFlexible('categoryId');
      }

      const before = await this.budgetsService.toDto(userId, budget, manager);
      if (before.flexibleFund === null) throw incomeRequired();

      const existing =
        before.allocations.find((a) => a.categoryId === categoryId)?.amount ??
        0;
      const total = before.allocationTotal - existing + amount;
      if (amount > existing && total > Math.max(before.flexibleFund, 0)) {
        throw allocationExceedsFund();
      }

      if (existing > 0) {
        await manager.update(
          CategoryAllocation,
          { budgetId: budget.id, userId, categoryId },
          { amount },
        );
      } else {
        await manager.insert(CategoryAllocation, {
          userId,
          budgetId: budget.id,
          categoryId,
          amount,
        });
      }
      return this.budgetsService.toDto(userId, budget, manager);
    });
  }

  /**
   * `POST /budgets/current/allocations/move` (§3.3 #16): pindah `amount` dari jatah asal ke jatah
   * tujuan. Σ tidak berubah. Jatah asal yang habis dihapus (tidak ada baris `amount = 0`).
   */
  async moveAllocation(
    userId: string,
    fromCategoryId: string,
    toCategoryId: string,
    amount: number,
  ): Promise<ResponseBudgetDto> {
    if (fromCategoryId === toCategoryId) throw allocationSameCategory();

    return this.dataSource.transaction(async (manager) => {
      const budget = await this.lockCurrentBudget(manager, userId);
      const [from, to] = await this.loadCategories(manager, userId, [
        [fromCategoryId, 'fromCategoryId'],
        [toCategoryId, 'toCategoryId'],
      ]);
      if (from.kind !== CategoryKind.FLEXIBLE) {
        throw categoryNotFlexible('fromCategoryId');
      }
      if (to.kind !== CategoryKind.FLEXIBLE) {
        throw categoryNotFlexible('toCategoryId');
      }

      const rows = await manager.find(CategoryAllocation, {
        where: {
          budgetId: budget.id,
          userId,
          categoryId: In([fromCategoryId, toCategoryId]),
        },
      });
      const fromAmount =
        rows.find((r) => r.categoryId === fromCategoryId)?.amount ?? 0;
      const toAmount =
        rows.find((r) => r.categoryId === toCategoryId)?.amount ?? 0;
      if (amount > fromAmount) throw allocationInsufficient();

      const scope = { budgetId: budget.id, userId };
      if (amount === fromAmount) {
        await manager.delete(CategoryAllocation, {
          ...scope,
          categoryId: fromCategoryId,
        });
      } else {
        await manager.update(
          CategoryAllocation,
          { ...scope, categoryId: fromCategoryId },
          { amount: fromAmount - amount },
        );
      }
      if (toAmount > 0) {
        await manager.update(
          CategoryAllocation,
          { ...scope, categoryId: toCategoryId },
          { amount: toAmount + amount },
        );
      } else {
        await manager.insert(CategoryAllocation, {
          userId,
          budgetId: budget.id,
          categoryId: toCategoryId,
          amount,
        });
      }
      return this.budgetsService.toDto(userId, budget, manager);
    });
  }

  /**
   * Anggaran periode berjalan, dikunci untuk tulis. Urutan kunci: advisory tulis per pengguna
   * (khusus jalur amplop), lalu baris anggaran `pessimistic_write`, yang juga dipakai
   * `PUT /budgets/current` sehingga dua jalur itu saling serialisasi lewat baris ini. Salin lazy
   * periode baru (F02-5) terjadi di sini bila hari ini sudah melewati periode terakhir; `null`
   * (belum pernah ada anggaran) → 404 `budgetNotFound`.
   */
  private async lockCurrentBudget(
    manager: EntityManager,
    userId: string,
  ): Promise<Budget> {
    await lockUserWrites(manager, userId);
    const current = await this.budgetsService.findCurrent(userId, manager);
    if (!current) throw budgetNotFound();
    return manager.findOneOrFail(Budget, {
      where: { id: current.id, userId },
      lock: { mode: 'pessimistic_write' },
    });
  }

  /**
   * Kategori milik `userId` sesuai urutan `wanted`. Kategori pengguna lain dan yang tidak ada
   * sama-sama 404 `notFound` (tanpa membocorkan keberadaan).
   */
  private async loadCategories(
    manager: EntityManager,
    userId: string,
    wanted: readonly (readonly [id: string, attr: string])[],
  ): Promise<Categories[]> {
    const found = await manager.find(Categories, {
      where: { id: In(wanted.map(([id]) => id)), userId },
    });
    return wanted.map(([id, attr]) => {
      const category = found.find((c) => c.id === id);
      if (!category) throw new NotFoundException('Category not found.', attr);
      return category;
    });
  }
}
