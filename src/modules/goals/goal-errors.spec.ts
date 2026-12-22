import { ConflictException } from 'src/common/bases/exceptions/templates/conflict.exception';
import { QueryFailedError } from 'typeorm';
import { withPrimaryConflict } from './goal-errors';

const pgError = (code: string, constraint: string) =>
  new QueryFailedError(
    'UPDATE "goals"',
    [],
    Object.assign(new Error('duplicate key'), { code, constraint }),
  );

describe('withPrimaryConflict', () => {
  it('23505 pada UQ_goals_user_primary → 409 goalPrimaryConflict', async () => {
    const result = withPrimaryConflict(
      Promise.reject(pgError('23505', 'UQ_goals_user_primary')),
    );

    await expect(result).rejects.toBeInstanceOf(ConflictException);
    await expect(result).rejects.toMatchObject({
      status: 409,
      response: { code: 'goalPrimaryConflict', attr: 'isPrimary' },
    });
  });

  it.each([
    ['indeks unik lain', pgError('23505', 'UQ_accounts_user_name')],
    [
      'kode lain pada indeks yang sama',
      pgError('23503', 'UQ_goals_user_primary'),
    ],
    ['error biasa', new Error('boom')],
  ])('%s diteruskan apa adanya', async (_label, error) => {
    await expect(withPrimaryConflict(Promise.reject(error))).rejects.toBe(
      error,
    );
  });

  it('hasil sukses dikembalikan', async () => {
    await expect(withPrimaryConflict(Promise.resolve(7))).resolves.toBe(7);
  });
});
