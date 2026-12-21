import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { hash } from '@node-rs/argon2';
import { IAccessTokenClaims } from 'src/common/interfaces/jwt-payload.interface';
import { EnvironmentVariables } from 'src/config/env.validation';
import { AuthModule } from 'src/modules/auth/auth.module';
import { CategoriesModule } from 'src/modules/categories/categories.module';
import { CategoriesService } from 'src/modules/categories/categories.service';
import { Categories } from 'src/modules/categories/entities/categories.entity';
import { RefreshToken } from 'src/modules/auth/entities/refresh-token.entity';
import { hashRefreshToken } from 'src/modules/auth/session/refresh-token';
import { User } from 'src/modules/users/entities/user.entity';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { createTestApp } from './utils/app';
import { createUser } from './utils/factories';

interface ErrorBody {
  type: string;
  errors: { code: string; detail: string; attr: string | null }[];
  path?: string;
  timestamp: string;
}

interface SessionBody {
  data: {
    accessToken: string;
    expiresIn: number;
    user: Record<string, unknown>;
  };
}

const ALLOWED_ORIGIN = 'http://localhost:3000';
const PASSWORD = 'rahasia-sekali';
const ANY_STRING: unknown = expect.any(String);

/** Atribut cookie refresh wajib (§2.1, D-18). */
const COOKIE_ATTRIBUTES = [
  'Path=/api/v1/auth',
  'HttpOnly',
  'Secure',
  'SameSite=Strict',
];

function refreshCookieOf(res: request.Response): {
  value: string;
  attributes: string[];
} {
  const headers = (res.headers['set-cookie'] ?? []) as unknown as string[];
  const header = headers.find((h) => h.startsWith('refresh_token='));
  if (!header) throw new Error('Set-Cookie refresh_token tidak ada');
  const [pair, ...attributes] = header.split('; ');
  return { value: pair.slice('refresh_token='.length), attributes };
}

