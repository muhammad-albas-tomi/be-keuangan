import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { parseSyncOperation, parseTransactionInput } from './validation';

const ID = '3f0c2a1e-8b7d-4c5e-9f6a-1b2c3d4e5f60';
const OTHER = 'b9a3c0de-1111-4222-8333-444455556666';

const input = (overrides: Record<string, unknown> = {}) => ({
  type: 'expense',
  source: 'manual',
  accountId: ID,
  toAccountId: null,
  categoryId: OTHER,
  amount: 1000,
  occurredOn: '2026-12-21',
  occurredAt: '2026-12-21T12:30:00+07:00',
  note: null,
  ...overrides,
});

const codes = (result: unknown) =>
  (result as BaseExceptionResponse[]).map(({ code, attr }) => [attr, code]);

describe('parseTransactionInput', () => {
  it('note di-trim dan string kosong menjadi null', async () => {
    await expect(
      parseTransactionInput(input({ note: '  halo  ' })),
    ).resolves.toMatchObject({ note: 'halo' });
    await expect(
      parseTransactionInput(input({ note: '   ' })),
    ).resolves.toMatchObject({ note: null });
  });

  it('note 200 karakter setelah trim lolos, 201 ditolak', async () => {
    await expect(
      parseTransactionInput(input({ note: ` ${'x'.repeat(200)} ` })),
    ).resolves.toMatchObject({ note: 'x'.repeat(200) });
    expect(
      codes(await parseTransactionInput(input({ note: 'x'.repeat(201) }))),
    ).toEqual([['note', 'maxLength']]);
  });

  it.each([
    ['2026-13-01'],
    ['2026-02-29'],
    ['21-12-2026'],
    ['2026-12-21T00:00:00Z'],
  ])('occurredOn %s ditolak', async (occurredOn) => {
    const result = await parseTransactionInput(input({ occurredOn }));
    expect(codes(result)[0][0]).toBe('occurredOn');
  });

  it.each([
    ['2026-12-21T12:30:00'],
    ['2026-12-21 12:30:00+07:00'],
    ['2026-12-21T25:30:00Z'],
    ['2026-12-21'],
  ])('occurredAt %s ditolak', async (occurredAt) => {
    const result = await parseTransactionInput(input({ occurredAt }));
    expect(codes(result)).toEqual([['occurredAt', expect.any(String)]]);
  });

  it.each([['2026-12-21T12:30:00Z'], ['2026-12-21T12:30:00.123-05:30']])(
    'occurredAt %s diterima',
    async (occurredAt) => {
      await expect(
        parseTransactionInput(input({ occurredAt })),
      ).resolves.toMatchObject({ occurredAt });
    },
  );

  it('field null hanya untuk yang boleh null; field hilang ditolak', async () => {
    expect(
      codes(await parseTransactionInput(input({ accountId: null }))),
    ).toEqual([['accountId', 'isNotEmpty']]);
    const missing: Record<string, unknown> = input();
    delete missing.toAccountId;
    expect(codes(await parseTransactionInput(missing))).toEqual([
      ['toAccountId', 'isNotEmpty'],
    ]);
  });
});

describe('parseSyncOperation', () => {
  it('create, update, dan delete dikenali dari baseVersion dan deleted', async () => {
    const base = { clientId: ID, id: OTHER };
    await expect(
      parseSyncOperation({ ...base, baseVersion: null, data: {} }),
    ).resolves.toMatchObject({ kind: 'create' });
    await expect(
      parseSyncOperation({ ...base, baseVersion: 3, data: {} }),
    ).resolves.toMatchObject({ kind: 'update', baseVersion: 3 });
    await expect(
      parseSyncOperation({ ...base, baseVersion: 'abaikan', deleted: true }),
    ).resolves.toMatchObject({ kind: 'delete' });
  });

  it('baseVersion non-integer atau < 1 ditolak untuk create/update', async () => {
    for (const baseVersion of [0, -1, 1.5, '1']) {
      const result = await parseSyncOperation({
        clientId: ID,
        id: OTHER,
        baseVersion,
        data: {},
      });
      expect(codes(result)).toEqual([['baseVersion', expect.any(String)]]);
    }
  });
});
