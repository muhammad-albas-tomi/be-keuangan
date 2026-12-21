import { HttpException } from '@nestjs/common';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import { CategoriesService } from '../../categories/categories.service';
import {
  User,
  USERS_EMAIL_UNIQUE,
  USERS_USERNAME_UNIQUE,
} from '../../users/entities/user.entity';
import { UserProvisioningService } from './user-provisioning.service';

const INPUT = {
  email: 'budi@example.com',
  username: 'budi',
  name: 'Budi',
  passwordHash: '$argon2id$hash',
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

describe('UserProvisioningService', () => {
  let manager: { create: jest.Mock; save: jest.Mock };
  let transaction: jest.Mock;
  let categories: { seedDefaults: jest.Mock };
  let service: UserProvisioningService;

  beforeEach(() => {
    manager = {
      create: jest.fn((_entity: unknown, data: Partial<User>) => ({ ...data })),
      save: jest.fn((user: Partial<User>) =>
        Promise.resolve({ ...user, id: 'user-1' }),
      ),
    };
    transaction = jest.fn((work: (m: EntityManager) => Promise<unknown>) =>
      work(manager as unknown as EntityManager),
    );
    categories = { seedDefaults: jest.fn().mockResolvedValue(undefined) };
    service = new UserProvisioningService(
      { transaction } as unknown as DataSource,
      categories as unknown as CategoriesService,
    );
  });

  it('insert user lalu seed kategori bawaan dengan manager transaksi yang sama', async () => {
    const user = await service.provision(INPUT);

    expect(user).toMatchObject({ ...INPUT, id: 'user-1' });
    expect(manager.create).toHaveBeenCalledWith(User, INPUT);
    expect(categories.seedDefaults).toHaveBeenCalledWith('user-1', manager);
    expect(manager.save.mock.invocationCallOrder[0]).toBeLessThan(
      categories.seedDefaults.mock.invocationCallOrder[0],
    );
  });

  it.each([
    [USERS_EMAIL_UNIQUE, 'emailTaken', 'email'],
    [USERS_USERNAME_UNIQUE, 'usernameTaken', 'username'],
  ])('23505 %s → 409 %s', async (constraint, code, attr) => {
    manager.save.mockRejectedValue(uniqueViolation(constraint));

    const error = await catchError(service.provision(INPUT));

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(409);
    expect((error as HttpException).getResponse()).toEqual([
      { code, detail: expect.any(String) as unknown, attr },
    ]);
    expect(categories.seedDefaults).not.toHaveBeenCalled();
  });

  it('kegagalan seed membatalkan transaksi dan diteruskan apa adanya (bukan disamarkan sebagai bentrok)', async () => {
    const original = uniqueViolation('UQ_categories_user_name');
    categories.seedDefaults.mockRejectedValue(original);

    await expect(service.provision(INPUT)).rejects.toBe(original);
  });
});
