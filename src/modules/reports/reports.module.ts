import { Module } from '@nestjs/common';
import { BudgetsModule } from '../budgets/budgets.module';
import { TransactionsModule } from '../transactions/transactions.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

/**
 * Laporan bulanan (F10-5). Query lewat `DataSource`/`EntityManager`, tanpa `forFeature`; F/T/S dari
 * `BudgetsService.toDto`, U dari `TransactionsService.flexibleSpent`.
 */
@Module({
  imports: [BudgetsModule, TransactionsModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
