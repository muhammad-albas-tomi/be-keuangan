import { randomUUID } from 'node:crypto';
import { DataSource, DeepPartial } from 'typeorm';
import { Account } from '../../src/modules/accounts/entities/account.entity';
import { AccountType } from '../../src/modules/accounts/enums/account-type.enum';
import { Categories } from '../../src/modules/categories/entities/categories.entity';
import { CategoryKind } from '../../src/modules/categories/enums/kind.enum';
import { Transaction } from '../../src/modules/transactions/entities/transaction.entity';
import { TransactionSource } from '../../src/modules/transactions/enums/transaction-source.enum';
import { TransactionType } from '../../src/modules/transactions/enums/transaction-type.enum';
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

const randomSuffix = () => randomUUID().replace(/-/g, '').slice(0, 12);

/** Menyimpan satu `Account` milik `userId` (nama unik acak, dompet tunai, saldo awal 0). */
export async function createAccount(
  ds: DataSource,
  userId: string,
  overrides: DeepPartial<Account> = {},
): Promise<Account> {
  const repository = ds.getRepository(Account);

  return repository.save(
    repository.create({
      name: `Akun ${randomSuffix()}`,
      type: AccountType.CASH,
      icon: 'wallet',
      openingBalance: 0,
      ...overrides,
      userId,
    }),
  );
}

/** Menyimpan satu `Categories` milik `userId` (nama unik acak, fleksibel, tanpa jatah). */
export async function createCategory(
  ds: DataSource,
  userId: string,
  overrides: DeepPartial<Categories> = {},
): Promise<Categories> {
  const repository = ds.getRepository(Categories);

  return repository.save(
    repository.create({
      name: `Kategori ${randomSuffix()}`,
      kind: CategoryKind.FLEXIBLE,
      monthlyLimit: null,
      ...overrides,
      userId,
    }),
  );
}

/**
 * Menyimpan satu `Transaction` milik `userId`. Tanpa `overrides` hasilnya pengeluaran manual
 * Rp 10.000 pada akun dan kategori baru. Hanya relasi yang dibutuhkan bentuk transaksinya yang
 * dibuat otomatis: `accountId` selalu, `categoryId` untuk pengeluaran manual, `toAccountId`
 * untuk transfer. Nilai eksplisit (termasuk `null`) tidak pernah ditimpa, sehingga uji
 * constraint bisa membangun baris yang sengaja tidak valid dan menunggu DB menolaknya.
 */
export async function createTransaction(
  ds: DataSource,
  userId: string,
  overrides: DeepPartial<Transaction> = {},
): Promise<Transaction> {
  const type = overrides.type ?? TransactionType.EXPENSE;
  const source = overrides.source ?? TransactionSource.MANUAL;
  const accountId = overrides.accountId ?? (await createAccount(ds, userId)).id;
  const toAccountId =
    overrides.toAccountId !== undefined
      ? overrides.toAccountId
      : type === TransactionType.TRANSFER
        ? (await createAccount(ds, userId)).id
        : null;
  const categoryId =
    overrides.categoryId !== undefined
      ? overrides.categoryId
      : type === TransactionType.EXPENSE && source === TransactionSource.MANUAL
        ? (await createCategory(ds, userId)).id
        : null;
  const repository = ds.getRepository(Transaction);

  return repository.save(
    repository.create({
      amount: 10_000,
      occurredOn: '2026-12-21',
      occurredAt: new Date('2026-12-21T05:00:00.000Z'),
      note: null,
      clientId: randomUUID(),
      ...overrides,
      type,
      source,
      accountId,
      toAccountId,
      categoryId,
      userId,
    }),
  );
}
