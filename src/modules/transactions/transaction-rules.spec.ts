import { QueryFailedError } from 'typeorm';
import {
  TRANSACTIONS_ACCOUNT_FK,
  TRANSACTIONS_CATEGORY_FK,
  TRANSACTIONS_TO_ACCOUNT_FK,
} from './entities/transaction.entity';
import {
  addDays,
  mapWriteFailure,
  validateOccurredOn,
} from './transaction-rules';

const pgError = (code: string, constraint?: string): QueryFailedError =>
  new QueryFailedError(
    'INSERT',
    [],
    Object.assign(new Error('pg'), { code, constraint }),
  );

describe('addDays', () => {
  it.each([
    ['2026-12-31', 1, '2027-01-01'],
    ['2028-02-28', 1, '2028-02-29'],
    ['2027-02-28', 1, '2027-03-01'],
    ['2026-12-21', 2, '2026-12-23'],
  ])('%s + %i hari = %s', (date, days, expected) => {
    expect(addDays(date, days)).toBe(expected);
  });
});

describe('validateOccurredOn', () => {
  it('hari ini + 1 lolos, hari ini + 2 ditolak (A-22)', () => {
    expect(validateOccurredOn('2026-12-22', '2026-12-21')).toEqual([]);
    expect(validateOccurredOn('2026-12-23', '2026-12-21')).toEqual([
      expect.objectContaining({
        code: 'occurredOnInFuture',
        attr: 'occurredOn',
      }),
    ]);
  });

  it('melewati batas bulan dan tahun', () => {
    expect(validateOccurredOn('2027-01-01', '2026-12-31')).toEqual([]);
    expect(validateOccurredOn('2027-01-02', '2026-12-31')).toHaveLength(1);
  });
});

describe('mapWriteFailure', () => {
  it.each([
    [TRANSACTIONS_ACCOUNT_FK, 'accountNotFound', 'accountId'],
    [TRANSACTIONS_TO_ACCOUNT_FK, 'accountNotFound', 'toAccountId'],
    [TRANSACTIONS_CATEGORY_FK, 'categoryNotFound', 'categoryId'],
  ])('23503 %s → rejected %s (%s)', (constraint, code, attr) => {
    expect(mapWriteFailure(pgError('23503', constraint))).toEqual({
      kind: 'rejected',
      error: expect.objectContaining({ code, attr }) as unknown,
    });
  });

  it('23505 → unique; FK lain dan galat non-DB diteruskan (null)', () => {
    expect(mapWriteFailure(pgError('23505', 'UQ_x'))).toEqual({
      kind: 'unique',
    });
    expect(mapWriteFailure(pgError('23503', 'FK_other'))).toBeNull();
    expect(mapWriteFailure(pgError('23514', 'CHK_x'))).toBeNull();
    expect(mapWriteFailure(new Error('boom'))).toBeNull();
  });
});
