import { Injectable, Logger } from '@nestjs/common';
import { BaseService } from 'src/common/bases/base.service';
import { ConflictException } from 'src/common/bases/exceptions/templates/conflict.exception';
import { UnauthorizedException } from 'src/common/bases/exceptions/templates/unauthorized.exception';
import { lockUserWrites } from 'src/common/database/user-lock';
import { LocalDate, toLocalDate } from 'src/shared/budget-engine/budget-engine';
import {
  IsNull,
  LessThanOrEqual,
  MoreThan,
  Not,
  QueryFailedError,
} from 'typeorm';
import { PasswordService } from '../auth/password/password.service';
import { UpdateUserDto } from './dto/update-user.dto';
import { User, USERS_USERNAME_UNIQUE } from './entities/user.entity';
import { reauthFailed } from './users.exceptions';
import { UsersRepository } from './users.repository';

/** Field yang langsung ditulis apa adanya; `timezone` tertunda (D-06), lihat `pendingTimezoneChanges`. */
const PROFILE_FIELDS = ['name', 'username', 'periodStartDay'] as const;

type ProfileChanges = Partial<
  Pick<
    User,
    | (typeof PROFILE_FIELDS)[number]
    | 'pendingTimezone'
    | 'pendingTimezoneEffectiveOn'
  >
>;

/** Kandidat `applyPendingTimezones`; WHERE kueri (dan CHECK tabel) menjamin kedua kolom pending terisi. */
type PendingCandidate = Pick<User, 'id' | 'timezone'> & {
  pendingTimezone: string;
  pendingTimezoneEffectiveOn: LocalDate;
};

export type PendingTimezonesResult = { applied: number; failed: number };

/** Ukuran halaman kandidat zona tertunda (keyset per `id`). */
export const PENDING_TIMEZONE_PAGE_SIZE = 100;

/** Tanggal lokal instan `now` di zona IANA `timeZone` (konversi engine, D-06). */
function localDateIn(now: Date, timeZone: string): LocalDate {
  return toLocalDate({ instant: now.toISOString(), timeZone });
}

/** `date` + 1 hari kalender. Aritmetika UTC atas label tanggal, bukan instan, jadi bebas DST. */
function nextLocalDate(date: LocalDate): LocalDate {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/**
 * Perubahan kolom pending untuk `PATCH /me { timezone }` (D-06, kontrak S3 §5). `timezone`
 * efektif tidak pernah diubah di sini:
 * - sama dengan zona efektif → pending dihapus;
 * - sama dengan zona yang sudah tertunda → tidak berubah (`effectiveOn` awal dipertahankan);
 * - zona lain → pending baru menimpa yang lama, `effectiveOn` = besok menurut zona efektif.
 */
function pendingTimezoneChanges(
  user: User,
  timezone: string,
  now: Date,
): ProfileChanges {
  if (timezone === user.timezone) {
    return user.pendingTimezone === null
      ? {}
      : { pendingTimezone: null, pendingTimezoneEffectiveOn: null };
  }
  if (timezone === user.pendingTimezone) return {};
  return {
    pendingTimezone: timezone,
    pendingTimezoneEffectiveOn: nextLocalDate(localDateIn(now, user.timezone)),
  };
}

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
  private readonly logger = new Logger(UsersService.name);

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
   * `timezone` tidak langsung berlaku (D-06): ditulis sebagai zona tertunda, lihat
   * `pendingTimezoneChanges`; `now` menentukan "besok" (disuntik oleh tes).
   */
  async updateProfile(
    userId: string,
    dto: UpdateUserDto,
    now: Date = new Date(),
  ): Promise<User> {
    const user = await this.findProfileOrFail(userId);

    const changes: ProfileChanges = {};
    for (const field of PROFILE_FIELDS) {
      const value = dto[field];
      if (value !== undefined && value !== user[field]) {
        Object.assign(changes, { [field]: value });
      }
    }
    if (dto.timezone !== undefined) {
      Object.assign(changes, pendingTimezoneChanges(user, dto.timezone, now));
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
   * Langkah worker zona tertunda (D-06, kontrak S3 §5/§7): `timezone = pendingTimezone` dan
   * pending dikosongkan bila tanggal lokal `now` di zona lama DAN zona baru sama-sama
   * ≥ `effectiveOn`, sehingga tanggal lokal pengguna tidak pernah mundur. Idempoten: baris yang
   * sudah diterapkan tidak lagi menjadi kandidat. Tabel lain (mis. `daily_snapshots`) tidak disentuh.
   *
   * Kandidat dibaca berhalaman (keyset `id`) dan hanya baris ber-pending yang `effectiveOn`-nya
   * ≤ tanggal UTC `now` + 1 (tanggal lokal zona mana pun tidak melewati itu, offset maks +14:00).
   * Tiap pengguna diterapkan dalam transaksinya sendiri; kegagalan satu pengguna (mis. zona di DB
   * tidak dikenal `Intl`) dicatat di log, dihitung `failed`, dan tidak menghentikan yang lain.
   */
  async applyPendingTimezones(now: Date): Promise<PendingTimezonesResult> {
    const latestEffectiveOn = nextLocalDate(now.toISOString().slice(0, 10));
    const result: PendingTimezonesResult = { applied: 0, failed: 0 };
    let cursor: string | undefined;

    for (;;) {
      const page = (await this.usersRepository.find({
        select: {
          id: true,
          timezone: true,
          pendingTimezone: true,
          pendingTimezoneEffectiveOn: true,
        },
        where: {
          pendingTimezone: Not(IsNull()),
          pendingTimezoneEffectiveOn: LessThanOrEqual(latestEffectiveOn),
          ...(cursor !== undefined && { id: MoreThan(cursor) }),
        },
        order: { id: 'ASC' },
        take: PENDING_TIMEZONE_PAGE_SIZE,
      })) as PendingCandidate[];

      for (const candidate of page) {
        try {
          if (await this.applyPendingTimezone(candidate, now)) {
            result.applied += 1;
          }
        } catch (error) {
          result.failed += 1;
          this.logger.error(
            `Gagal menerapkan zona waktu tertunda pengguna ${candidate.id}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }

      if (page.length < PENDING_TIMEZONE_PAGE_SIZE) return result;
      cursor = page[page.length - 1].id;
    }
  }

  /**
   * `true` bila zona pengguna ini diterapkan. Di bawah `lockUserWrites` supaya pergantian zona
   * tidak menyalip penulisan transaksi yang memvalidasi `occurredOn` dengan `users.timezone`.
   * UPDATE bersyarat pada nilai yang dievaluasi: `PATCH /me` serentak yang mengganti atau
   * menghapus pending membuat 0 baris berubah (dilewati, dievaluasi lagi di tick berikutnya).
   */
  private async applyPendingTimezone(
    {
      id,
      timezone,
      pendingTimezone,
      pendingTimezoneEffectiveOn: effectiveOn,
    }: PendingCandidate,
    now: Date,
  ): Promise<boolean> {
    if (
      localDateIn(now, timezone) < effectiveOn ||
      localDateIn(now, pendingTimezone) < effectiveOn
    ) {
      return false;
    }

    return this.usersRepository.manager.transaction(async (manager) => {
      await lockUserWrites(manager, id);
      const { affected } = await manager
        .createQueryBuilder()
        .update(User)
        .set({
          timezone: () => '"pendingTimezone"',
          pendingTimezone: null,
          pendingTimezoneEffectiveOn: null,
        })
        .where({
          id,
          timezone,
          pendingTimezone,
          pendingTimezoneEffectiveOn: effectiveOn,
        })
        .execute();
      return affected === 1;
    });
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
