import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { DailyLimitModule } from '../daily-limit/daily-limit.module';
import { SnapshotService } from '../daily-limit/snapshot.service';
import { RecurringModule } from '../recurring/recurring.module';
import { RecurringService } from '../recurring/recurring.service';
import { UsersModule } from '../users/users.module';
import { UsersService } from '../users/users.service';
import { CleanupService } from './cleanup.service';
import { SCHEDULER_STEPS } from './jobs.constants';
import { SchedulerRunner } from './scheduler-runner.service';
import { schedulerSteps } from './scheduler-steps';

/**
 * Worker terjadwal di dalam proses API (K-S3-1a, kontrak S3 §7): `SchedulerRunner` (tick 5 menit:
 * zona waktu tertunda → transaksi berulang → snapshot harian) dan `CleanupService` (03:00 UTC).
 * Keduanya mematuhi `SCHEDULER_ENABLED`. `DataSource` dan `ConfigService` global.
 */
@Module({
  imports: [
    ScheduleModule.forRoot(),
    UsersModule,
    RecurringModule,
    DailyLimitModule,
  ],
  providers: [
    SchedulerRunner,
    CleanupService,
    {
      provide: SCHEDULER_STEPS,
      inject: [UsersService, RecurringService, SnapshotService],
      useFactory: schedulerSteps,
    },
  ],
  exports: [SchedulerRunner, CleanupService],
})
export class JobsModule {}
