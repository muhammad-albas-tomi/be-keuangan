import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { EnvironmentVariables } from 'src/config/env.validation';
import { DataSource } from 'typeorm';
import { withAdvisoryLock } from './advisory-lock';
import { SchedulerStep } from './interfaces/scheduler-step.interface';
import {
  SCHEDULER_LOCK_KEY,
  SCHEDULER_STEPS,
  SCHEDULER_TICK_CRON,
} from './jobs.constants';

/**
 * Pelari worker terjadwal (K-S3-1a, kontrak S3 §7). Cron `tick` tiap 5 menit (UTC) memanggil
 * `run(new Date())` bila `SCHEDULER_ENABLED`. `run` mengambil kunci advisory sesi sehingga hanya
 * satu instance (dan satu tick) yang berjalan; tick yang tidak mendapat kunci selesai diam-diam.
 *
 * Langkah dijalankan berurutan dan TERISOLASI (D-45): langkah yang melempar dicatat (`error`,
 * nama langkah) dan langkah berikutnya tetap jalan; tick berikutnya mengulang (semua idempoten).
 * Langkah dengan `failed` > 0 dicatat `warn`; ringkasan satu baris `log` hanya bila ada pekerjaan.
 */
@Injectable()
export class SchedulerRunner {
  private readonly logger = new Logger(SchedulerRunner.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    @Inject(SCHEDULER_STEPS) private readonly steps: readonly SchedulerStep[],
  ) {}

  @Cron(SCHEDULER_TICK_CRON, { name: 'scheduler-tick', timeZone: 'UTC' })
  async tick(): Promise<void> {
    if (!this.config.get('SCHEDULER_ENABLED', { infer: true })) return;
    try {
      await this.run(new Date());
    } catch (error) {
      // Hanya kegagalan di luar langkah (koneksi/kunci); error langkah sudah ditangani `runSteps`.
      this.logger.error(
        'Tick worker gagal',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * Satu putaran semua langkah dengan `now` yang disuntik. `false` bila kunci dipegang pelari
   * lain (tidak ada langkah yang dijalankan). Tes memanggil ini langsung, tanpa cron.
   */
  async run(now: Date): Promise<boolean> {
    const { acquired } = await withAdvisoryLock(
      this.dataSource,
      SCHEDULER_LOCK_KEY,
      () => this.runSteps(now),
    );
    return acquired;
  }

  private async runSteps(now: Date): Promise<void> {
    const summary: string[] = [];
    let done = 0;

    for (const step of this.steps) {
      try {
        const result = await step.run(now);
        const counts = Object.entries(result.counts)
          .map(([key, value]) => `${key}=${value}`)
          .join(' ');
        done += result.done;
        summary.push(`${step.name}(${counts})`);
        if (result.failed > 0) {
          this.logger.warn(
            `Langkah worker "${step.name}": ${result.failed} gagal (${counts}); rincian di log error sebelumnya`,
          );
        }
      } catch (error) {
        summary.push(`${step.name}(ERROR)`);
        this.logger.error(
          `Langkah worker "${step.name}" gagal; langkah berikutnya tetap jalan`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    if (done > 0) {
      this.logger.log(
        `Tick worker ${now.toISOString()}: ${summary.join('; ')}`,
      );
    }
  }
}
