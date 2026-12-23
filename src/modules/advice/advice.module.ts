import { Module } from '@nestjs/common';
import { DailyLimitModule } from '../daily-limit/daily-limit.module';
import { AdviceController } from './advice.controller';
import { AdviceService } from './advice.service';

/**
 * Saran (F09): `GET /advice`, `POST /advice/:id/feedback`, dan `AdviceService.evaluate`
 * (diekspor untuk langkah worker "evaluasi saran", kontrak S4 §8). Query lewat
 * `DataSource`/`EntityManager`, tanpa `forFeature`.
 */
@Module({
  imports: [DailyLimitModule],
  controllers: [AdviceController],
  providers: [AdviceService],
  exports: [AdviceService],
})
export class AdviceModule {}
