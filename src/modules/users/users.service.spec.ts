import { HttpException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { PasswordService } from '../auth/password/password.service';
import {
  User,
  USERS_EMAIL_UNIQUE,
  USERS_USERNAME_UNIQUE,
} from './entities/user.entity';
import { UsersRepository } from './users.repository';
import { UsersService } from './users.service';

const USER_ID = '3f0c2a1e-8b7d-4c5e-9f6a-1b2c3d4e5f60';

function makeUser(overrides: Partial<User> = {}): User {
  return Object.assign(new User(), {
    id: USER_ID,
    email: 'budi@example.com',
    username: 'budi',
    passwordHash: 'hash',
    name: 'Budi',
    timezone: 'Asia/Jakarta',
    periodStartDay: 1,
    pendingTimezone: null,
    pendingTimezoneEffectiveOn: null,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  });
}

function uniqueViolation(constraint: string): QueryFailedError {
  const driverError = Object.assign(new Error('duplicate key'), {
    code: '23505',
    constraint,
  });
  return new QueryFailedError('UPDATE "users" ...', [], driverError);
}

function errorBody(error: unknown): { status: number; body: unknown } {
  if (!(error instanceof HttpException)) throw error;
  return { status: error.getStatus(), body: error.getResponse() };
}

describe('UsersService', () => {
  let repository: {
    findOneBy: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
  let passwords: { verify: jest.Mock };
  let service: UsersService;

  beforeEach(() => {
    repository = {
      findOneBy: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    passwords = { verify: jest.fn() };
    service = new UsersService(
      repository as unknown as UsersRepository,
      passwords as unknown as PasswordService,
    );
  });

  describe('findProfileOrFail', () => {
    it('mencari berdasarkan id dari token', async () => {
      const user = makeUser();
      repository.findOneBy.mockResolvedValue(user);
      await expect(service.findProfileOrFail(USER_ID)).resolves.toBe(user);
      expect(repository.findOneBy).toHaveBeenCalledWith({ id: USER_ID });
    });

    it('user sudah tidak ada → 401 tokenInvalid', async () => {
      repository.findOneBy.mockResolvedValue(null);
      const error: unknown = await service
        .findProfileOrFail(USER_ID)
        .catch((e: unknown) => e);
      expect(errorBody(error)).toMatchObject({
        status: 401,
        body: { code: 'tokenInvalid', attr: null },
      });
    });
  });

  describe('deleteAccount', () => {
    it('sandi cocok → verifikasi terhadap hash tersimpan, lalu DELETE berdasarkan id token', async () => {
      repository.findOneBy.mockResolvedValue(makeUser());
      passwords.verify.mockResolvedValue(true);

      await expect(
        service.deleteAccount(USER_ID, 'rahasia-sekali'),
      ).resolves.toBeUndefined();
      expect(passwords.verify).toHaveBeenCalledWith('hash', 'rahasia-sekali');
      expect(repository.delete).toHaveBeenCalledWith({ id: USER_ID });
    });

    it('sandi salah → 401 reauthFailed tanpa DELETE', async () => {
      repository.findOneBy.mockResolvedValue(makeUser());
      passwords.verify.mockResolvedValue(false);

      const error: unknown = await service
        .deleteAccount(USER_ID, 'salah')
        .catch((e: unknown) => e);
      expect(errorBody(error)).toMatchObject({
        status: 401,
        body: { code: 'reauthFailed', attr: null },
      });
      expect(repository.delete).not.toHaveBeenCalled();
    });

    it('user sudah tidak ada → 401 tokenInvalid, tanpa verifikasi maupun DELETE', async () => {
      repository.findOneBy.mockResolvedValue(null);

      const error: unknown = await service
        .deleteAccount(USER_ID, 'apa-saja')
        .catch((e: unknown) => e);
      expect(errorBody(error)).toMatchObject({
        status: 401,
        body: { code: 'tokenInvalid' },
      });
      expect(passwords.verify).not.toHaveBeenCalled();
      expect(repository.delete).not.toHaveBeenCalled();
    });

    it('terhapus serentak (0 baris) → tetap selesai tanpa error', async () => {
      repository.findOneBy.mockResolvedValue(makeUser());
      passwords.verify.mockResolvedValue(true);
      repository.delete.mockResolvedValue({ affected: 0 });

      await expect(
        service.deleteAccount(USER_ID, 'rahasia-sekali'),
      ).resolves.toBeUndefined();
    });
  });

  describe('updateProfile', () => {
    it('hanya menulis field yang berubah, plus updatedBy, lalu membaca ulang', async () => {
      const before = makeUser();
      const after = makeUser({ name: 'Budi S', periodStartDay: 25 });
      repository.findOneBy
        .mockResolvedValueOnce(before)
        .mockResolvedValueOnce(after);

      await expect(
        service.updateProfile(USER_ID, {
          name: 'Budi S',
          username: 'budi',
          timezone: 'Asia/Jakarta',
          periodStartDay: 25,
        }),
      ).resolves.toBe(after);
      expect(repository.update).toHaveBeenCalledWith(
        { id: USER_ID },
        { name: 'Budi S', periodStartDay: 25, updatedBy: USER_ID },
      );
    });

    it.each<[string, Record<string, unknown>]>([
      ['username sendiri', { username: 'budi' }],
      ['body kosong', {}],
      [
        'semua nilai sama',
        { name: 'Budi', timezone: 'Asia/Jakarta', periodStartDay: 1 },
      ],
    ])('%s → profil dikembalikan tanpa UPDATE', async (_label, dto) => {
      const user = makeUser();
      repository.findOneBy.mockResolvedValue(user);
      await expect(service.updateProfile(USER_ID, dto)).resolves.toBe(user);
      expect(repository.update).not.toHaveBeenCalled();
      expect(repository.findOneBy).toHaveBeenCalledTimes(1);
    });

    it('bentrok UQ_users_username → 409 usernameTaken', async () => {
      repository.findOneBy.mockResolvedValue(makeUser());
      repository.update.mockRejectedValue(
        uniqueViolation(USERS_USERNAME_UNIQUE),
      );
      const error: unknown = await service
        .updateProfile(USER_ID, { username: 'siti' })
        .catch((e: unknown) => e);
      expect(errorBody(error)).toMatchObject({
        status: 409,
        body: { code: 'usernameTaken', attr: 'username' },
      });
    });

    it('error DB lain diteruskan apa adanya', async () => {
      const failure = uniqueViolation(USERS_EMAIL_UNIQUE);
      repository.findOneBy.mockResolvedValue(makeUser());
      repository.update.mockRejectedValue(failure);
      await expect(
        service.updateProfile(USER_ID, { username: 'siti' }),
      ).rejects.toBe(failure);
    });

    describe('timezone tertunda (D-06)', () => {
      it.each([
        // Jakarta sudah 2027-01-01 01:00 sementara New York masih 2026-12-31: zona efektif yang dipakai.
        [
          'Asia/Jakarta',
          'America/New_York',
          '2026-12-31T18:00:00Z',
          '2027-01-02',
        ],
        // Arah sebaliknya, sekaligus pergantian tahun.
        [
          'America/New_York',
          'Asia/Jakarta',
          '2026-12-31T18:00:00Z',
          '2027-01-01',
        ],
        ['Asia/Jakarta', 'Asia/Tokyo', '2028-02-28T10:00:00Z', '2028-02-29'],
        ['Asia/Jakarta', 'Asia/Tokyo', '2027-02-28T10:00:00Z', '2027-03-01'],
      ])(
        '%s → %s pada %s: pending effectiveOn %s, timezone tidak ditulis',
        async (current, requested, now, effectiveOn) => {
          repository.findOneBy.mockResolvedValue(
            makeUser({ timezone: current }),
          );
          await service.updateProfile(
            USER_ID,
            { timezone: requested },
            new Date(now),
          );
          expect(repository.update).toHaveBeenCalledWith(
            { id: USER_ID },
            {
              pendingTimezone: requested,
              pendingTimezoneEffectiveOn: effectiveOn,
              updatedBy: USER_ID,
            },
          );
        },
      );

      it('pending lain ditimpa (effectiveOn dihitung ulang); field lain tetap langsung ditulis', async () => {
        repository.findOneBy.mockResolvedValue(
          makeUser({
            pendingTimezone: 'Europe/London',
            pendingTimezoneEffectiveOn: '2026-01-01',
          }),
        );
        await service.updateProfile(
          USER_ID,
          { timezone: 'Asia/Tokyo', periodStartDay: 25 },
          new Date('2026-12-22T03:00:00Z'),
        );
        expect(repository.update).toHaveBeenCalledWith(
          { id: USER_ID },
          {
            periodStartDay: 25,
            pendingTimezone: 'Asia/Tokyo',
            pendingTimezoneEffectiveOn: '2026-12-23',
            updatedBy: USER_ID,
          },
        );
      });

      it('zona efektif saat ada pending → pending dihapus', async () => {
        repository.findOneBy.mockResolvedValue(
          makeUser({
            pendingTimezone: 'Asia/Tokyo',
            pendingTimezoneEffectiveOn: '2026-12-23',
          }),
        );
        await service.updateProfile(USER_ID, { timezone: 'Asia/Jakarta' });
        expect(repository.update).toHaveBeenCalledWith(
          { id: USER_ID },
          {
            pendingTimezone: null,
            pendingTimezoneEffectiveOn: null,
            updatedBy: USER_ID,
          },
        );
      });

      it('zona yang sudah tertunda dikirim ulang → tanpa UPDATE (effectiveOn awal tetap)', async () => {
        const user = makeUser({
          pendingTimezone: 'Asia/Tokyo',
          pendingTimezoneEffectiveOn: '2026-12-23',
        });
        repository.findOneBy.mockResolvedValue(user);
        await expect(
          service.updateProfile(
            USER_ID,
            { timezone: 'Asia/Tokyo' },
            new Date('2027-05-01T00:00:00Z'),
          ),
        ).resolves.toBe(user);
        expect(repository.update).not.toHaveBeenCalled();
      });
    });

    it('user terhapus sebelum UPDATE → 401 tokenInvalid', async () => {
      repository.findOneBy.mockResolvedValue(null);
      await expect(
        service.updateProfile(USER_ID, { name: 'Baru' }),
      ).rejects.toMatchObject({ status: 401 });
      expect(repository.update).not.toHaveBeenCalled();
    });
  });
});
