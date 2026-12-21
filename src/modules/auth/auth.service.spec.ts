import { HttpException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { AuthService } from './auth.service';
import { PasswordService } from './password/password.service';
import { UserProvisioningService } from './provisioning/user-provisioning.service';

const DTO = {
  email: 'budi@example.com',
  username: 'budi',
  password: 'rahasia-sekali',
  name: 'Budi',
};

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
    findOneBy: jest.Mock;
  };
  let passwords: { hash: jest.Mock; verify: jest.Mock };
  let provisioning: { provision: jest.Mock };
  let service: AuthService;

  beforeEach(() => {
    users = {
      find: jest.fn().mockResolvedValue([]),
      findOneBy: jest.fn(),
    };
    passwords = {
      hash: jest.fn().mockResolvedValue('$argon2id$hash'),
      verify: jest.fn(),
    };
    provisioning = { provision: jest.fn() };
    service = new AuthService(
      users as unknown as Repository<User>,
      passwords as unknown as PasswordService,
      provisioning as unknown as UserProvisioningService,
    );
  });

  describe('register', () => {
    it('menyerahkan hash (bukan sandi mentah) ke provisioning dan mengembalikan penggunanya', async () => {
      const created = { id: 'user-1' };
      provisioning.provision.mockResolvedValue(created);

      await expect(service.register(DTO)).resolves.toBe(created);

      expect(passwords.hash).toHaveBeenCalledWith(DTO.password);
      expect(provisioning.provision).toHaveBeenCalledWith({
        email: DTO.email,
        username: DTO.username,
        name: DTO.name,
        passwordHash: '$argon2id$hash',
      });
    });

    it.each([
      ['email', [{ email: DTO.email, username: 'lain' }], ['emailTaken']],
      [
        'username',
        [{ email: 'lain@example.com', username: DTO.username }],
        ['usernameTaken'],
      ],
      [
        'keduanya',
        [
          { email: DTO.email, username: 'lain' },
          { email: 'lain@example.com', username: DTO.username },
        ],
        ['emailTaken', 'usernameTaken'],
      ],
    ])(
      'bentrok %s → 409 tanpa hash dan tanpa provisioning',
      async (_label, rows, codes) => {
        users.find.mockResolvedValue(rows);

        const error = await catchError(service.register(DTO));

        expect((error as HttpException).getStatus()).toBe(409);
        expect(
          ((error as HttpException).getResponse() as { code: string }[]).map(
            ({ code }) => code,
          ),
        ).toEqual(codes);
        expect(passwords.hash).not.toHaveBeenCalled();
        expect(provisioning.provision).not.toHaveBeenCalled();
      },
    );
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
