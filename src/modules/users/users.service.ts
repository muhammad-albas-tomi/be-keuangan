import { Injectable } from '@nestjs/common';
import { BaseService } from 'src/common/bases/base.service';
import { ConflictException } from 'src/common/bases/exceptions/templates/conflict.exception';
import { UnauthorizedException } from 'src/common/bases/exceptions/templates/unauthorized.exception';
import { QueryFailedError } from 'typeorm';
import { PasswordService } from '../auth/password/password.service';
import { UpdateUserDto } from './dto/update-user.dto';
import { User, USERS_USERNAME_UNIQUE } from './entities/user.entity';
import { reauthFailed } from './users.exceptions';
import { UsersRepository } from './users.repository';

type ProfileChanges = Partial<Pick<User, keyof UpdateUserDto>>;

const PROFILE_FIELDS: readonly (keyof UpdateUserDto)[] = [
  'name',
  'username',
  'timezone',
  'periodStartDay',
];

/** `QueryFailedError` menyalin properti error driver `pg` (`code`, `constraint`) ke dirinya. */
function isUsernameTaken(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    error.constraint === USERS_USERNAME_UNIQUE
  );
}

/**
 * Profil pengguna yang sedang masuk. Semua method menerima `userId` dari token
 * (`@CurrentUser('id')`), tidak pernah dari path/body.
 */
@Injectable()
export class UsersService extends BaseService<User, never, UpdateUserDto> {
  constructor(
    private readonly usersRepository: UsersRepository,
    private readonly passwords: PasswordService,
  ) {
    super(usersRepository);
  }

  /**
   * Token valid tetapi user sudah tidak ada (mis. akun dihapus sebelum access token
   * kedaluwarsa, D-20) → 401 `tokenInvalid`, sehingga klien keluar lewat alur refresh.
   */
  async findProfileOrFail(userId: string): Promise<User> {
    const user = await this.usersRepository.findOneBy({ id: userId });
    if (!user) {
      throw new UnauthorizedException(
        'tokenInvalid',
        'Access token is invalid or expired.',
      );
    }
    return user;
  }

  /**
   * Hanya field yang nilainya berbeda yang ditulis; bila tidak ada (termasuk mengirim
   * username sendiri), profil dikembalikan tanpa UPDATE. Bentrok username (case-insensitive,
   * karena tersimpan lowercase) → 409 `usernameTaken`, ditegakkan oleh `UQ_users_username`.
   */
  async updateProfile(userId: string, dto: UpdateUserDto): Promise<User> {
    const user = await this.findProfileOrFail(userId);

    const changes: ProfileChanges = {};
    for (const field of PROFILE_FIELDS) {
      const value = dto[field];
      if (value !== undefined && value !== user[field]) {
        Object.assign(changes, { [field]: value });
      }
    }
    if (Object.keys(changes).length === 0) return user;

    try {
      await this.usersRepository.update(
        { id: userId },
        { ...changes, updatedBy: userId },
      );
    } catch (error) {
      if (isUsernameTaken(error)) {
        throw new ConflictException(
          'Username is already taken.',
          'username',
          'usernameTaken',
        );
      }
      throw error;
    }

    // Baca ulang: `updatedAt` dari DB; user terhapus di antara kedua query → 401.
    return this.findProfileOrFail(userId);
  }

  /**
   * Hapus akun permanen (D-20, D-25): sandi diverifikasi (argon2) lalu baris `users` di-hard-delete.
   * Semua tabel milik pengguna (`UserOwnedEntity`) ikut terhapus oleh FK `ON DELETE CASCADE`.
   * Satu `DELETE` adalah satu statement atomik di Postgres: baris `users` dan seluruh baris
   * cascade-nya hilang bersama atau tidak sama sekali, jadi tidak perlu transaksi eksplisit.
   * `Repository.delete` menerbitkan `DELETE` sungguhan (bukan soft delete `deletedAt`).
   * Sandi salah → 401 `reauthFailed`, tidak ada yang dihapus. Dua permintaan serentak yang
   * sama-sama lolos verifikasi: yang kedua menghapus 0 baris dan tetap sukses (tujuannya tercapai).
   */
  async deleteAccount(userId: string, password: string): Promise<void> {
    const user = await this.findProfileOrFail(userId);
    if (!(await this.passwords.verify(user.passwordHash, password))) {
      throw reauthFailed();
    }
    await this.usersRepository.delete({ id: userId });
  }
}
