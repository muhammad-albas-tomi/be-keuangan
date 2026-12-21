import { HttpException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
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
  let repository: { findOneBy: jest.Mock; update: jest.Mock };
  let service: UsersService;

  beforeEach(() => {
    repository = {
      findOneBy: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    service = new UsersService(repository as unknown as UsersRepository);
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

    it('user terhapus sebelum UPDATE → 401 tokenInvalid', async () => {
      repository.findOneBy.mockResolvedValue(null);
      await expect(
        service.updateProfile(USER_ID, { name: 'Baru' }),
      ).rejects.toMatchObject({ status: 401 });
      expect(repository.update).not.toHaveBeenCalled();
    });
  });
});
