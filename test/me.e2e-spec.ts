import { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { User } from 'src/modules/users/entities/user.entity';
import { UsersModule } from 'src/modules/users/users.module';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import { createUser } from './utils/factories';

const ANY_STRING: unknown = expect.any(String);

describe('Profil GET/PATCH /me (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let users: Repository<User>;
  let dataSource: DataSource;

  beforeAll(async () => {
    app = await createTestApp({ imports: [UsersModule] });
    http = app.getHttpServer();
    dataSource = app.get(DataSource);
    users = dataSource.getRepository(User);
  });

  afterAll(async () => {
    await app.close();
  });

  const bearer = (user: User) =>
    `Bearer ${signAccessToken({ id: user.id, email: user.email })}`;
  const patchMe = (user: User, body: object) =>
    request(http)
      .patch('/api/v1/me')
      .set('Authorization', bearer(user))
      .send(body);

  describe('tanpa token → 401', () => {
    it.each(['get', 'patch'] as const)('%s /me', async (method) => {
      const res = await request(http)[method]('/api/v1/me').send({});
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({
        type: 'clientError',
        errors: [{ code: 'notAuthenticated', attr: null }],
      });
    });

    it('token valid untuk user yang sudah tidak ada → 401 tokenInvalid', async () => {
      const ghost = { id: randomUUID(), email: 'ghost@example.test' };
      const res = await request(http)
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${signAccessToken(ghost)}`);
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({
        type: 'clientError',
        errors: [{ code: 'tokenInvalid', attr: null }],
      });
    });
  });

  // `toEqual` pada `data` memastikan himpunan key tepat = UserDto (§2.2): tidak ada passwordHash dll.
  describe('GET /me', () => {
    it('200 UserDto milik pemilik token, tanpa passwordHash', async () => {
      const user = await createUser(dataSource, { name: 'Budi Santoso' });
      await createUser(dataSource);

      const res = await request(http)
        .get('/api/v1/me')
        .set('Authorization', bearer(user));

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: {
          id: user.id,
          email: user.email,
          username: user.username,
          name: 'Budi Santoso',
          timezone: 'Asia/Jakarta',
          periodStartDay: 1,
          pendingTimezone: null,
          createdAt: user.createdAt.toISOString(),
        },
      });
      expect(JSON.stringify(res.body)).not.toContain(user.passwordHash);
    });
  });

  describe('PATCH /me', () => {
    // Rincian zona tertunda (D-06) ada di `pending-timezone.e2e-spec.ts`.
    it('mengubah name, periodStartDay, username dan menyimpannya; timezone menjadi pending', async () => {
      const user = await createUser(dataSource);

      const res = await patchMe(user, {
        name: '  Budi Baru  ',
        username: '  Budi.Baru ',
        timezone: 'Asia/Makassar',
        periodStartDay: 25,
      });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: {
          id: user.id,
          email: user.email,
          username: 'budi.baru',
          name: 'Budi Baru',
          timezone: 'Asia/Jakarta',
          periodStartDay: 25,
          pendingTimezone: {
            timezone: 'Asia/Makassar',
            effectiveOn: expect.stringMatching(
              /^\d{4}-\d{2}-\d{2}$/,
            ) as unknown,
          },
          createdAt: user.createdAt.toISOString(),
        },
      });
      expect(JSON.stringify(res.body)).not.toContain(user.passwordHash);

      const stored = await users.findOneByOrFail({ id: user.id });
      expect(stored).toMatchObject({
        username: 'budi.baru',
        name: 'Budi Baru',
        timezone: 'Asia/Jakarta',
        pendingTimezone: 'Asia/Makassar',
        periodStartDay: 25,
        updatedBy: user.id,
      });
    });

    it.each<[string, object, { code: string; attr: string }]>([
      [
        'timezone tidak dikenal',
        { timezone: 'Mars/Olympus_Mons' },
        { code: 'isTimeZone', attr: 'timezone' },
      ],
      [
        'timezone offset',
        { timezone: '+07:00' },
        { code: 'isTimeZone', attr: 'timezone' },
      ],
      [
        'periodStartDay 0',
        { periodStartDay: 0 },
        { code: 'min', attr: 'periodStartDay' },
      ],
      [
        'periodStartDay 32',
        { periodStartDay: 32 },
        { code: 'max', attr: 'periodStartDay' },
      ],
      [
        'periodStartDay pecahan',
        { periodStartDay: 1.5 },
        { code: 'isInt', attr: 'periodStartDay' },
      ],
      [
        'username dengan tanda hubung',
        { username: 'budi-santoso' },
        { code: 'matches', attr: 'username' },
      ],
      [
        'username terlalu pendek',
        { username: 'ab' },
        { code: 'matches', attr: 'username' },
      ],
      ['name kosong', { name: '  ' }, { code: 'minLength', attr: 'name' }],
      ['name null', { name: null }, { code: 'isString', attr: 'name' }],
    ])('%s → 400', async (_label, body, expected) => {
      const user = await createUser(dataSource);

      const res = await patchMe(user, body);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        type: 'validationError',
        errors: [{ ...expected, detail: ANY_STRING }],
        timestamp: ANY_STRING,
      });
      await expect(users.findOneByOrFail({ id: user.id })).resolves.toEqual(
        user,
      );
    });

    it.each([
      ['email', 'hijack@example.test'],
      ['id', '00000000-0000-4000-8000-000000000000'],
      ['passwordHash', 'x'],
    ])(
      '%s tidak bisa diubah → 400 whitelistValidation',
      async (field, value) => {
        const user = await createUser(dataSource);

        const res = await patchMe(user, { name: 'Budi', [field]: value });

        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({
          type: 'validationError',
          errors: [{ code: 'whitelistValidation', attr: field }],
        });
        await expect(users.findOneByOrFail({ id: user.id })).resolves.toEqual(
          user,
        );
      },
    );

    it('username milik pengguna lain (beda kapitalisasi) → 409 usernameTaken', async () => {
      const other = await createUser(dataSource, { username: 'siti_aminah' });
      const user = await createUser(dataSource);

      const res = await patchMe(user, { username: 'Siti_Aminah', name: 'X' });

      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        type: 'conflictError',
        errors: [{ code: 'usernameTaken', attr: 'username' }],
      });
      await expect(users.findOneByOrFail({ id: user.id })).resolves.toEqual(
        user,
      );
      expect((await users.findOneByOrFail({ id: other.id })).username).toBe(
        'siti_aminah',
      );
    });

    it('username sendiri (beda kapitalisasi) → 200 tanpa perubahan', async () => {
      const user = await createUser(dataSource, { username: 'budi_lama' });

      const res = await patchMe(user, { username: ' BUDI_lama ' });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ data: { username: 'budi_lama' } });
      // Tidak ada UPDATE: updatedAt tetap.
      await expect(users.findOneByOrFail({ id: user.id })).resolves.toEqual(
        user,
      );
    });

    it('hanya mengubah profil pemilik token', async () => {
      const user = await createUser(dataSource);
      const other = await createUser(dataSource);

      const res = await patchMe(user, { periodStartDay: 15 });

      expect(res.status).toBe(200);
      await expect(users.findOneByOrFail({ id: other.id })).resolves.toEqual(
        other,
      );
    });
  });
});
