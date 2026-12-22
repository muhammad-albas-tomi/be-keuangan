import { Module } from '@nestjs/common';
import { BudgetsModule } from '../budgets/budgets.module';
import { AllocationsController } from './allocations.controller';
import { AllocationsService } from './allocations.service';

/**
 * Jatah/amplop (F06-3, F06-5): rute `budgets/current/allocations/*`. Memakai `BudgetsService`
 * (periode berjalan, `toDto`) dari `BudgetsModule`; query lewat `EntityManager`, jadi tanpa
 * `TypeOrmModule.forFeature`. Didaftarkan ke `AppModule` oleh BE-5.
 */
@Module({
  imports: [BudgetsModule],
  controllers: [AllocationsController],
  providers: [AllocationsService],
})
export class AllocationsModule {}
