import { HttpStatus } from '@nestjs/common';
import { ConflictException } from 'src/common/bases/exceptions/templates/conflict.exception';
import { NotFoundException } from 'src/common/bases/exceptions/templates/not-found.exception';
import {
  TRANSACTIONS_ACCOUNT_FK,
  TRANSACTIONS_CATEGORY_FK,
  TRANSACTIONS_TO_ACCOUNT_FK,
} from '../transactions/entities/transaction.entity';
import {
  RECURRING_RULES_ACCOUNT_FK,
  RecurringRule,
} from '../recurring/entities/recurring-rule.entity';
import { IsNull, Not, QueryFailedError } from 'typeorm';
import { AccountsRepository } from './accounts.repository';
import { AccountsService } from './accounts.service';
import { FilteringAccountDto } from './dto/filtering-account.dto';
import { ACCOUNTS_USER_NAME_UNIQUE } from './entities/account.entity';
import { AccountStatus } from './enums/account-status.enum';
import { AccountType } from './enums/account-type.enum';

const USER_ID = '3f0c2a1e-8b7d-4c5e-9f6a-1b2c3d4e5f60';
const ACCOUNT_ID = 'b9a3c0de-1111-4222-8333-444455556666';

function pgViolation(code: string, constraint: string): QueryFailedError {
  return new QueryFailedError(
    'INSERT',
    [],
    Object.assign(new Error('violation'), { code, constraint }),
  );
}

const uniqueViolation = (constraint: string) =>
  pgViolation('23505', constraint);

const OPENING = 1_000;

