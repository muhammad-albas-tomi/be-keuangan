import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { EnvironmentVariables } from 'src/config/env.validation';
import { DataSource } from 'typeorm';
import { SchedulerStep } from './interfaces/scheduler-step.interface';
import {
  SCHEDULER_LOCK_KEY,
  SCHEDULER_STEPS,
  SCHEDULER_TICK_CRON,
} from './jobs.constants';

const TRY_LOCK_SQL = `SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS "locked"`;
const UNLOCK_SQL = `SELECT pg_advisory_unlock(hashtextextended($1, 0))`;

/**
 * Pelari worker terjadwal (K-S3-1a, kontrak S3 §7). Cron `tick` tiap 5 menit (UTC) memanggil
 * `run(new Date())` bila `SCHEDULER_ENABLED`. `run` mengambil kunci advisory sesi pada koneksi
 * khusus sehingga hanya satu instance (dan satu tick) yang berjalan; tick yang tidak mendapat
 * kunci selesai diam-diam. Langkah dijalankan berurutan; langkah yang gagal menghentikan tick itu
 * (tick berikutnya mengulang, semua langkah idempoten) dan kunci tetap dilepas.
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
    // Kunci sesi terikat ke koneksi: ambil dan lepas di koneksi yang sama, bukan lewat pool.
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    try {
      const [{ locked }] = (await runner.query(TRY_LOCK_SQL, [
        SCHEDULER_LOCK_KEY,
      ])) as { locked: boolean }[];
      if (!locked) return false;

      try {
        for (const step of this.steps) {
          await step.run(now);
        }
      } finally {
        await runner.query(UNLOCK_SQL, [SCHEDULER_LOCK_KEY]);
      }
      return true;
    } finally {
      await runner.release();
    }
  }
}
