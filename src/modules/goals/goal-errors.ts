import { ConflictException } from 'src/common/bases/exceptions/templates/conflict.exception';
import { QueryFailedError } from 'typeorm';
import { GOALS_USER_PRIMARY_UNIQUE } from './entities/goal.entity';

/**
 * 23505 pada indeks unik parsial target utama (`UQ_goals_user_primary`) → 409
 * `goalPrimaryConflict`; error lain diteruskan apa adanya. Di bawah `lockUserWrites` bentrok
 * ini tidak seharusnya terjadi (penulis lain yang melewati kunci, atau bug urutan turunkan →
 * naikkan), jadi hasilnya konflik yang bisa dicoba ulang, bukan 500.
 */
export async function withPrimaryConflict<T>(
  operation: Promise<T>,
): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    // QueryFailedError menyalin properti error `pg` (termasuk `code`, `constraint`) ke dirinya.
    if (
      error instanceof QueryFailedError &&
      'code' in error &&
      error.code === '23505' &&
      'constraint' in error &&
      error.constraint === GOALS_USER_PRIMARY_UNIQUE
    ) {
      throw new ConflictException(
        'Target utama berubah bersamaan. Muat ulang lalu coba lagi.',
        'isPrimary',
        'goalPrimaryConflict',
      );
    }
    throw error;
  }
}
