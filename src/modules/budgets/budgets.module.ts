import { Module } from '@nestjs/common';
import { BudgetsController } from './budgets.controller';
import { BudgetsService } from './budgets.service';

/**
 * Anggaran per periode (F02). Query lewat `EntityManager` (transaksi dibagi dengan BE-8/BE-9),
 * jadi tanpa `TypeOrmModule.forFeature`. Tidak mengimpor `GoalsModule`: target utama dibaca
 * langsung dari entitas `Goal`. Didaftarkan ke `AppModule` oleh BE-4.
 */
@Module({
  controllers: [BudgetsController],
  providers: [BudgetsService],
  exports: [BudgetsService],
})
export class BudgetsModule {}
