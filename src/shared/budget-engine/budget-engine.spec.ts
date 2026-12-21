import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  dailyLimit,
  dailySnapshot,
  flexibleFund,
  periodFor,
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
