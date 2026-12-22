import { Module } from '@nestjs/common';
import { BudgetsModule } from '../budgets/budgets.module';
import { TransactionsModule } from '../transactions/transactions.module';
import { DailyLimitController } from './daily-limit.controller';
import { DailyLimitService } from './daily-limit.service';
import { SnapshotService } from './snapshot.service';

/**
 * Batas harian (F07): `GET /daily-limit` dan `SnapshotService` (diekspor untuk langkah worker
 * snapshot harian, S3-BE-7). Query lewat `DataSource`/`EntityManager`, tanpa `forFeature`.
 */
@Module({
  imports: [BudgetsModule, TransactionsModule],
  controllers: [DailyLimitController],
  providers: [DailyLimitService, SnapshotService],
  exports: [SnapshotService],
})
export class DailyLimitModule {}
