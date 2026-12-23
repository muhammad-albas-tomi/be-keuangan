import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import { EnvironmentVariables } from 'src/config/env.validation';
import { AuthModule } from 'src/modules/auth/auth.module';
import { ExportsModule } from 'src/modules/exports/exports.module';
import { PushSubscription } from 'src/modules/notifications/entities/push-subscription.entity';
import { DEFAULT_NOTIFICATION_SETTINGS } from 'src/modules/notifications/interfaces/notification-settings.interface';
import { NotificationsModule } from 'src/modules/notifications/notifications.module';
import {
  PushSender,
  VapidConfig,
  VapidDetails,
} from 'src/modules/notifications/push/push-sender';
import { User } from 'src/modules/users/entities/user.entity';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { generateVAPIDKeys } from 'web-push';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import { createUser } from './utils/factories';
import { createPushSubscription } from './utils/sprint4-factories';

/** Kunci VAPID sekali pakai untuk tes (bukan rahasia proyek); pengirim HTTP selalu dipalsukan. */
const VAPID: VapidDetails = {
  subject: 'mailto:e2e@example.test',
  ...generateVAPIDKeys(),
};

const P256DH = `B${'p'.repeat(86)}`;
const AUTH = 'a'.repeat(22);
const ZONED_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+07:00$/;

