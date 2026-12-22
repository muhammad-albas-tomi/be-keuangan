import { Injectable } from '@nestjs/common';
import { ConflictException } from 'src/common/bases/exceptions/templates/conflict.exception';
import { NotFoundException } from 'src/common/bases/exceptions/templates/not-found.exception';
import { UserScopedService } from 'src/common/bases/user-scoped.service';
import { lockUserWrites } from 'src/common/database/user-lock';
import {
  RECURRING_RULES_ACCOUNT_FK,
  RecurringRule,
} from '../recurring/entities/recurring-rule.entity';
import {
  Transaction,
  TRANSACTIONS_ACCOUNT_FK,
  TRANSACTIONS_TO_ACCOUNT_FK,
} from '../transactions/entities/transaction.entity';
import {
  FindOptionsWhere,
  IsNull,
  Not,
  QueryDeepPartialEntity,
  QueryFailedError,
} from 'typeorm';
import { AccountsRepository } from './accounts.repository';
import { CreateAccountDto } from './dto/create-account.dto';
import { FilteringAccountDto } from './dto/filtering-account.dto';
import { UpdateAccountDto } from './dto/update-account.dto';
import { Account, ACCOUNTS_USER_NAME_UNIQUE } from './entities/account.entity';
import { AccountStatus } from './enums/account-status.enum';

/** Akun beserta saldo terkininya (F04-4); `balance` bukan kolom DB. */
export type AccountWithBalance = Account & { balance: number };

/** Pesan 409 `accountHasTransactions` (F04-5): ada transaksi, termasuk tombstone, yang merujuk akun. */
const accountHasTransactions = () =>
  new ConflictException(
    'Akun masih dipakai transaksi sehingga tidak bisa dihapus. Arsipkan akun ini.',
    'id',
    'accountHasTransactions',
  );

/** Pesan 409 `accountHasRecurringRules` (kontrak S3 §3): aturan berulang, aktif maupun dijeda, merujuk akun. */
const accountHasRecurringRules = () =>
  new ConflictException(
    'Akun masih dipakai transaksi berulang sehingga tidak bisa dihapus. Hapus aturan berulangnya, atau arsipkan akun ini.',
    'id',
    'accountHasRecurringRules',
  );

/** 409 per FK yang menahan `DELETE accounts` (balapan dengan penulis tanpa `lockUserWrites`, B4). */
const CONFLICT_BY_FOREIGN_KEY: Record<string, () => ConflictException> = {
  [TRANSACTIONS_ACCOUNT_FK]: accountHasTransactions,
  [TRANSACTIONS_TO_ACCOUNT_FK]: accountHasTransactions,
  [RECURRING_RULES_ACCOUNT_FK]: accountHasRecurringRules,
};

const STATUS_WHERE: Record<AccountStatus, FindOptionsWhere<Account>> = {
  [AccountStatus.ACTIVE]: { archivedAt: IsNull() },
  [AccountStatus.ARCHIVED]: { archivedAt: Not(IsNull()) },
  [AccountStatus.ALL]: {},
};

/** Akun/dompet milik pengguna (F04). Semua akses lewat `UserScopedService` (D-15). */
@Injectable()
export class AccountsService extends UserScopedService<Account> {
  constructor(private readonly accounts: AccountsRepository) {
    super(accounts);
  }

  async findAll(
    userId: string,
    { status, ...query }: FilteringAccountDto,
  ): Promise<[AccountWithBalance[], number]> {
    const [accounts, total] = await this.findAllForUser(
      userId,
      query,
      STATUS_WHERE[status],
    );
    return [await this.withBalances(userId, accounts), total];
  }

  async findOne(userId: string, id: string): Promise<AccountWithBalance> {
    const account = await this.findOneForUserOrFail(userId, id);
    return (await this.withBalances(userId, [account]))[0];
  }

  async create(
    userId: string,
    dto: CreateAccountDto,
  ): Promise<AccountWithBalance> {
    const account = await withNameConflict(this.createForUser(userId, dto));
    return (await this.withBalances(userId, [account]))[0];
  }

  async update(
    userId: string,
    id: string,
    { archived, ...fields }: UpdateAccountDto,
  ): Promise<AccountWithBalance> {
    const data: QueryDeepPartialEntity<Account> = { ...fields };
    if (archived !== undefined) {
      // Arsip idempoten: waktu arsip pertama dipertahankan bila akun sudah diarsip.
      data.archivedAt = archived ? () => 'COALESCE("archivedAt", now())' : null;
    }
    const account = await withNameConflict(
      this.updateForUser(userId, id, data),
    );
    return (await this.withBalances(userId, [account]))[0];
  }

