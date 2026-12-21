import { HttpException } from '@nestjs/common';
import { QueryFailedError, Repository } from 'typeorm';
import {
  User,
  USERS_EMAIL_UNIQUE,
  USERS_USERNAME_UNIQUE,
} from '../users/entities/user.entity';
import { AuthService } from './auth.service';
import { PasswordService } from './password/password.service';

const DTO = {
  email: 'budi@example.com',
  username: 'budi',
  password: 'rahasia-sekali',
  name: 'Budi',
};

function uniqueViolation(constraint: string): QueryFailedError {
  return new QueryFailedError(
    'INSERT INTO "users" ...',
    [],
    Object.assign(new Error('duplicate key'), { code: '23505', constraint }),
  );
}

async function catchError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('promise tidak gagal');
}

describe('AuthService', () => {
  let users: {
    find: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    findOneBy: jest.Mock;
  };
  let passwords: { hash: jest.Mock; verify: jest.Mock };
  let service: AuthService;

  beforeEach(() => {
    users = {
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((data: Partial<User>) => data),
      save: jest.fn(),
      findOneBy: jest.fn(),
    };
    passwords = {
      hash: jest.fn().mockResolvedValue('$argon2id$hash'),
      verify: jest.fn(),
    };
    service = new AuthService(
      users as unknown as Repository<User>,
      passwords as unknown as PasswordService,
    );
  });

  describe('register: pelanggaran unik dari race (23505) dipetakan lewat nama constraint', () => {
    it.each([
      [USERS_EMAIL_UNIQUE, 'emailTaken', 'email'],
      [USERS_USERNAME_UNIQUE, 'usernameTaken', 'username'],
    ])('%s → 409 %s', async (constraint, code, attr) => {
      users.save.mockRejectedValue(uniqueViolation(constraint));

      const error = await catchError(service.register(DTO));

      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(409);
      expect((error as HttpException).getResponse()).toEqual([
        { code, detail: expect.any(String) as unknown, attr },
      ]);
    });

    it('constraint lain tidak disamarkan sebagai bentrok email/username', async () => {
      const original = uniqueViolation('PK_users');
      users.save.mockRejectedValue(original);

      await expect(service.register(DTO)).rejects.toBe(original);
    });
  });

  it('register menyimpan hash, bukan sandi mentah', async () => {
    users.save.mockImplementation((user: Partial<User>) =>
      Promise.resolve(user),
    );

    await service.register(DTO);

    expect(passwords.hash).toHaveBeenCalledWith(DTO.password);
    expect(users.save).toHaveBeenCalledWith({
      email: DTO.email,
      username: DTO.username,
      name: DTO.name,
      passwordHash: '$argon2id$hash',
    });
  });

  it('login: identifier tak dikenal tetap menjalankan verifikasi argon2 (waktu respons setara)', async () => {
    users.findOneBy.mockResolvedValue(null);
    passwords.verify.mockResolvedValue(false);

    const error = await catchError(
      service.login({ identifier: 'Tidak_Ada', password: 'x' }),
    );

    expect(users.findOneBy).toHaveBeenCalledWith({ username: 'tidak_ada' });
    expect(passwords.verify).toHaveBeenCalledWith(undefined, 'x');
    expect((error as HttpException).getResponse()).toMatchObject({
      code: 'invalidCredentials',
    });
  });
});
