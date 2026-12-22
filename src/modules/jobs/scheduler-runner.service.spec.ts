import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { EnvironmentVariables } from 'src/config/env.validation';
import { DataSource } from 'typeorm';
import { SchedulerRunner } from './scheduler-runner.service';

const NOW = new Date('2027-01-15T17:05:00.000Z');

describe('SchedulerRunner', () => {
  let locked: boolean;
  let queryRunner: {
    connect: jest.Mock;
    query: jest.Mock;
    release: jest.Mock;
  };
  let dataSource: { createQueryRunner: jest.Mock };
  let enabled: boolean;
  let steps: { name: string; run: jest.Mock }[];

  const makeRunner = () =>
    new SchedulerRunner(
      dataSource as unknown as DataSource,
      {
        get: (key: string) =>
          key === 'SCHEDULER_ENABLED' ? enabled : undefined,
      } as unknown as ConfigService<EnvironmentVariables, true>,
      steps,
    );

  const unlockCalls = () =>
    (queryRunner.query.mock.calls as [string, unknown[]][]).filter(([sql]) =>
      sql.includes('pg_advisory_unlock'),
    );

  beforeEach(() => {
    locked = true;
    enabled = true;
    queryRunner = {
      connect: jest.fn().mockResolvedValue(undefined),
      query: jest.fn((sql: string) =>
        Promise.resolve(
          sql.includes('pg_try_advisory_lock') ? [{ locked }] : [],
        ),
      ),
      release: jest.fn().mockResolvedValue(undefined),
    };
    dataSource = { createQueryRunner: jest.fn(() => queryRunner) };
    steps = [
      { name: 'first', run: jest.fn().mockResolvedValue(undefined) },
      { name: 'second', run: jest.fn().mockResolvedValue(undefined) },
    ];
  });

  it('run menjalankan langkah berurutan dengan now yang disuntik, lalu melepas kunci dan koneksi', async () => {
    const order: string[] = [];
    steps[0].run.mockImplementation(() => {
      order.push('first');
      return Promise.resolve();
    });
    steps[1].run.mockImplementation(() => {
      order.push('second');
      return Promise.resolve();
    });

    await expect(makeRunner().run(NOW)).resolves.toBe(true);

    expect(order).toEqual(['first', 'second']);
    expect(steps[0].run).toHaveBeenCalledWith(NOW);
    expect(steps[1].run).toHaveBeenCalledWith(NOW);
    expect(unlockCalls()).toHaveLength(1);
    expect(queryRunner.release).toHaveBeenCalledTimes(1);
  });

  it('kunci dipegang pelari lain → tidak menjalankan langkah, tanpa unlock, koneksi dilepas', async () => {
    locked = false;

    await expect(makeRunner().run(NOW)).resolves.toBe(false);

    expect(steps[0].run).not.toHaveBeenCalled();
    expect(steps[1].run).not.toHaveBeenCalled();
    expect(unlockCalls()).toHaveLength(0);
    expect(queryRunner.release).toHaveBeenCalledTimes(1);
  });

  it('langkah gagal → langkah berikutnya tidak jalan, kunci dan koneksi tetap dilepas, error diteruskan', async () => {
    const failure = new Error('langkah gagal');
    steps[0].run.mockRejectedValue(failure);

    await expect(makeRunner().run(NOW)).rejects.toBe(failure);

    expect(steps[1].run).not.toHaveBeenCalled();
    expect(unlockCalls()).toHaveLength(1);
    expect(queryRunner.release).toHaveBeenCalledTimes(1);
  });

  it('kunci dan unlock memakai koneksi khusus yang sama dengan kunci yang sama', async () => {
    await makeRunner().run(NOW);

    expect(dataSource.createQueryRunner).toHaveBeenCalledTimes(1);
    const [[lockSql, lockParams], [unlockSql, unlockParams]] = queryRunner.query
      .mock.calls as [string, unknown[]][];
    expect(lockSql).toContain('pg_try_advisory_lock');
    expect(unlockSql).toContain('pg_advisory_unlock');
    expect(unlockParams).toEqual(lockParams);
  });

  describe('tick (cron)', () => {
    it('SCHEDULER_ENABLED=false → tidak mengambil koneksi maupun menjalankan langkah', async () => {
      enabled = false;

      await makeRunner().tick();

      expect(dataSource.createQueryRunner).not.toHaveBeenCalled();
      expect(steps[0].run).not.toHaveBeenCalled();
    });

    it('SCHEDULER_ENABLED=true → menjalankan run dengan jam sekarang', async () => {
      jest.useFakeTimers({ now: NOW });
      try {
        await makeRunner().tick();
      } finally {
        jest.useRealTimers();
      }

      expect(steps[0].run).toHaveBeenCalledWith(NOW);
    });

    it('error langkah dicatat, tidak melempar dari cron, kunci tetap dilepas', async () => {
      const log = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      steps[0].run.mockRejectedValue(new Error('langkah gagal'));

      await expect(makeRunner().tick()).resolves.toBeUndefined();

      expect(log).toHaveBeenCalledTimes(1);
      expect(unlockCalls()).toHaveLength(1);
      log.mockRestore();
    });
  });
});