  /**
   * Hapus permanen (F04-5). Dalam satu transaksi di bawah `lockUserWrites` supaya tidak
   * menyalip penulisan transaksi (sinkron) milik pengguna yang sama. Akun yang masih dirujuk
   * baris `transactions` mana pun (`accountId`/`toAccountId`, termasuk tombstone, D-30) → 409
   * `accountHasTransactions`. Akun yang dirujuk aturan berulang (aktif maupun dijeda) → 409
   * `accountHasRecurringRules`. Urutan cek: transaksi dulu, karena akun bertransaksi tidak bisa
   * dihapus sama sekali (jalan keluarnya arsip), sedangkan aturan masih bisa dihapus pengguna.
   * Penulis yang tidak memakai kunci tetap tertahan FK `NO ACTION`: 23503 pada FK akun
   * (`transactions` maupun `recurring_rules`) dipetakan ke 409 dengan kode yang sesuai (B4).
   */
  async remove(userId: string, id: string): Promise<void> {
    try {
      await this.accounts.manager.transaction(async (manager) => {
        await lockUserWrites(manager, userId);

        const owned = await manager.existsBy(Account, {
          id,
          userId,
          deletedAt: IsNull(),
        });
        if (!owned) {
          throw new NotFoundException('Account tidak ditemukan', 'id');
        }

        // `withDeleted`: tombstone (soft delete) tetap merujuk akun lewat FK (D-30).
        const referenced = await manager.exists(Transaction, {
          withDeleted: true,
          where: [
            { userId, accountId: id },
            { userId, toAccountId: id },
          ],
        });
        if (referenced) throw accountHasTransactions();

        // `withDeleted`: FK berlaku untuk baris apa pun, termasuk yang soft-deleted.
        const usedByRule = await manager.exists(RecurringRule, {
          withDeleted: true,
          where: { userId, accountId: id },
        });
        if (usedByRule) throw accountHasRecurringRules();

        await manager.delete(Account, { id, userId });
      });
    } catch (error) {
      const conflict = accountForeignKeyConflict(error);
      if (conflict) throw conflict;
      throw error;
    }
  }

  /**
   * Memasang `balance` = `openingBalance` + Σpergerakan transaksi (F04-4) pada `accounts`
   * dengan satu query agregat untuk seluruh halaman. Dihitung dengan `bigint` supaya
   * penjumlahan tidak kehilangan presisi sebelum diperiksa `isSafeInteger` (D-13).
   */
  private async withBalances(
    userId: string,
    accounts: Account[],
  ): Promise<AccountWithBalance[]> {
    const movements = await this.accounts.sumMovements(
      userId,
      accounts.map(({ id }) => id),
    );
    return accounts.map((account) => {
      const balance =
        BigInt(account.openingBalance) + (movements.get(account.id) ?? 0n);
      if (
        balance > BigInt(Number.MAX_SAFE_INTEGER) ||
        balance < BigInt(Number.MIN_SAFE_INTEGER)
      ) {
        throw new RangeError(
          `Saldo akun ${account.id} di luar rentang safe integer`,
        );
      }
      return Object.assign(account, { balance: Number(balance) });
    });
  }
}

/** 409 untuk 23503 pada FK yang merujuk akun (dikenali dari nama constraint); selain itu `undefined`. */
function accountForeignKeyConflict(
  error: unknown,
): ConflictException | undefined {
  if (
    error instanceof QueryFailedError &&
    'code' in error &&
    error.code === '23503' &&
    'constraint' in error &&
    typeof error.constraint === 'string' &&
    Object.hasOwn(CONFLICT_BY_FOREIGN_KEY, error.constraint)
  ) {
    return CONFLICT_BY_FOREIGN_KEY[error.constraint]();
  }
  return undefined;
}

/** 23505 pada indeks nama → 409 `accountNameTaken`; error lain diteruskan apa adanya. */
async function withNameConflict<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    // QueryFailedError menyalin properti error `pg` (termasuk `constraint`) ke dirinya.
    if (
      error instanceof QueryFailedError &&
      'constraint' in error &&
      error.constraint === ACCOUNTS_USER_NAME_UNIQUE
    ) {
      throw new ConflictException(
        'Nama akun sudah dipakai.',
        'name',
        'accountNameTaken',
      );
    }
    throw error;
  }
}
