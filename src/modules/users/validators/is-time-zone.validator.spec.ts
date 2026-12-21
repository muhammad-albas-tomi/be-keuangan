import { validate } from 'class-validator';
import { IsTimeZone, isTimeZone } from './is-time-zone.validator';

class TimeZoneDto {
  @IsTimeZone()
  timezone: unknown;
}

async function codesFor(timezone: unknown): Promise<string[]> {
  const dto = Object.assign(new TimeZoneDto(), { timezone });
  const errors = await validate(dto);
  return errors.flatMap((error) => Object.keys(error.constraints ?? {}));
}

describe('IsTimeZone', () => {
  it.each(['Asia/Jakarta', 'Asia/Makassar', 'UTC', 'America/New_York'])(
    'menerima zona IANA %s',
    async (value) => {
      expect(isTimeZone(value)).toBe(true);
      await expect(codesFor(value)).resolves.toEqual([]);
    },
  );

  it.each([
    ['zona tidak dikenal', 'Mars/Olympus_Mons'],
    ['string kosong', ''],
    ['offset tetap', '+07:00'],
    ['offset negatif', '-05:00'],
    ['angka', 7],
    ['null', null],
    ['undefined', undefined],
  ])('menolak %s dengan kode isTimeZone', async (_label, value) => {
    expect(isTimeZone(value)).toBe(false);
    await expect(codesFor(value)).resolves.toEqual(['isTimeZone']);
  });
});
