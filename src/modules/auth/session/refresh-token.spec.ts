import {
  generateRefreshToken,
  hashRefreshToken,
  isWellFormedRefreshToken,
} from './refresh-token';

describe('refresh token', () => {
  it('token = 32 byte acak base64url (43 karakter), berbeda tiap panggilan', () => {
    const a = generateRefreshToken();
    const b = generateRefreshToken();

    expect(Buffer.from(a, 'base64url')).toHaveLength(32);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(isWellFormedRefreshToken(a)).toBe(true);
  });

  it('hash = sha256 hex, deterministik, bukan token mentah', () => {
    const token = generateRefreshToken();
    const hashed = hashRefreshToken(token);

    expect(hashed).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRefreshToken(token)).toBe(hashed);
    expect(hashed).not.toContain(token);
  });

  it.each([
    undefined,
    null,
    42,
    '',
    'abc',
    `${'a'.repeat(42)}=`,
    'a'.repeat(44),
  ])('menolak nilai cookie yang bukan token: %p', (value) => {
    expect(isWellFormedRefreshToken(value)).toBe(false);
  });
});
