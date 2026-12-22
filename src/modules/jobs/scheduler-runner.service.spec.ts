import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { EnvironmentVariables } from 'src/config/env.validation';
import { DataSource } from 'typeorm';
import { SchedulerStepResult } from './interfaces/scheduler-step.interface';
import { SchedulerRunner } from './scheduler-runner.service';

const NOW = new Date('2027-01-15T17:05:00.000Z');

const IDLE: SchedulerStepResult = { done: 0, failed: 0, counts: {} };

const stepMock = () =>
  jest.fn<Promise<SchedulerStepResult>, [Date]>().mockResolvedValue(IDLE);

describe('SchedulerRunner', () => {
  let locked: boolean;
  let queryRunner: {
    connect: jest.Mock;
    query: jest.Mock;
    release: jest.Mock;
  };
  let dataSource: { createQueryRunner: jest.Mock };
  let enabled: boolean;
  let steps: {
    name: string;
    run: jest.Mock<Promise<SchedulerStepResult>, [Date]>;
  }[];
  let logs: Record<'log' | 'warn' | 'error', jest.SpyInstance>;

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
      { name: 'first', run: stepMock() },
      { name: 'second', run: stepMock() },
      { name: 'third', run: stepMock() },
    ];
    logs = {
      log: jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined),
      warn: jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined),
      error: jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined),
    };
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('run menjalankan langkah berurutan dengan now yang disuntik, lalu melepas kunci dan koneksi', async () => {
    const order: string[] = [];
    for (const step of steps) {
      step.run.mockImplementation(() => {
        order.push(step.name);
        return Promise.resolve(IDLE);
      });
    }

    await expect(makeRunner().run(NOW)).resolves.toBe(true);

    expect(order).toEqual(['first', 'second', 'third']);
    for (const step of steps) expect(step.run).toHaveBeenCalledWith(NOW);
    expect(unlockCalls()).toHaveLength(1);
    expect(queryRunner.release).toHaveBeenCalledTimes(1);
  });

  it('tanpa pekerjaan dan tanpa kegagalan → tidak ada log sama sekali', async () => {
    await makeRunner().run(NOW);

    expect(logs.log).not.toHaveBeenCalled();
    expect(logs.warn).not.toHaveBeenCalled();
    expect(logs.error).not.toHaveBeenCalled();
  });

  it('ada pekerjaan → satu baris ringkasan berisi angka semua langkah', async () => {
    steps[1].run.mockResolvedValue({
      done: 2,
      failed: 0,
      counts: { rules: 2, created: 2 },
    });

    await makeRunner().run(NOW);

    expect(logs.log).toHaveBeenCalledTimes(1);
    expect(logs.log).toHaveBeenCalledWith(
      `Tick worker ${NOW.toISOString()}: first(); second(rules=2 created=2); third()`,
    );
  });

  it('langkah dengan failed > 0 → warn menyebut nama langkah, langkah berikutnya tetap jalan', async () => {
    steps[0].run.mockResolvedValue({
      done: 0,
      failed: 1,
      counts: { applied: 0, failed: 1 },
    });

    await expect(makeRunner().run(NOW)).resolves.toBe(true);

    expect(logs.warn).toHaveBeenCalledTimes(1);
    expect(logs.warn).toHaveBeenCalledWith(
      expect.stringContaining('"first": 1 gagal'),
    );
    expect(steps[1].run).toHaveBeenCalledWith(NOW);
    expect(steps[2].run).toHaveBeenCalledWith(NOW);
  });

  it('kunci dipegang pelari lain → tidak menjalankan langkah, tanpa unlock, koneksi dilepas', async () => {
    locked = false;

    await expect(makeRunner().run(NOW)).resolves.toBe(false);

    expect(steps[0].run).not.toHaveBeenCalled();
    expect(steps[1].run).not.toHaveBeenCalled();
    expect(unlockCalls()).toHaveLength(0);
    expect(queryRunner.release).toHaveBeenCalledTimes(1);
  });

  it('langkah melempar → dicatat error dengan nama langkah, langkah lain tetap jalan, run tidak melempar', async () => {
    steps[1].run.mockRejectedValue(new Error('langkah gagal'));
    steps[2].run.mockResolvedValue({
      done: 1,
      failed: 0,
      counts: { created: 1 },
    });

    await expect(makeRunner().run(NOW)).resolves.toBe(true);

    expect(steps[0].run).toHaveBeenCalledWith(NOW);
    expect(steps[2].run).toHaveBeenCalledWith(NOW);
    expect(logs.error).toHaveBeenCalledTimes(1);
    expect(logs.error).toHaveBeenCalledWith(
      expect.stringContaining('"second" gagal'),
      expect.stringContaining('langkah gagal'),
    );
    expect(logs.log).toHaveBeenCalledWith(
      expect.stringContaining('second(ERROR); third(created=1)'),
    );
    expect(unlockCalls()).toHaveLength(1);
    expect(queryRunner.release).toHaveBeenCalledTimes(1);
  });

  it('semua langkah melempar → tiap langkah tetap dicoba dan dicatat, kunci tetap dilepas', async () => {
    for (const step of steps) step.run.mockRejectedValue(new Error('rusak'));

    await expect(makeRunner().run(NOW)).resolves.toBe(true);

    for (const step of steps) expect(step.run).toHaveBeenCalledTimes(1);
    expect(logs.error).toHaveBeenCalledTimes(3);
    expect(unlockCalls()).toHaveLength(1);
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

    it('kegagalan di luar langkah (koneksi) dicatat, tidak melempar dari cron', async () => {
      queryRunner.connect.mockRejectedValue(new Error('db mati'));

      await expect(makeRunner().tick()).resolves.toBeUndefined();

      expect(logs.error).toHaveBeenCalledWith(
        'Tick worker gagal',
        expect.stringContaining('db mati'),
      );
      expect(steps[0].run).not.toHaveBeenCalled();
    });
  });
});
