import { ArgumentMetadata, BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { BaseValidationPipe } from 'src/common/bases/base.validation';
import { Account } from '../entities/account.entity';
import { AccountStatus } from '../enums/account-status.enum';
import { AccountType } from '../enums/account-type.enum';
import { CreateAccountDto } from './create-account.dto';
import { FilteringAccountDto } from './filtering-account.dto';
import { ResponseAccountDto } from './response-account.dto';
import { UpdateAccountDto } from './update-account.dto';

const pipe = new BaseValidationPipe();
const VALID = {
  name: 'Dompet',
  type: 'cash',
  icon: 'wallet',
  openingBalance: 150000,
};

async function firstError(
  metatype: ArgumentMetadata['metatype'],
  value: unknown,
  type: ArgumentMetadata['type'] = 'body',
) {
  try {
    await pipe.transform(value, { type, metatype });
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    const { message } = (error as BadRequestException).getResponse() as {
      message: { code: string; attr: string }[];
    };
    return message[0];
  }
  throw new Error('validasi seharusnya gagal');
}

describe('CreateAccountDto', () => {
  it('body valid diteruskan; name di-trim', async () => {
    await expect(
      pipe.transform(
        { ...VALID, name: '  Dompet  ' },
        { type: 'body', metatype: CreateAccountDto },
      ),
    ).resolves.toEqual({ ...VALID, name: 'Dompet' });
  });

  it('openingBalance 0 dan MAX_SAFE_INTEGER diterima', async () => {
    for (const openingBalance of [0, Number.MAX_SAFE_INTEGER]) {
      await expect(
        pipe.transform(
          { ...VALID, openingBalance },
          { type: 'body', metatype: CreateAccountDto },
        ),
      ).resolves.toMatchObject({ openingBalance });
    }
  });

  it.each<[string, Record<string, unknown>, string, string]>([
    ['name kosong setelah trim', { name: '   ' }, 'isNotEmpty', 'name'],
    ['name 51 karakter', { name: 'x'.repeat(51) }, 'maxLength', 'name'],
    ['name bukan string', { name: 5 }, 'isString', 'name'],
    ['type di luar enum', { type: 'credit' }, 'isIn', 'type'],
    ['icon huruf besar', { icon: 'Wallet' }, 'matches', 'icon'],
    ['icon 33 karakter', { icon: 'a'.repeat(33) }, 'matches', 'icon'],
    ['openingBalance negatif', { openingBalance: -1 }, 'min', 'openingBalance'],
    [
      'openingBalance > MAX_SAFE_INTEGER',
      { openingBalance: Number.MAX_SAFE_INTEGER + 1 },
      'max',
      'openingBalance',
    ],
    [
      'openingBalance pecahan',
      { openingBalance: 1.5 },
      'isInt',
      'openingBalance',
    ],
    [
      'openingBalance string',
      { openingBalance: '100' },
      'isInt',
      'openingBalance',
    ],
    ['properti asing', { userId: 'x' }, 'whitelistValidation', 'userId'],
    ['archived di POST', { archived: true }, 'whitelistValidation', 'archived'],
  ])('%s → %s', async (_label, patch, code, attr) => {
    await expect(
      firstError(CreateAccountDto, { ...VALID, ...patch }),
    ).resolves.toEqual(expect.objectContaining({ code, attr }));
  });

  it.each(['name', 'type', 'icon', 'openingBalance'])(
    '%s wajib → isNotEmpty',
    async (field) => {
      const body: Record<string, unknown> = { ...VALID };
      delete body[field];
      await expect(firstError(CreateAccountDto, body)).resolves.toEqual(
        expect.objectContaining({ code: 'isNotEmpty', attr: field }),
      );
    },
  );
});

describe('UpdateAccountDto', () => {
  it('body kosong dan sebagian valid', async () => {
    await expect(
      pipe.transform({}, { type: 'body', metatype: UpdateAccountDto }),
    ).resolves.toEqual({});
    await expect(
      pipe.transform(
        { archived: false, icon: 'bank-bca' },
        { type: 'body', metatype: UpdateAccountDto },
      ),
    ).resolves.toEqual({ archived: false, icon: 'bank-bca' });
  });

  it.each<[Record<string, unknown>, string, string]>([
    [{ name: null }, 'isNotEmpty', 'name'],
    [{ openingBalance: null }, 'isNotEmpty', 'openingBalance'],
    [{ type: 'credit' }, 'isIn', 'type'],
    [{ archived: 'true' }, 'isBoolean', 'archived'],
    [{ archived: null }, 'isBoolean', 'archived'],
    [{ archivedAt: null }, 'whitelistValidation', 'archivedAt'],
  ])('%p → %s', async (body, code, attr) => {
    await expect(firstError(UpdateAccountDto, body)).resolves.toEqual(
      expect.objectContaining({ code, attr }),
    );
  });
});

describe('FilteringAccountDto', () => {
  it('default status=active, page=1, limit=10', async () => {
    await expect(
      pipe.transform({}, { type: 'query', metatype: FilteringAccountDto }),
    ).resolves.toMatchObject({
      status: AccountStatus.ACTIVE,
      page: 1,
      limit: 10,
    });
  });

  it.each<[Record<string, string>, string, string]>([
    [{ status: 'deleted' }, 'isIn', 'status'],
    [{ search: 'x' }, 'whitelistValidation', 'search'],
    [{ withDeleted: 'true' }, 'whitelistValidation', 'withDeleted'],
  ])('%p → %s', async (query, code, attr) => {
    await expect(
      firstError(FilteringAccountDto, query, 'query'),
    ).resolves.toEqual(expect.objectContaining({ code, attr }));
  });
});

describe('ResponseAccountDto', () => {
  it('balance dibawa apa adanya dari service dan kolom internal tidak bocor', () => {
    const now = new Date('2026-12-21T03:00:00.000Z');
    const account = Object.assign(new Account(), {
      id: 'b9a3c0de-1111-4222-8333-444455556666',
      userId: 'u-1',
      name: 'BCA',
      type: AccountType.BANK,
      icon: 'bank',
      openingBalance: 2500000,
      balance: 1750000,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      createdBy: 'u-1',
    });

    expect(
      plainToInstance(ResponseAccountDto, account, {
        excludeExtraneousValues: true,
      }),
    ).toEqual({
      id: account.id,
      name: 'BCA',
      type: 'bank',
      icon: 'bank',
      openingBalance: 2500000,
      balance: 1750000,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    });
  });
});