describe('AccountsService', () => {
  const entityManager = {
    query: jest.fn(),
    existsBy: jest.fn(),
    exists: jest.fn(),
    delete: jest.fn(),
  };
  const repository = {
    metadata: { name: 'Account' },
    findAndCount: jest.fn(),
    findOneBy: jest.fn(),
    update: jest.fn(),
    create: jest.fn((data: object) => ({ id: ACCOUNT_ID, ...data })),
    insert: jest.fn(),
    findOneByOrFail: jest.fn(),
    sumMovements: jest.fn(),
    manager: {
      transaction: jest.fn((work: (m: typeof entityManager) => unknown) =>
        work(entityManager),
      ),
    },
  };
  const service = new AccountsService(
    repository as unknown as AccountsRepository,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    repository.findAndCount.mockResolvedValue([[], 0]);
    repository.findOneBy.mockResolvedValue({
      id: ACCOUNT_ID,
      openingBalance: OPENING,
    });
    repository.findOneByOrFail.mockResolvedValue({
      id: ACCOUNT_ID,
      openingBalance: OPENING,
    });
    repository.update.mockResolvedValue({ affected: 1 });
    repository.sumMovements.mockResolvedValue(new Map());
    entityManager.existsBy.mockResolvedValue(true);
    entityManager.exists.mockResolvedValue(false);
  });

  describe('balance (F04-4)', () => {
    it('findAll: satu agregat untuk seluruh halaman; saldo = awal + pergerakan', async () => {
      const other = 'c1111111-1111-4222-8333-444455556666';
      repository.findAndCount.mockResolvedValue([
        [
          { id: ACCOUNT_ID, openingBalance: OPENING },
          { id: other, openingBalance: 50 },
        ],
        2,
      ]);
      repository.sumMovements.mockResolvedValue(
        new Map([
          [ACCOUNT_ID, -250n],
          [other, 700n],
        ]),
      );

      const [accounts, total] = await service.findAll(
        USER_ID,
        Object.assign(new FilteringAccountDto(), {
          status: AccountStatus.ALL,
        }),
      );

      expect(repository.sumMovements).toHaveBeenCalledTimes(1);
      expect(repository.sumMovements).toHaveBeenCalledWith(USER_ID, [
        ACCOUNT_ID,
        other,
      ]);
      expect(total).toBe(2);
      expect(accounts.map((a) => a.balance)).toEqual([750, 750]);
    });

    it('akun tanpa transaksi: saldo = saldo awal; boleh negatif bila keluar > awal', async () => {
      expect((await service.findOne(USER_ID, ACCOUNT_ID)).balance).toBe(
        OPENING,
      );

      repository.sumMovements.mockResolvedValue(
        new Map([[ACCOUNT_ID, -1_500n]]),
      );
      expect((await service.findOne(USER_ID, ACCOUNT_ID)).balance).toBe(-500);
    });

    it('saldo di luar safe integer → RangeError (tidak membulatkan diam-diam)', async () => {
      repository.findOneBy.mockResolvedValue({
        id: ACCOUNT_ID,
        openingBalance: Number.MAX_SAFE_INTEGER,
      });
      repository.sumMovements.mockResolvedValue(new Map([[ACCOUNT_ID, 1n]]));
      await expect(service.findOne(USER_ID, ACCOUNT_ID)).rejects.toThrow(
        RangeError,
      );
    });
  });

  describe('remove', () => {
    const run = () => service.remove(USER_ID, ACCOUNT_ID);

    it('kunci tulis pengguna diambil lebih dulu, lalu hapus bila tidak dirujuk', async () => {
      await run();

      expect(entityManager.query).toHaveBeenCalledWith(
        expect.stringContaining('pg_advisory_xact_lock'),
        [USER_ID],
      );
      expect(entityManager.query.mock.invocationCallOrder[0]).toBeLessThan(
        entityManager.exists.mock.invocationCallOrder[0],
      );
      expect(entityManager.delete).toHaveBeenCalledWith(expect.anything(), {
        id: ACCOUNT_ID,
        userId: USER_ID,
      });
    });

    it('cek rujukan menyertakan tombstone (withDeleted) dan memakai accountId ATAU toAccountId milik pengguna', async () => {
      await run();
      expect(entityManager.exists).toHaveBeenCalledWith(expect.anything(), {
        withDeleted: true,
        where: [
          { userId: USER_ID, accountId: ACCOUNT_ID },
          { userId: USER_ID, toAccountId: ACCOUNT_ID },
        ],
      });
    });

    it('akun tidak ada / milik pengguna lain → 404 dan tidak menghapus', async () => {
      entityManager.existsBy.mockResolvedValue(false);
      await expect(run()).rejects.toBeInstanceOf(NotFoundException);
      expect(entityManager.delete).not.toHaveBeenCalled();
    });

    it('dirujuk transaksi → 409 accountHasTransactions dan tidak menghapus', async () => {
      entityManager.exists.mockResolvedValue(true);
      const error: unknown = await run().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'accountHasTransactions',
        attr: 'id',
      });
      expect(entityManager.delete).not.toHaveBeenCalled();
    });

    it.each([TRANSACTIONS_ACCOUNT_FK, TRANSACTIONS_TO_ACCOUNT_FK])(
      'balapan: 23503 %s saat DELETE → 409 accountHasTransactions',
      async (constraint) => {
        entityManager.delete.mockRejectedValueOnce(
          pgViolation('23503', constraint),
        );
        const error: unknown = await run().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({
          code: 'accountHasTransactions',
        });
      },
    );

    it('dirujuk aturan berulang (cek setelah transaksi, termasuk soft-deleted) → 409 accountHasRecurringRules', async () => {
      entityManager.exists
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);
      const error: unknown = await run().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'accountHasRecurringRules',
        attr: 'id',
      });
      expect(entityManager.exists).toHaveBeenLastCalledWith(RecurringRule, {
        withDeleted: true,
        where: { userId: USER_ID, accountId: ACCOUNT_ID },
      });
      expect(entityManager.delete).not.toHaveBeenCalled();
    });

    it('balapan: 23503 FK aturan berulang saat DELETE → 409 accountHasRecurringRules', async () => {
      entityManager.delete.mockRejectedValueOnce(
        pgViolation('23503', RECURRING_RULES_ACCOUNT_FK),
      );
      const error: unknown = await run().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'accountHasRecurringRules',
      });
    });

    it('23503 constraint lain (mis. kategori) diteruskan apa adanya', async () => {
      const other = pgViolation('23503', TRANSACTIONS_CATEGORY_FK);
      entityManager.delete.mockRejectedValueOnce(other);
      await expect(run()).rejects.toBe(other);
    });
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
