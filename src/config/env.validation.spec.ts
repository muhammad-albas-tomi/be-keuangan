import { validateEnv } from './env.validation';

const SECRET = 'a'.repeat(32);

describe('validateEnv', () => {
  it('menolak boot tanpa JWT_ACCESS_SECRET dengan pesan yang menyebut variabelnya', () => {
    expect(() => validateEnv({})).toThrow(/JWT_ACCESS_SECRET: wajib diisi/);
  });

  it('menganggap JWT_ACCESS_SECRET kosong sama dengan tidak diisi', () => {
    expect(() => validateEnv({ JWT_ACCESS_SECRET: '   ' })).toThrow(
      /JWT_ACCESS_SECRET: wajib diisi/,
    );
  });

  it('menolak JWT_ACCESS_SECRET < 32 karakter tanpa membocorkan nilainya', () => {
    const short = 'rahasia-pendek-123';
    let message = '';
    try {
      validateEnv({ JWT_ACCESS_SECRET: short });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/JWT_ACCESS_SECRET: minimal 32 karakter/);
    expect(message).not.toContain(short);
  });

  it('mengisi default Sprint 1 bila variabel opsional tidak ada atau kosong', () => {
    const env = validateEnv({ JWT_ACCESS_SECRET: SECRET, TRUST_PROXY: '' });
    expect(env).toMatchObject({
      PORT: 3001,
      CORS_ORIGINS: [],
      JWT_ACCESS_TTL_SECONDS: 900,
      REFRESH_TOKEN_TTL_DAYS: 30,
      AUTH_COOKIE_SECURE: true,
      TRUST_PROXY: false,
      THROTTLE_AUTH_LIMIT: 10,
      THROTTLE_AUTH_TTL_SECONDS: 60,
      SCHEDULER_ENABLED: true,
    });
  });

  it.each([
    ['false', false],
    ['true', true],
    ['', true],
  ])('SCHEDULER_ENABLED=%p → %p', (raw, expected) => {
    expect(
      validateEnv({ JWT_ACCESS_SECRET: SECRET, SCHEDULER_ENABLED: raw })
        .SCHEDULER_ENABLED,
    ).toBe(expected);
  });

  it('menolak SCHEDULER_ENABLED selain true/false', () => {
    expect(() =>
      validateEnv({ JWT_ACCESS_SECRET: SECRET, SCHEDULER_ENABLED: '0' }),
    ).toThrow(/SCHEDULER_ENABLED: harus `true` atau `false`/);
  });

  it('mengonversi string env ke tipe yang benar', () => {
    const env = validateEnv({
      JWT_ACCESS_SECRET: SECRET,
      PORT: '4000',
      CORS_ORIGINS: 'http://localhost:3000, https://app.example.com',
      AUTH_COOKIE_SECURE: 'false',
      JWT_ACCESS_TTL_SECONDS: '600',
      THROTTLE_AUTH_LIMIT: '5',
    });
    expect(env.PORT).toBe(4000);
    expect(env.CORS_ORIGINS).toEqual([
      'http://localhost:3000',
      'https://app.example.com',
    ]);
    expect(env.AUTH_COOKIE_SECURE).toBe(false);
    expect(env.JWT_ACCESS_TTL_SECONDS).toBe(600);
    expect(env.THROTTLE_AUTH_LIMIT).toBe(5);
  });

  it.each([
    ['true', true],
    ['false', false],
    ['1', 1],
    ['loopback, 10.0.0.0/8', 'loopback, 10.0.0.0/8'],
  ])('TRUST_PROXY=%p → %p', (raw, expected) => {
    expect(
      validateEnv({ JWT_ACCESS_SECRET: SECRET, TRUST_PROXY: raw }).TRUST_PROXY,
    ).toBe(expected);
  });

  it('menolak origin CORS dengan path/trailing slash', () => {
    expect(() =>
      validateEnv({
        JWT_ACCESS_SECRET: SECRET,
        CORS_ORIGINS: 'http://localhost:3000/',
      }),
    ).toThrow(/CORS_ORIGINS: setiap origin/);
  });

  it('mengumpulkan semua variabel yang salah dalam satu pesan', () => {
    let message = '';
    try {
      validateEnv({
        JWT_ACCESS_SECRET: SECRET,
        AUTH_COOKIE_SECURE: 'yes',
        JWT_ACCESS_TTL_SECONDS: '15m',
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('AUTH_COOKIE_SECURE: harus `true` atau `false`');
    expect(message).toContain('JWT_ACCESS_TTL_SECONDS: harus bilangan bulat');
  });
});
