import { BadRequestException } from '@nestjs/common';
import { BaseValidationPipe } from 'src/common/bases/base.validation';
import { UpdateUserDto } from './update-user.dto';

const pipe = new BaseValidationPipe();

function transform(body: Record<string, unknown>): Promise<unknown> {
  return pipe.transform(body, { type: 'body', metatype: UpdateUserDto });
}

/** Body 400 `BaseValidationPipe`: `{ message: [{ code, detail, attr }] }` (kode = constraint pertama per field). */
async function errorsFor(body: Record<string, unknown>): Promise<unknown> {
  const error: unknown = await transform(body).catch((e: unknown) => e);
  if (!(error instanceof BadRequestException)) throw error;
  return error.getResponse();
}

const rejected = (...errors: [attr: string, code: string][]) => ({
  statusCode: 400,
  message: errors.map(([attr, code]) => ({
    code,
    attr,
    detail: expect.any(String) as unknown,
  })),
});

describe('UpdateUserDto (lewat BaseValidationPipe)', () => {
  it('body kosong valid (semua field opsional)', async () => {
    await expect(transform({})).resolves.toEqual({});
  });

  it('menormalkan name (trim) dan username (trim + lowercase)', async () => {
    await expect(
      transform({
        name: '  Budi  ',
        username: '  Budi.Santoso ',
        timezone: 'Asia/Makassar',
        periodStartDay: 25,
      }),
    ).resolves.toEqual({
      name: 'Budi',
      username: 'budi.santoso',
      timezone: 'Asia/Makassar',
      periodStartDay: 25,
    });
  });

  it.each<[string, Record<string, unknown>, [string, string]]>([
    ['periodStartDay 0', { periodStartDay: 0 }, ['periodStartDay', 'min']],
    ['periodStartDay 32', { periodStartDay: 32 }, ['periodStartDay', 'max']],
    [
      'periodStartDay pecahan',
      { periodStartDay: 1.5 },
      ['periodStartDay', 'isInt'],
    ],
    [
      'periodStartDay string',
      { periodStartDay: '5' },
      ['periodStartDay', 'isInt'],
    ],
    [
      'periodStartDay null',
      { periodStartDay: null },
      ['periodStartDay', 'isInt'],
    ],
    [
      'timezone tidak dikenal',
      { timezone: 'Asia/Atlantis' },
      ['timezone', 'isTimeZone'],
    ],
    ['timezone null', { timezone: null }, ['timezone', 'isTimeZone']],
    [
      'username pola salah',
      { username: 'budi-santoso' },
      ['username', 'matches'],
    ],
    ['username terlalu pendek', { username: 'ab' }, ['username', 'matches']],
    ['username null', { username: null }, ['username', 'isString']],
    ['name kosong setelah trim', { name: '   ' }, ['name', 'minLength']],
    ['name > 100', { name: 'a'.repeat(101) }, ['name', 'maxLength']],
    ['name null', { name: null }, ['name', 'isString']],
    ['name bukan string', { name: 42 }, ['name', 'isString']],
  ])('%s → 400', async (_label, body, expected) => {
    await expect(errorsFor(body)).resolves.toMatchObject(rejected(expected));
  });

  it.each(['email', 'id', 'passwordHash', 'createdAt', 'deletedAt'])(
    'properti %s ditolak whitelistValidation (tidak bisa diubah lewat PATCH /me)',
    async (field) => {
      await expect(
        errorsFor({ name: 'Budi', [field]: 'x' }),
      ).resolves.toMatchObject(rejected([field, 'whitelistValidation']));
    },
  );
});
