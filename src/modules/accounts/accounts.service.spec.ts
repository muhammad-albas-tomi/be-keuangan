import { HttpStatus } from '@nestjs/common';
import { ConflictException } from 'src/common/bases/exceptions/templates/conflict.exception';
import { IsNull, Not, QueryFailedError } from 'typeorm';
import { AccountsRepository } from './accounts.repository';
import { AccountsService } from './accounts.service';
import { FilteringAccountDto } from './dto/filtering-account.dto';
import { ACCOUNTS_USER_NAME_UNIQUE } from './entities/account.entity';
import { AccountStatus } from './enums/account-status.enum';
import { AccountType } from './enums/account-type.enum';

const USER_ID = '3f0c2a1e-8b7d-4c5e-9f6a-1b2c3d4e5f60';
const ACCOUNT_ID = 'b9a3c0de-1111-4222-8333-444455556666';

function uniqueViolation(constraint: string): QueryFailedError {
  return new QueryFailedError(
    'INSERT',
    [],
    Object.assign(new Error('duplicate key'), { code: '23505', constraint }),
  );
}

describe('AccountsService', () => {
  const repository = {
    metadata: { name: 'Account' },
    findAndCount: jest.fn(),
    findOneBy: jest.fn(),
    update: jest.fn(),
    create: jest.fn((data: object) => ({ id: ACCOUNT_ID, ...data })),
    insert: jest.fn(),
    findOneByOrFail: jest.fn(),
  };
  const service = new AccountsService(
    repository as unknown as AccountsRepository,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    repository.findAndCount.mockResolvedValue([[], 0]);
    repository.findOneBy.mockResolvedValue({ id: ACCOUNT_ID });
    repository.update.mockResolvedValue({ affected: 1 });
  });

  describe('findAll: filter status', () => {
    it.each([
      [AccountStatus.ACTIVE, { archivedAt: IsNull() }],
      [AccountStatus.ARCHIVED, { archivedAt: Not(IsNull()) }],
      [AccountStatus.ALL, {}],
    ])('status=%s', async (status, where) => {
      const query = Object.assign(new FilteringAccountDto(), { status });
      await service.findAll(USER_ID, query);

      expect(repository.findAndCount).toHaveBeenCalledWith(
        expect.objectContaining({ where: { ...where, userId: USER_ID } }),
      );
    });
  });

  describe('update: archived', () => {
    it('archived=true → COALESCE (waktu arsip pertama dipertahankan)', async () => {
      await service.update(USER_ID, ACCOUNT_ID, { archived: true });

      const [criteria, values] = repository.update.mock.calls[0] as [
        object,
        { archivedAt: () => string },
      ];
      expect(criteria).toMatchObject({ id: ACCOUNT_ID, userId: USER_ID });
      expect(Object.keys(values)).toEqual(['archivedAt']);
      expect(values.archivedAt()).toBe('COALESCE("archivedAt", now())');
    });

    it('archived=false → archivedAt null; field lain ikut', async () => {
      await service.update(USER_ID, ACCOUNT_ID, {
        archived: false,
        name: 'BCA',
      });
      expect(repository.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: ACCOUNT_ID, userId: USER_ID }),
        { name: 'BCA', archivedAt: null },
      );
    });

    it('tanpa archived → archivedAt tidak disentuh', async () => {
      await service.update(USER_ID, ACCOUNT_ID, { openingBalance: 0 });
      expect(repository.update).toHaveBeenCalledWith(expect.anything(), {
        openingBalance: 0,
      });
    });
  });

  describe('bentrok nama', () => {
    const dto = {
      name: 'Dompet',
      type: AccountType.CASH,
      icon: 'wallet',
      openingBalance: 0,
    };

    it('create: 23505 indeks nama → 409 accountNameTaken', async () => {
      repository.insert.mockRejectedValueOnce(
        uniqueViolation(ACCOUNTS_USER_NAME_UNIQUE),
      );

      const error: unknown = await service
        .create(USER_ID, dto)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getStatus()).toBe(
        HttpStatus.CONFLICT,
      );
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'accountNameTaken',
        attr: 'name',
      });
    });

    it('update: 23505 indeks nama → 409 accountNameTaken', async () => {
      repository.update.mockRejectedValueOnce(
        uniqueViolation(ACCOUNTS_USER_NAME_UNIQUE),
      );
      await expect(
        service.update(USER_ID, ACCOUNT_ID, { name: 'dompet' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('23505 constraint lain diteruskan apa adanya', async () => {
      const other = uniqueViolation('PK_accounts');
      repository.insert.mockRejectedValueOnce(other);
      await expect(service.create(USER_ID, dto)).rejects.toBe(other);
    });
  });
});
