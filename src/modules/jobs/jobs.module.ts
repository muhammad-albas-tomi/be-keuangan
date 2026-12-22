import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { SchedulerStep } from './interfaces/scheduler-step.interface';
import { SCHEDULER_STEPS } from './jobs.constants';
import { SchedulerRunner } from './scheduler-runner.service';

/**
 * Worker terjadwal di dalam proses API (K-S3-1a, kontrak S3 §7): `SchedulerRunner` + cron.
 * Langkah tick (zona waktu tertunda → transaksi berulang → snapshot harian) dan pembersihan
 * harian diisi S3-BE-7 lewat `SCHEDULER_STEPS`. `DataSource` dan `ConfigService` global.
 */
@Module({
  imports: [ScheduleModule.forRoot()],
  providers: [
    SchedulerRunner,
    { provide: SCHEDULER_STEPS, useValue: [] satisfies SchedulerStep[] },
  ],
  exports: [SchedulerRunner],
})
export class JobsModule {}
