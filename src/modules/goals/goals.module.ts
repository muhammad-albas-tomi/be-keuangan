import { Module } from '@nestjs/common';
import { BudgetsModule } from '../budgets/budgets.module';
import { TransactionsModule } from '../transactions/transactions.module';
import { GoalsController } from './goals.controller';
import { GoalsRepository } from './goals.repository';
import { GoalsService } from './goals.service';

/**
 * Target (F03). Memakai `BudgetsService` (hitung ulang S, periode berjalan) dan
 * `TransactionsService.flexibleSpent` (kemajuan batas belanja). Query berjalan lewat
 * `EntityManager` supaya satu transaksi dengan `recomputeSavingsTarget`. Didaftarkan ke
 * `AppModule` oleh S2-BE-5.
 */
@Module({
  imports: [BudgetsModule, TransactionsModule],
  controllers: [GoalsController],
  providers: [GoalsService, GoalsRepository],
  exports: [GoalsService],
})
export class GoalsModule {}