describe('Auth: register, login, refresh, logout (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;
  let passwordHash: string;

  beforeAll(async () => {
    app = await createTestApp({ imports: [AuthModule, CategoriesModule] });
    http = app.getHttpServer();
    ds = app.get(DataSource);
    passwordHash = await hash(PASSWORD);
  });

  // Penyimpanan throttle in-memory dikosongkan agar tiap tes mulai dari 0 hit per IP.
  beforeEach(() => {
    app.get<ThrottlerStorageService>(ThrottlerStorage).onApplicationShutdown();
  });

  afterAll(async () => {
    await app.close();
  });

  const register = (body: object) =>
    request(http).post('/api/v1/auth/register').send(body);
  const login = (identifier: string, password = PASSWORD) =>
    request(http).post('/api/v1/auth/login').send({ identifier, password });
  const refresh = (token?: string, origin: string | null = ALLOWED_ORIGIN) => {
    const req = request(http).post('/api/v1/auth/refresh');
    if (origin !== null) req.set('Origin', origin);
    if (token !== undefined) req.set('Cookie', `refresh_token=${token}`);
    return req;
  };
  const logout = (token?: string, origin: string | null = ALLOWED_ORIGIN) => {
    const req = request(http).post('/api/v1/auth/logout');
    if (origin !== null) req.set('Origin', origin);
    if (token !== undefined) req.set('Cookie', `refresh_token=${token}`);
    return req;
  };
  const tokenRow = (token: string) =>
    ds
      .getRepository(RefreshToken)
      .findOneByOrFail({ tokenHash: hashRefreshToken(token) });
  const userWithPassword = (overrides: Partial<User> = {}) =>
    createUser(ds, { passwordHash, ...overrides });
  const loginToken = async (user: User) => {
    const res = await login(user.email);
    expect(res.status).toBe(200);
    return refreshCookieOf(res).value;
  };

  /** Tes berbagi satu DB (truncate hanya per file), jadi bandingkan selisih, bukan angka mutlak. */
  const countRows = async () => ({
    users: await ds.getRepository(User).count(),
    categories: await ds.getRepository(Categories).count(),
    tokens: await ds.getRepository(RefreshToken).count(),
  });

  const expectSession = (res: request.Response, user: Partial<User>) => {
    const { data } = res.body as SessionBody;
    expect(data).toEqual({
      accessToken: ANY_STRING,
      expiresIn: 900,
      user: {
        id: user.id ?? ANY_STRING,
        email: user.email,
        username: user.username,
        name: user.name,
        timezone: 'Asia/Jakarta',
        periodStartDay: 1,
        createdAt: ANY_STRING,
      },
    });
    const claims = app
      .get(JwtService)
      .verify<IAccessTokenClaims>(data.accessToken);
    expect(claims).toMatchObject({ sub: data.user.id, email: user.email });
    expect(claims.exp! - claims.iat!).toBe(900);
  };

  const expectClientError = (
    res: request.Response,
    status: number,
    code: string,
  ) => {
    expect(res.status).toBe(status);
    expect((res.body as ErrorBody).type).toBe('clientError');
    expect((res.body as ErrorBody).errors).toEqual([
      { code, detail: ANY_STRING, attr: null },
    ]);
  };

  const expectCookieCleared = (res: request.Response) => {
    const cookie = refreshCookieOf(res);
    expect(cookie.value).toBe('');
    expect(cookie.attributes).toEqual(
      expect.arrayContaining([...COOKIE_ATTRIBUTES, 'Max-Age=0']),
    );
  };

  describe('POST /auth/register', () => {
    it('201 + sesi + cookie refresh HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth; Max-Age=2592000', async () => {
      const res = await register({
        email: '  Budi@Example.COM ',
        username: ' Budi_Santoso ',
        password: PASSWORD,
        name: '  Budi Santoso ',
      });

      expect(res.status).toBe(201);
      expectSession(res, {
        email: 'budi@example.com',
        username: 'budi_santoso',
        name: 'Budi Santoso',
      });
      const cookie = refreshCookieOf(res);
      expect(cookie.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(cookie.attributes).toEqual(
        expect.arrayContaining([...COOKIE_ATTRIBUTES, 'Max-Age=2592000']),
      );

      const stored = await ds
        .getRepository(User)
        .findOneByOrFail({ email: 'budi@example.com' });
      expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
      expect(JSON.stringify(res.body)).not.toContain(stored.passwordHash);
      // DB menyimpan sha256 token, bukan token mentah.
      const row = await tokenRow(cookie.value);
      expect(row.tokenHash).not.toBe(cookie.value);
      expect(row.userId).toBe(stored.id);
    });

    it('men-seed 11 kategori bawaan (D-23) milik pengguna itu saja', async () => {
      const other = await createUser(ds);
      const res = await register({
        email: 'seed@example.com',
        username: 'seed_user',
        password: PASSWORD,
        name: 'Seed',
      });
      expect(res.status).toBe(201);
      const { id } = (res.body as SessionBody).data.user as { id: string };

      const rows = await ds.getRepository(Categories).find({
        where: { userId: id },
        order: { createdAt: 'ASC', name: 'ASC' },
      });
      expect(
        rows.map(({ name, kind, monthlyLimit, archivedAt }) => ({
          name,
          kind,
          monthlyLimit,
          archivedAt,
        })),
      ).toEqual(
        expect.arrayContaining(
          [
            ...[
              'Makan',
              'Transport',
              'Belanja harian',
              'Hiburan',
              'Kesehatan',
              'Lainnya',
            ].map((name) => ({ name, kind: 'flexible' })),
            ...['Sewa', 'Listrik', 'Internet', 'Cicilan', 'Langganan'].map(
              (name) => ({ name, kind: 'fixed' }),
            ),
          ].map(
            (expected) =>
              expect.objectContaining({
                ...expected,
                monthlyLimit: null,
                archivedAt: null,
              }) as unknown,
          ),
        ),
      );
      expect(rows).toHaveLength(11);
      expect(
        await ds.getRepository(Categories).countBy({ userId: other.id }),
      ).toBe(0);
    });

    it('username bentrok → 409 dan tidak ada baris user maupun kategori baru', async () => {
      const existing = await createUser(ds);
      const before = await countRows();

      const res = await register({
        email: 'gagal@example.com',
        username: existing.username,
        password: PASSWORD,
        name: 'X',
      });

      expect(res.status).toBe(409);
      expect(await countRows()).toEqual(before);
      expect(
        await ds.getRepository(User).existsBy({ email: 'gagal@example.com' }),
      ).toBe(false);
    });

    it('seed gagal → seluruh transaksi dibatalkan: tidak ada user, kategori, maupun token (500)', async () => {
      const before = await countRows();
      const seed = jest
        .spyOn(app.get(CategoriesService), 'seedDefaults')
        .mockRejectedValueOnce(new Error('seed gagal'));
      try {
        const res = await register({
          email: 'rollback@example.com',
          username: 'rollback_user',
          password: PASSWORD,
          name: 'Rollback',
        });

        expect(res.status).toBe(500);
        expect(res.headers['set-cookie']).toBeUndefined();
      } finally {
        seed.mockRestore();
      }
      expect(await countRows()).toEqual(before);
    });

    it('dua register serentak dengan email sama → tepat satu 201, satu 409 emailTaken, satu set kategori', async () => {
      const before = await countRows();
      const responses = await Promise.all(
        ['serentak_a', 'serentak_b'].map((username) =>
          register({
            email: 'serentak@example.com',
            username,
            password: PASSWORD,
            name: 'Serentak',
          }),
        ),
      );

      const statuses = responses.map((res) => res.status).sort();
      expect(statuses).toEqual([201, 409]);
      const loser = responses.find((res) => res.status === 409)!;
      expect((loser.body as ErrorBody).errors).toEqual([
        { code: 'emailTaken', detail: ANY_STRING, attr: 'email' },
      ]);
      expect(loser.headers['set-cookie']).toBeUndefined();

      const users = await ds
        .getRepository(User)
        .findBy({ email: 'serentak@example.com' });
      expect(users).toHaveLength(1);
      expect(
        await ds.getRepository(Categories).countBy({ userId: users[0].id }),
      ).toBe(11);
      expect(await countRows()).toEqual({
        users: before.users + 1,
        categories: before.categories + 11,
        tokens: before.tokens + 1,
      });
    });

    it('email bentrok (beda kapitalisasi) → 409 emailTaken', async () => {
      const existing = await createUser(ds);
      const res = await register({
        email: existing.email.toUpperCase(),
        username: 'username_baru_1',
        password: PASSWORD,
        name: 'X',
      });

      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        type: 'conflictError',
        errors: [{ code: 'emailTaken', detail: ANY_STRING, attr: 'email' }],
      });
    });

    it('username bentrok (beda kapitalisasi) → 409 usernameTaken', async () => {
      const existing = await createUser(ds);
      const res = await register({
        email: 'baru_2@example.com',
        username: existing.username.toUpperCase(),
        password: PASSWORD,
        name: 'X',
      });

      expect(res.status).toBe(409);
      expect((res.body as ErrorBody).errors).toEqual([
        { code: 'usernameTaken', detail: ANY_STRING, attr: 'username' },
      ]);
    });

    it('email dan username sama-sama bentrok → dua error', async () => {
      const existing = await createUser(ds);
      const res = await register({
        email: existing.email,
        username: existing.username,
        password: PASSWORD,
        name: 'X',
      });

      expect(res.status).toBe(409);
      expect(
        (res.body as ErrorBody).errors.map(({ code, attr }) => [code, attr]),
      ).toEqual([
        ['emailTaken', 'email'],
        ['usernameTaken', 'username'],
      ]);
    });

    it.each([
      [{ email: 'bukan-email' }, 'isEmail', 'email'],
      [{ username: 'ab' }, 'matches', 'username'],
      [{ username: 'budi santoso' }, 'matches', 'username'],
      [{ password: '1234567' }, 'minLength', 'password'],
      [{ password: 'x'.repeat(129) }, 'maxLength', 'password'],
      [{ name: '   ' }, 'minLength', 'name'],
      [{ timezone: 'Asia/Jakarta' }, 'whitelistValidation', 'timezone'],
    ])('400 validasi %p → %s', async (override, code, attr) => {
      const res = await register({
        email: 'valid_3@example.com',
        username: 'valid_3',
        password: PASSWORD,
        name: 'Valid',
        ...override,
      });

      expect(res.status).toBe(400);
      expect((res.body as ErrorBody).errors).toEqual([
        { code, detail: ANY_STRING, attr },
      ]);
    });
  });

  describe('POST /auth/login', () => {
    it.each([
      ['email', (u: User) => ` ${u.email.toUpperCase()} `],
      ['username', (u: User) => u.username.toUpperCase()],
    ])(
      '200 dengan %s (huruf besar/kecil diabaikan) + cookie refresh',
      async (_label, identifierOf) => {
        const user = await userWithPassword();
        const res = await login(identifierOf(user));

        expect(res.status).toBe(200);
        expectSession(res, user);
        expect(refreshCookieOf(res).attributes).toEqual(
          expect.arrayContaining([...COOKIE_ATTRIBUTES, 'Max-Age=2592000']),
        );
      },
    );

    it('invalidCredentials identik untuk email/username tak dikenal dan sandi salah', async () => {
      const user = await userWithPassword();
      const responses = await Promise.all([
        login(user.email, 'sandi-salah'),
        login(user.username, 'sandi-salah'),
        login('tidak.ada@example.com'),
        login('tidak_ada_sama_sekali'),
        login(user.username, PASSWORD.toUpperCase()),
      ]);

      const first = {
        ...(responses[0].body as ErrorBody),
        timestamp: ANY_STRING,
      };
      for (const res of responses) {
        expectClientError(res, 401, 'invalidCredentials');
        expect(res.headers['set-cookie']).toBeUndefined();
        expect(res.body).toEqual(first);
      }
    });

    it('hash sandi tidak valid di DB → invalidCredentials, bukan 500', async () => {
      const user = await createUser(ds);
      expectClientError(await login(user.email), 401, 'invalidCredentials');
    });

    it.each([
      [{ identifier: '   ', password: 'x' }, 'isNotEmpty', 'identifier'],
      [{ identifier: 'budi', password: '' }, 'isNotEmpty', 'password'],
      [{ identifier: 'budi' }, 'isString', 'password'],
    ])('400 validasi %p', async (body, code, attr) => {
      const res = await request(http).post('/api/v1/auth/login').send(body);
      expect(res.status).toBe(400);
      expect((res.body as ErrorBody).errors).toEqual([
        { code, detail: ANY_STRING, attr },
      ]);
    });
  });

  describe('POST /auth/refresh', () => {
    it('rotasi: token baru, token lama dicabut, sesi valid', async () => {
      const user = await userWithPassword();
      const first = await loginToken(user);

      const res = await refresh(first);

      expect(res.status).toBe(200);
      expectSession(res, user);
      const second = refreshCookieOf(res);
      expect(second.value).not.toBe(first);
      expect(second.attributes).toEqual(
        expect.arrayContaining([...COOKIE_ATTRIBUTES, 'Max-Age=2592000']),
      );
      const [oldRow, newRow] = await Promise.all([
        tokenRow(first),
        tokenRow(second.value),
      ]);
      expect(oldRow.revokedAt).not.toBeNull();
      expect(newRow.revokedAt).toBeNull();
      expect(newRow.familyId).toBe(oldRow.familyId);

      const third = await refresh(second.value);
      expect(third.status).toBe(200);
    });

    it('reuse token lama → 401 refreshTokenReused, seluruh family dicabut, sesi lain utuh', async () => {
      const user = await userWithPassword();
      const stolen = await loginToken(user);
      const otherSession = await loginToken(user);
      const rotated = refreshCookieOf(await refresh(stolen)).value;

      const reuse = await refresh(stolen);

      expectClientError(reuse, 401, 'refreshTokenReused');
      expectCookieCleared(reuse);
      const family = await ds
        .getRepository(RefreshToken)
        .findBy({ familyId: (await tokenRow(stolen)).familyId });
      expect(family).toHaveLength(2);
      expect(family.every((row) => row.revokedAt !== null)).toBe(true);
      // Token hasil rotasi (milik pemegang sah maupun pencuri) ikut mati.
      expectClientError(await refresh(rotated), 401, 'refreshTokenReused');
      // Family lain (login di perangkat lain) tidak terpengaruh.
      expect((await refresh(otherSession)).status).toBe(200);
    });

    it('dua refresh serentak dengan cookie sama → satu 200, satu refreshTokenReused, family dicabut', async () => {
      const user = await userWithPassword();
      const token = await loginToken(user);
      const { familyId } = await tokenRow(token);

      const responses = await Promise.all([refresh(token), refresh(token)]);

      // Yang kalah selalu melihat token sudah dicabut (baca setelah commit, atau UPDATE bersyarat
      // 0 baris setelah menunggu kunci baris) → reuse; tidak mungkin keduanya 200.
      const winner = responses.find((res) => res.status === 200);
      const loser = responses.find((res) => res.status !== 200);
      expect(winner).toBeDefined();
      expect(loser).toBeDefined();
      expectClientError(loser!, 401, 'refreshTokenReused');
      expectCookieCleared(loser!);

      const family = await ds.getRepository(RefreshToken).findBy({ familyId });
      expect(family).toHaveLength(2);
      expect(family.every((row) => row.revokedAt !== null)).toBe(true);
      // Token yang diterbitkan untuk pemenang ikut mati bersama family.
      expectClientError(
        await refresh(refreshCookieOf(winner!).value),
        401,
        'refreshTokenReused',
      );
    });

    it.each([
      ['tanpa cookie', undefined],
      ['cookie rusak', 'bukan-token'],
      ['token tidak dikenal', 'A'.repeat(43)],
    ])(
      '%s → 401 refreshTokenInvalid + cookie dihapus',
      async (_label, token) => {
        const res = await refresh(token);
        expectClientError(res, 401, 'refreshTokenInvalid');
        expectCookieCleared(res);
      },
    );

    it('token kedaluwarsa → 401 refreshTokenInvalid', async () => {
      const token = await loginToken(await userWithPassword());
      await ds
        .getRepository(RefreshToken)
        .update(
          { tokenHash: hashRefreshToken(token) },
          { expiresAt: new Date(Date.now() - 1000) },
        );

      expectClientError(await refresh(token), 401, 'refreshTokenInvalid');
    });

    it.each([
      ['tanpa Origin', null],
      ['Origin asing', 'https://evil.example'],
      ['Origin mirip (beda port)', 'http://localhost:3001'],
    ])(
      '%s → 403 originNotAllowed, token tidak dirotasi',
      async (_label, origin) => {
        const token = await loginToken(await userWithPassword());

        expectClientError(
          await refresh(token, origin),
          403,
          'originNotAllowed',
        );
        expect((await tokenRow(token)).revokedAt).toBeNull();
      },
    );
  });

  describe('POST /auth/logout', () => {
    it('204, cookie dihapus, sesi dicabut; ulangi → tetap 204 (idempoten)', async () => {
      const token = await loginToken(await userWithPassword());

      const res = await logout(token);
      expect(res.status).toBe(204);
      expect(res.text).toBe('');
      expectCookieCleared(res);
      expect((await tokenRow(token)).revokedAt).not.toBeNull();
      expect((await refresh(token)).status).toBe(401);

      const again = await logout(token);
      expect(again.status).toBe(204);
      expectCookieCleared(again);
    });

    it.each([
      ['tanpa cookie', undefined],
      ['cookie rusak', 'bukan-token'],
    ])('%s → 204 + cookie dihapus', async (_label, token) => {
      const res = await logout(token);
      expect(res.status).toBe(204);
      expectCookieCleared(res);
    });

    it('Origin asing → 403 originNotAllowed, sesi tetap hidup', async () => {
      const token = await loginToken(await userWithPassword());

      expectClientError(
        await logout(token, 'https://evil.example'),
        403,
        'originNotAllowed',
      );
      expect((await tokenRow(token)).revokedAt).toBeNull();
    });
  });

  describe('throttle per IP', () => {
    const limit = () =>
      app
        .get<ConfigService<EnvironmentVariables, true>>(ConfigService)
        .get('THROTTLE_AUTH_LIMIT', { infer: true });

    it('login: melewati THROTTLE_AUTH_LIMIT → 429 tooManyRequests + Retry-After', async () => {
      for (let i = 0; i < limit(); i++) {
        expect((await login('tidak_ada', 'x')).status).toBe(401);
      }

      const res = await login('tidak_ada', 'x');
      expectClientError(res, 429, 'tooManyRequests');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    });

    it('register: melewati THROTTLE_AUTH_LIMIT → 429 tooManyRequests', async () => {
      for (let i = 0; i < limit(); i++) {
        expect((await register({})).status).toBe(400);
      }
      expectClientError(await register({}), 429, 'tooManyRequests');
    });

    it('refresh tidak di-throttle', async () => {
      for (let i = 0; i <= limit(); i++) {
        expect((await refresh()).status).toBe(401);
      }
    });
  });
});