const fcmEndpoint = () => `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;

const SETTINGS = {
  limit80: false,
  limit100: true,
  dailySummary: false,
  summaryHour: 7,
  billReminder: true,
};

describe('Notifikasi #30–#35 (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let dataSource: DataSource;
  let subscriptions: Repository<PushSubscription>;
  let vapidDetails: jest.SpyInstance<VapidDetails | null, []>;
  let send: jest.SpyInstance<Promise<number>, Parameters<PushSender['send']>>;

  beforeAll(async () => {
    // `AuthModule` mendaftarkan `ThrottlerModule` (global) untuk `AuthThrottle`, seperti `AppModule`;
    // `ExportsModule` untuk membuktikan hitungan throttle terpisah per rute.
    app = await createTestApp({
      imports: [AuthModule, NotificationsModule, ExportsModule],
    });
    http = app.getHttpServer();
    dataSource = app.get(DataSource);
    subscriptions = dataSource.getRepository(PushSubscription);
  });

  beforeEach(() => {
    // Semua request supertest berasal dari satu IP: kosongkan hitungan throttle per tes.
    app.get<ThrottlerStorageService>(ThrottlerStorage).onApplicationShutdown();
    vapidDetails = jest
      .spyOn(app.get(VapidConfig), 'details')
      .mockReturnValue(VAPID);
    send = jest
      .spyOn(app.get<PushSender>(PushSender), 'send')
      .mockResolvedValue(201);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  const bearer = (user: User) =>
    `Bearer ${signAccessToken({ id: user.id, email: user.email })}`;
  const getSettings = (user: User) =>
    request(http)
      .get('/api/v1/me/notification-settings')
      .set('Authorization', bearer(user));
  const putSettings = (user: User, body: object) =>
    request(http)
      .put('/api/v1/me/notification-settings')
      .set('Authorization', bearer(user))
      .send(body);
  const subscribe = (user: User, body: object) =>
    request(http)
      .post('/api/v1/me/push-subscriptions')
      .set('Authorization', bearer(user))
      .send(body);
  const subscribeEndpoint = (user: User, endpoint: string) =>
    subscribe(user, { endpoint, keys: { p256dh: P256DH, auth: AUTH } });
  const unsubscribe = (user: User, body: object) =>
    request(http)
      .delete('/api/v1/me/push-subscriptions')
      .set('Authorization', bearer(user))
      .send(body);
  const sendTest = (user: User) =>
    request(http)
      .post('/api/v1/me/notifications/test')
      .set('Authorization', bearer(user));
  /** Endpoint milik `user`, diurutkan JS (bukan collation DB) supaya sebanding dengan `.sort()`. */
  const endpointsOf = async (user: User) =>
    (await subscriptions.findBy({ userId: user.id }))
      .map(({ endpoint }) => endpoint)
      .sort();

  describe('tanpa token → 401', () => {
    it.each([
      ['get', '/push/config'],
      ['get', '/me/notification-settings'],
      ['put', '/me/notification-settings'],
      ['post', '/me/push-subscriptions'],
      ['delete', '/me/push-subscriptions'],
      ['post', '/me/notifications/test'],
    ] as const)('%s %s', async (method, path) => {
      const res = await request(http)
        [method](`/api/v1${path}`)
        .send({ endpoint: fcmEndpoint() });
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({
        errors: [{ code: 'notAuthenticated' }],
      });
    });
  });

  describe('GET /push/config', () => {
    it('VAPID terisi → kunci publik', async () => {
      const user = await createUser(dataSource);
      const res = await request(http)
        .get('/api/v1/push/config')
        .set('Authorization', bearer(user));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: { vapidPublicKey: VAPID.publicKey },
      });
    });

    it('VAPID kosong → vapidPublicKey null', async () => {
      vapidDetails.mockReturnValue(null);
      const user = await createUser(dataSource);
      const res = await request(http)
        .get('/api/v1/push/config')
        .set('Authorization', bearer(user));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ data: { vapidPublicKey: null } });
    });
  });

  describe('pengaturan notifikasi', () => {
    it('default, lalu PUT, lalu GET mengembalikan nilai baru; hanya kunci dikenal tersimpan', async () => {
      const user = await createUser(dataSource);

      const initial = await getSettings(user);
      expect(initial.status).toBe(200);
      expect(initial.body).toEqual({ data: DEFAULT_NOTIFICATION_SETTINGS });

      const put = await putSettings(user, SETTINGS);
      expect(put.status).toBe(200);
      expect(put.body).toEqual({ data: SETTINGS });

      const after = await getSettings(user);
      expect(after.body).toEqual({ data: SETTINGS });

      const stored = await dataSource
        .getRepository(User)
        .findOneByOrFail({ id: user.id });
      expect(stored.notificationSettings).toEqual(SETTINGS);
    });

    it('kunci tersimpan yang hilang diisi default, kunci asing tidak keluar', async () => {
      const user = await createUser(dataSource);
      await dataSource.query(
        `UPDATE "users" SET "notificationSettings" = $1 WHERE "id" = $2`,
        [JSON.stringify({ limit80: false, legacy: 1 }), user.id],
      );
      const res = await getSettings(user);
      expect(res.body).toEqual({
        data: { ...DEFAULT_NOTIFICATION_SETTINGS, limit80: false },
      });
    });

    it.each([
      ['boolean berupa string', { limit80: 'false' }, 'limit80', 'isBoolean'],
      [
        'boolean berupa angka',
        { billReminder: 0 },
        'billReminder',
        'isBoolean',
      ],
      ['boolean null', { dailySummary: null }, 'dailySummary', 'isDefined'],
      ['summaryHour 24', { summaryHour: 24 }, 'summaryHour', 'max'],
      ['summaryHour -1', { summaryHour: -1 }, 'summaryHour', 'min'],
      ['summaryHour "20"', { summaryHour: '20' }, 'summaryHour', 'isInt'],
      ['summaryHour pecahan', { summaryHour: 20.5 }, 'summaryHour', 'isInt'],
      ['field hilang', { limit100: undefined }, 'limit100', 'isDefined'],
      ['properti asing', { extra: true }, 'extra', 'whitelistValidation'],
    ])('%s → 400, data tidak berubah', async (_case, patch, attr, code) => {
      const user = await createUser(dataSource);
      expect((await putSettings(user, SETTINGS)).status).toBe(200);

      const res = await putSettings(user, { ...SETTINGS, ...patch });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        type: 'validationError',
        errors: [{ code, attr }],
      });
      expect((await getSettings(user)).body).toEqual({ data: SETTINGS });
    });
  });

  describe('POST /me/push-subscriptions', () => {
    it('201 untuk endpoint baru tanpa kunci di respons, lalu 200 memperbarui baris yang sama', async () => {
      const user = await createUser(dataSource);
      const endpoint = fcmEndpoint();

      const created = await subscribe(user, {
        endpoint,
        keys: { p256dh: P256DH, auth: AUTH },
        userAgent: '  Mozilla/5.0 (Android)  ',
      });
      expect(created.status).toBe(201);
      expect(created.body).toEqual({
        data: {
          id: expect.any(String) as unknown,
          endpoint,
          userAgent: 'Mozilla/5.0 (Android)',
          createdAt: expect.stringMatching(ZONED_ISO) as unknown,
        },
      });

      const updated = await subscribe(user, {
        endpoint,
        keys: { p256dh: `B${'q'.repeat(86)}`, auth: 'b'.repeat(22) },
      });
      expect(updated.status).toBe(200);
      const { data } = created.body as { data: Record<string, unknown> };
      expect(updated.body).toEqual({ data: { ...data, userAgent: null } });

      const rows = await subscriptions.findBy({ endpoint });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        userId: user.id,
        p256dh: `B${'q'.repeat(86)}`,
        auth: 'b'.repeat(22),
        userAgent: null,
      });
    });

    it('port 443 eksplisit disimpan dalam bentuk kanonik', async () => {
      const user = await createUser(dataSource);
      const path = `/fcm/send/${randomUUID()}`;
      const res = await subscribeEndpoint(
        user,
        `https://fcm.googleapis.com:443${path}`,
      );
      expect(res.status).toBe(201);
      expect(await endpointsOf(user)).toEqual([
        `https://fcm.googleapis.com${path}`,
      ]);
    });

    it('endpoint milik pengguna lain dipindahkan ke pengguna ini (200)', async () => {
      const previous = await createUser(dataSource);
      const user = await createUser(dataSource);
      const endpoint = fcmEndpoint();
      expect((await subscribeEndpoint(previous, endpoint)).status).toBe(201);

      const res = await subscribeEndpoint(user, endpoint);
      expect(res.status).toBe(200);
      expect(await endpointsOf(user)).toEqual([endpoint]);
      expect(await endpointsOf(previous)).toEqual([]);
    });

    it.each([
      'http://fcm.googleapis.com/fcm/send/x',
      'https://fcm.googleapis.com.evil.com/x',
      'https://evilfcm.googleapis.com/x',
      'https://fcm.googleapis.com@evil.com/x',
      'https://user:pass@fcm.googleapis.com/x',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/x',
      'https://localhost/x',
      'https://fcm.googleapis.com./x',
      'https://fcm.googleapis.com:8443/x',
    ])('endpoint terlarang %s → 400 tanpa baris baru', async (endpoint) => {
      const user = await createUser(dataSource);
      const res = await subscribeEndpoint(user, endpoint);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        type: 'validationError',
        errors: [{ code: 'pushEndpointNotAllowed', attr: 'endpoint' }],
      });
      expect(await endpointsOf(user)).toEqual([]);
    });

    it.each([
      ['p256dh bukan base64url', { p256dh: 'abc+/def', auth: AUTH }],
      ['p256dh terlalu panjang', { p256dh: 'p'.repeat(256), auth: AUTH }],
      ['auth terlalu panjang', { p256dh: P256DH, auth: 'a'.repeat(65) }],
      ['auth kosong', { p256dh: P256DH, auth: '' }],
      ['kunci asing', { p256dh: P256DH, auth: AUTH, extra: 'x' }],
    ])('%s → 400 isPushKeys', async (_case, keys) => {
      const user = await createUser(dataSource);
      const res = await subscribe(user, { endpoint: fcmEndpoint(), keys });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        errors: [{ code: 'isPushKeys', attr: 'keys' }],
      });
      expect(await endpointsOf(user)).toEqual([]);
    });

    it('userAgent > 255 setelah trim → 400', async () => {
      const user = await createUser(dataSource);
      const res = await subscribe(user, {
        endpoint: fcmEndpoint(),
        keys: { p256dh: P256DH, auth: AUTH },
        userAgent: `  ${'u'.repeat(256)}  `,
      });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        errors: [{ code: 'maxLength', attr: 'userAgent' }],
      });
    });

    it('langganan ke-11 menghapus yang tertua, bukan yang baru', async () => {
      const user = await createUser(dataSource);
      const endpoints: string[] = [];
      for (let i = 0; i < 11; i += 1) {
        const endpoint = fcmEndpoint();
        endpoints.push(endpoint);
        expect((await subscribeEndpoint(user, endpoint)).status).toBe(201);
      }

      expect(await endpointsOf(user)).toEqual(endpoints.slice(1).sort());
    });

    it('dua pendaftaran serentak saat sudah 9 → tetap 10, keduanya tersimpan', async () => {
      const user = await createUser(dataSource);
      const existing: string[] = [];
      for (let i = 0; i < 9; i += 1) {
        const endpoint = fcmEndpoint();
        existing.push(endpoint);
        expect((await subscribeEndpoint(user, endpoint)).status).toBe(201);
      }

      const fresh = [fcmEndpoint(), fcmEndpoint()];
      const responses = await Promise.all(
        fresh.map((endpoint) => subscribeEndpoint(user, endpoint)),
      );
      expect(responses.map(({ status }) => status)).toEqual([201, 201]);
      expect(await endpointsOf(user)).toEqual(
        [...existing.slice(1), ...fresh].sort(),
      );
    });

    it('VAPID kosong → 503 pushNotConfigured tanpa baris baru', async () => {
      vapidDetails.mockReturnValue(null);
      const user = await createUser(dataSource);
      const res = await subscribeEndpoint(user, fcmEndpoint());
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({
        errors: [{ code: 'pushNotConfigured' }],
      });
      expect(await endpointsOf(user)).toEqual([]);
    });
  });

  describe('DELETE /me/push-subscriptions', () => {
    it('menghapus milik sendiri, idempoten (204 lagi)', async () => {
      const user = await createUser(dataSource);
      const { endpoint } = await createPushSubscription(dataSource, {
        userId: user.id,
      });

      expect((await unsubscribe(user, { endpoint })).status).toBe(204);
      expect(await endpointsOf(user)).toEqual([]);
      expect((await unsubscribe(user, { endpoint })).status).toBe(204);
    });

    it('endpoint milik pengguna lain → 204 tanpa menghapus', async () => {
      const owner = await createUser(dataSource);
      const other = await createUser(dataSource);
      const { endpoint } = await createPushSubscription(dataSource, {
        userId: owner.id,
      });

      expect((await unsubscribe(other, { endpoint })).status).toBe(204);
      expect(await endpointsOf(owner)).toEqual([endpoint]);
    });

    it('tanpa endpoint → 400', async () => {
      const user = await createUser(dataSource);
      const res = await unsubscribe(user, {});
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ errors: [{ attr: 'endpoint' }] });
    });
  });

  describe('POST /me/notifications/test', () => {
    it('mengirim ke semua langganan pengguna: 2xx sent, 410 removed, 500/jaringan failed', async () => {
      const user = await createUser(dataSource);
      const other = await createUser(dataSource);
      const [ok, gone, broken, offline] = await Promise.all(
        [1, 2, 3, 4].map(() =>
          createPushSubscription(dataSource, { userId: user.id }),
        ),
      );
      const foreign = await createPushSubscription(dataSource, {
        userId: other.id,
      });
      const statusFor = new Map([
        [ok.endpoint, 201],
        [gone.endpoint, 410],
        [broken.endpoint, 500],
      ]);
      send.mockImplementation(({ endpoint }) => {
        const status = statusFor.get(endpoint);
        return status === undefined
          ? Promise.reject(new Error('socket hang up'))
          : Promise.resolve(status);
      });

      const res = await sendTest(user);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ data: { sent: 1, removed: 1, failed: 2 } });

      expect(await endpointsOf(user)).toEqual(
        [ok.endpoint, broken.endpoint, offline.endpoint].sort(),
      );
      expect(await endpointsOf(other)).toEqual([foreign.endpoint]);

      expect(send).toHaveBeenCalledTimes(4);
      const [subscription, payload, options] = send.mock.calls.find(
        ([{ endpoint }]) => endpoint === ok.endpoint,
      )!;
      expect(subscription).toEqual({
        endpoint: ok.endpoint,
        keys: { p256dh: ok.p256dh, auth: ok.auth },
      });
      expect(JSON.parse(payload) as unknown).toEqual({
        kind: 'test',
        title: expect.any(String) as unknown,
        body: expect.any(String) as unknown,
        url: '/',
        tag: 'test',
      });
      expect(options).toEqual({
        vapidDetails: VAPID,
        TTL: 6 * 60 * 60,
        urgency: 'normal',
        timeout: 10_000,
      });
    });

    it('404 → langganan dihapus', async () => {
      const user = await createUser(dataSource);
      await createPushSubscription(dataSource, { userId: user.id });
      send.mockResolvedValue(404);

      const res = await sendTest(user);
      expect(res.body).toEqual({ data: { sent: 0, removed: 1, failed: 0 } });
      expect(await endpointsOf(user)).toEqual([]);
    });

    it('410 untuk baris yang didaftarkan ulang selama pengiriman → baris tetap, failed', async () => {
      const user = await createUser(dataSource);
      const { endpoint } = await createPushSubscription(dataSource, {
        userId: user.id,
      });
      send.mockImplementation(async () => {
        await dataSource.query(
          `UPDATE "push_subscriptions" SET "auth" = $1 WHERE "endpoint" = $2`,
          ['c'.repeat(22), endpoint],
        );
        return 410;
      });

      const res = await sendTest(user);
      expect(res.body).toEqual({ data: { sent: 0, removed: 0, failed: 1 } });
      expect(await endpointsOf(user)).toEqual([endpoint]);
    });

    it('tanpa langganan → 409 noPushSubscription', async () => {
      const user = await createUser(dataSource);
      const res = await sendTest(user);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        type: 'conflictError',
        errors: [{ code: 'noPushSubscription' }],
      });
      expect(send).not.toHaveBeenCalled();
    });

    it('throttle per akun dan IP: tanpa token tetap 401 dan tidak dihitung; ke-10 lolos, ke-11 429 + Retry-After tanpa kirim; hitungan rute ekspor terpisah', async () => {
      const limit = app
        .get<ConfigService<EnvironmentVariables, true>>(ConfigService)
        .get('THROTTLE_AUTH_LIMIT', { infer: true });
      for (let attempt = 0; attempt <= limit; attempt += 1) {
        const res = await request(http).post('/api/v1/me/notifications/test');
        expect(res.status).toBe(401);
      }

      const user = await createUser(dataSource);
      await createPushSubscription(dataSource, { userId: user.id });
      for (let attempt = 1; attempt <= limit; attempt += 1) {
        expect((await sendTest(user)).status).toBe(200);
      }
      expect(send).toHaveBeenCalledTimes(limit);

      const blocked = await sendTest(user);
      expect(blocked.status).toBe(429);
      expect(blocked.body).toMatchObject({
        errors: [{ code: 'tooManyRequests' }],
      });
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect(send).toHaveBeenCalledTimes(limit);

      const exported = await request(http)
        .get('/api/v1/exports/transactions.csv')
        .set('Authorization', bearer(user));
      expect(exported.status).toBe(200);
    });

    it('VAPID kosong → 503 pushNotConfigured tanpa pengiriman', async () => {
      vapidDetails.mockReturnValue(null);
      const user = await createUser(dataSource);
      await createPushSubscription(dataSource, { userId: user.id });

      const res = await sendTest(user);
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({
        errors: [{ code: 'pushNotConfigured' }],
      });
      expect(send).not.toHaveBeenCalled();
    });
  });
});
