import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  dailyLimit,
  dailySnapshot,
  flexibleFund,
  periodAfter,
  periodFor,
  periodProgress,
  savingsNeed,
  toLocalDate,
} from './budget-engine';

type FixtureCase = {
  id: string;
  description: string;
  fn: string;
  input: unknown;
  expected?: unknown;
  expectedError?: string;
};

const ENGINE_FILES = ['budget-engine.ts', 'fixtures.json'];

const engine: Record<string, (input: never) => unknown> = {
  toLocalDate,
  periodFor,
  periodAfter,
  periodProgress,
  savingsNeed,
  flexibleFund,
  dailyLimit,
  dailySnapshot,
};

const read = (file: string): Buffer => readFileSync(join(__dirname, file));

const fixtures = JSON.parse(read('fixtures.json').toString('utf8')) as {
  version: number;
  cases: FixtureCase[];
};

function run(c: FixtureCase): unknown {
  const fn = engine[c.fn];
  if (!fn) throw new Error(`fn tidak dikenal: ${c.fn}`);
  return fn(c.input as never);
}

describe('budget-engine fixtures (D-07)', () => {
  it('berformat versi 1, ≥ 25 kasus, id unik, dan mencakup semua fungsi', () => {
    expect(fixtures.version).toBe(1);
    expect(fixtures.cases.length).toBeGreaterThanOrEqual(25);
    const ids = fixtures.cases.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(fixtures.cases.map((c) => c.fn))).toEqual(
      new Set(Object.keys(engine)),
    );
    for (const c of fixtures.cases) {
      expect([c.id, 'expected' in c !== 'expectedError' in c]).toEqual([
        c.id,
        true,
      ]);
    }
  });

  it.each(fixtures.cases)('$id — $description', (c) => {
    if (c.expectedError === undefined) {
      expect(run(c)).toEqual(c.expected);
      return;
    }
    let error: unknown;
    try {
      run(c);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe(c.expectedError);
  });

  describe('konsistensi periode eksplisit (K-5)', () => {
    const DAY_MS = 86_400_000;
    const first = Date.UTC(2027, 0, 1) / DAY_MS;
    const last = Date.UTC(2028, 11, 31) / DAY_MS;
    const iso = (day: number): string =>
      new Date(day * DAY_MS).toISOString().slice(0, 10);
    const dayOf = (date: string): number => Date.parse(date) / DAY_MS;

    it('periodProgress = totalDays/daysLeft periodFor untuk setiap hari dan hari mulai', () => {
      const mismatches: unknown[] = [];
      for (let periodStartDay = 1; periodStartDay <= 31; periodStartDay++) {
        for (let day = first; day <= last; day++) {
          const today = iso(day);
          const p = periodFor({ today, periodStartDay });
          const progress = periodProgress({
            today,
            start: p.start,
            end: p.end,
          });
          if (
            progress.totalDays !== p.totalDays ||
            progress.daysLeft !== p.daysLeft
          ) {
            mismatches.push({ today, periodStartDay, p, progress });
          }
        }
      }
      expect(mismatches).toEqual([]);
    });

    it('periodAfter menyambung tanpa celah dan berakhir di batas periode alami baru', () => {
      const mismatches: unknown[] = [];
      for (let oldDay = 1; oldDay <= 31; oldDay++) {
        for (let newDay = 1; newDay <= 31; newDay++) {
          for (let day = first; day <= last; day += 5) {
            const previous = periodFor({
              today: iso(day),
              periodStartDay: oldDay,
            });
            const previousEnd = dayOf(previous.end);
            const after = periodAfter({
              previousEnd: previous.end,
              periodStartDay: newDay,
            });
            const afterStart = dayOf(after.start);
            const afterEnd = dayOf(after.end);
            const boundary = periodFor({
              today: iso(afterEnd + 1),
              periodStartDay: newDay,
            });
            const natural = periodFor({
              today: after.start,
              periodStartDay: newDay,
            });
            const ok =
              afterStart === previousEnd + 1 &&
              after.totalDays === afterEnd - afterStart + 1 &&
              after.totalDays >= 1 &&
              after.totalDays <= 31 &&
              boundary.start === iso(afterEnd + 1) &&
              natural.end === after.end;
            if (!ok) {
              mismatches.push({ oldDay, newDay, previous, after });
            }
          }
        }
      }
      expect(mismatches).toEqual([]);
    });
  });

  it('ENGINE_SHA256 cocok dengan budget-engine.ts dan fixtures.json', () => {
    const expected = ENGINE_FILES.map(
      (file) =>
        `${createHash('sha256').update(read(file)).digest('hex')}  ${file}`,
    );
    expect(
      read('ENGINE_SHA256').toString('utf8').trimEnd().split('\n'),
    ).toEqual(expected);
  });
});
