import { randomUUID } from 'node:crypto';
import { DataSource, DeepPartial } from 'typeorm';
import { User } from '../../src/modules/users/entities/user.entity';

/**
 * Bukan hash argon2 yang valid, sehingga login dengan sandi apa pun gagal.
 * Uji login/reauth wajib mengirim `passwordHash` hasil hash sandinya sendiri.
 */
export const UNUSABLE_PASSWORD_HASH = '!unusable-test-password-hash';

/** Menyimpan satu `User` dengan email/username unik acak; `overrides` menimpa default. */
export async function createUser(
  ds: DataSource,
  overrides: DeepPartial<User> = {},
): Promise<User> {
  const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
  const repository = ds.getRepository(User);

  return repository.save(
    repository.create({
      email: `user_${suffix}@example.test`,
      username: `user_${suffix}`,
      passwordHash: UNUSABLE_PASSWORD_HASH,
      name: `Pengguna ${suffix}`,
      ...overrides,
    }),
  );
}
