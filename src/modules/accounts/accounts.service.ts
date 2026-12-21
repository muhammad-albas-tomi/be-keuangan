import { Injectable } from '@nestjs/common';
import { ConflictException } from 'src/common/bases/exceptions/templates/conflict.exception';
import { UserScopedService } from 'src/common/bases/user-scoped.service';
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

const STATUS_WHERE: Record<AccountStatus, FindOptionsWhere<Account>> = {
  [AccountStatus.ACTIVE]: { archivedAt: IsNull() },
  [AccountStatus.ARCHIVED]: { archivedAt: Not(IsNull()) },
  [AccountStatus.ALL]: {},
};

/** Akun/dompet milik pengguna (F04). Semua akses lewat `UserScopedService` (D-15). */
@Injectable()
export class AccountsService extends UserScopedService<Account> {
  constructor(repository: AccountsRepository) {
    super(repository);
  }

  findAll(
    userId: string,
    { status, ...query }: FilteringAccountDto,
  ): Promise<[Account[], number]> {
    return this.findAllForUser(userId, query, STATUS_WHERE[status]);
  }

  findOne(userId: string, id: string): Promise<Account> {
    return this.findOneForUserOrFail(userId, id);
  }

  create(userId: string, dto: CreateAccountDto): Promise<Account> {
    return withNameConflict(this.createForUser(userId, dto));
  }

  update(
    userId: string,
    id: string,
    { archived, ...fields }: UpdateAccountDto,
  ): Promise<Account> {
    const data: QueryDeepPartialEntity<Account> = { ...fields };
    if (archived !== undefined) {
      // Arsip idempoten: waktu arsip pertama dipertahankan bila akun sudah diarsip.
      data.archivedAt = archived ? () => 'COALESCE("archivedAt", now())' : null;
    }
    return withNameConflict(this.updateForUser(userId, id, data));
  }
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
