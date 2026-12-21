import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, QueryFailedError } from 'typeorm';
import { BaseExceptionResponse } from '../../../common/bases/base.response';
import { CategoriesService } from '../../categories/categories.service';
import {
  User,
  USERS_EMAIL_UNIQUE,
  USERS_USERNAME_UNIQUE,
} from '../../users/entities/user.entity';
import { conflict, emailTaken, usernameTaken } from '../auth.exceptions';

const UNIQUE_VIOLATION = '23505';
const CONFLICT_BY_CONSTRAINT: Record<string, () => BaseExceptionResponse> = {
  [USERS_EMAIL_UNIQUE]: emailTaken,
  [USERS_USERNAME_UNIQUE]: usernameTaken,
};

/** Data pengguna baru; `email`/`username` sudah dinormalisasi DTO, `passwordHash` sudah di-hash. */
export type ProvisionUserInput = Pick<
  User,
  'email' | 'username' | 'name' | 'passwordHash'
>;

/**
 * Menyiapkan pengguna baru: insert `users` + seed kategori bawaan (D-23) dalam SATU transaksi,
 * sehingga tidak pernah ada pengguna tanpa kategori bawaan (atau kategori yatim) bila salah satunya gagal.
 */
@Injectable()
export class UserProvisioningService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly categories: CategoriesService,
  ) {}

  /**
   * Pelanggaran unik email/username (23505, mis. dua register serentak) dipetakan ke 409
   * `emailTaken`/`usernameTaken` lewat nama constraint. Dipetakan **setelah** transaksi rollback:
   * di Postgres 23505 membatalkan transaksi, jadi tidak ada langkah lanjutan di dalamnya.
   * `timezone`/`periodStartDay` memakai default DB.
   */
  async provision(input: ProvisionUserInput): Promise<User> {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const user = await manager.save(manager.create(User, input));
        await this.categories.seedDefaults(user.id, manager);
        return user;
      });
    } catch (error) {
      const taken = uniqueConflictOf(error);
      if (taken) throw conflict([taken]);
      throw error;
    }
  }
}

function uniqueConflictOf(error: unknown): BaseExceptionResponse | undefined {
  if (!(error instanceof QueryFailedError)) return undefined;
  const { code, constraint } = error.driverError as {
    code?: string;
    constraint?: string;
  };
  return code === UNIQUE_VIOLATION && constraint
    ? CONFLICT_BY_CONSTRAINT[constraint]?.()
    : undefined;
}
