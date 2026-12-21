import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  IsUsername,
  normalizeUsername,
  USERNAME_PATTERN,
} from './username.validator';

class UsernameDto {
  @IsUsername()
  username: unknown;
}

async function check(username: unknown) {
  const dto = plainToInstance(UsernameDto, { username });
  const errors = await validate(dto);
  return {
    value: dto.username,
    codes: errors.flatMap((error) => Object.keys(error.constraints ?? {})),
  };
}

describe('username validator', () => {
  it('normalizeUsername melakukan trim dan lowercase', () => {
    expect(normalizeUsername('  Budi.Santoso_01 ')).toBe('budi.santoso_01');
  });

  it.each(['abc', 'budi_santoso', 'b.s', '0123456789', 'a'.repeat(30)])(
    'USERNAME_PATTERN menerima %s',
    (value) => {
      expect(USERNAME_PATTERN.test(value)).toBe(true);
    },
  );

  it('menormalkan input sebelum validasi', async () => {
    await expect(check('  BudiSantoso ')).resolves.toEqual({
      value: 'budisantoso',
      codes: [],
    });
  });

  it.each([
    ['terlalu pendek', 'ab'],
    ['terlalu panjang', 'a'.repeat(31)],
    ['tanda hubung', 'budi-santoso'],
    ['spasi di tengah', 'budi santoso'],
    ['karakter @', 'budi@mail'],
    ['huruf non-ASCII', 'búdi'],
    ['kosong setelah trim', '   '],
  ])('menolak %s dengan kode matches', async (_label, value) => {
    const result = await check(value);
    expect(result.codes).toEqual(['matches']);
  });

  it.each([[123], [null], [undefined]])(
    'menolak non-string %p dengan kode isString',
    async (value) => {
      const result = await check(value);
      expect(result.codes).toContain('isString');
    },
  );
});
