import { bigintTransformer } from './bigint.transformer';

describe('bigintTransformer', () => {
  describe('from (DB → entity)', () => {
    it('mengubah string bigint dari driver pg menjadi number', () => {
      expect(bigintTransformer.from('0')).toBe(0);
      expect(bigintTransformer.from('116666')).toBe(116666);
      expect(bigintTransformer.from('-2500')).toBe(-2500);
      expect(bigintTransformer.from(String(Number.MAX_SAFE_INTEGER))).toBe(
        Number.MAX_SAFE_INTEGER,
      );
    });

    it('meneruskan null', () => {
      expect(bigintTransformer.from(null)).toBeNull();
    });

    it.each([
      ['9007199254740992'],
      ['-9007199254740992'],
      ['99999999999999999999'],
    ])('melempar RangeError untuk %s (di luar safe integer)', (value) => {
      expect(() => bigintTransformer.from(value)).toThrow(RangeError);
    });
  });

  describe('to (entity → DB)', () => {
    it('mengubah number menjadi string', () => {
      expect(bigintTransformer.to(0)).toBe('0');
      expect(bigintTransformer.to(1_400_000)).toBe('1400000');
      expect(bigintTransformer.to(Number.MAX_SAFE_INTEGER)).toBe(
        '9007199254740991',
      );
    });

    it('meneruskan null dan undefined', () => {
      expect(bigintTransformer.to(null)).toBeNull();
      expect(bigintTransformer.to(undefined)).toBeUndefined();
    });

    it.each([[Number.MAX_SAFE_INTEGER + 1], [1.5], [Number.NaN], [Infinity]])(
      'melempar RangeError untuk %p',
      (value) => {
        expect(() => bigintTransformer.to(value)).toThrow(RangeError);
      },
    );
  });
});
