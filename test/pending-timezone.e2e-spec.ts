import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DailySnapshot } from 'src/modules/daily-limit/entities/daily-snapshot.entity';
import { SyncModule } from 'src/modules/sync/sync.module';
import { User } from 'src/modules/users/entities/user.entity';
import { UsersModule } from 'src/modules/users/users.module';
import {
  PENDING_TIMEZONE_PAGE_SIZE,
  UsersService,
} from 'src/modules/users/users.service';
import { toLocalDate } from 'src/shared/budget-engine/budget-engine';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, DeepPartial, Repository } from 'typeorm';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';
import { createTransaction, createUser } from './utils/factories';
import { createDailySnapshot } from './utils/sprint3-factories';

interface PendingTimezoneBody {
  timezone: string;
  effectiveOn: string;
}

interface MeBody {
  timezone: string;
  name: string;
  periodStartDay: number;
  pendingTimezone: PendingTimezoneBody | null;
}

const ANY_STRING: unknown = expect.any(String);

/** Besok menurut `timeZone` pada instan `at` (label tanggal + 1, aritmetika UTC). */
function tomorrowIn(timeZone: string, at: Date): string {
  const today = toLocalDate({ instant: at.toISOString(), timeZone });
  const [y, m, d] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

describe('Zona waktu tertunda D-06 (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;
  let ds: DataSource;
  let users: Repository<User>;
  let service: UsersService;

  beforeAll(async () => {
    app = await createTestApp({ imports: [UsersModule, SyncModule] });
    http = app.getHttpServer();
    ds = app.get(DataSource);
    users = ds.getRepository(User);
    service = app.get(UsersService);
  });

  afterAll(async () => {
    await app.close();
  });

  const bearer = (user: User) => `Bearer ${signAccessToken(user)}`;
  const patchMe = (user: User, body: object) =>
    request(http)
      .patch('/api/v1/me')
      .set('Authorization', bearer(user))
      .send(body);
  const getMe = async (user: User): Promise<MeBody> => {
    const res = await request(http)
      .get('/api/v1/me')
      .set('Authorization', bearer(user))
      .expect(200);
    return (res.body as { data: MeBody }).data;
  };
  const pullOccurredAt = async (user: User): Promise<string[]> => {
    const res = await request(http)
      .get('/api/v1/sync/transactions')
      .set('Authorization', bearer(user))
      .expect(200);
    return (res.body as { data: { occurredAt: string }[] }).data.map(
      (row) => row.occurredAt,
    );
  };
  const withPending = (
    timezone: string,
    pendingTimezone: string,
    pendingTimezoneEffectiveOn: string,
    overrides: DeepPartial<User> = {},
  ) =>
    createUser(ds, {
      timezone,
      pendingTimezone,
      pendingTimezoneEffectiveOn,
      ...overrides,
    });
  const stored = (user: User) => users.findOneByOrFail({ id: user.id });

  describe('PATCH /me { timezone }', () => {
    it('zona berbeda → pending dengan effectiveOn = besok menurut zona SAAT INI; timezone tetap', async () => {
      // Selisih 25 jam: label tanggal kedua zona selalu berbeda, jadi zona yang dipakai terlihat.
      const user = await createUser(ds, { timezone: 'Pacific/Kiritimati' });

      const before = new Date();
      const res = await patchMe(user, { timezone: 'Pacific/Pago_Pago' });
      const after = new Date();

      expect(res.status).toBe(200);
      const data = (res.body as { data: MeBody }).data;
      expect(data.timezone).toBe('Pacific/Kiritimati');
      expect(data.pendingTimezone?.timezone).toBe('Pacific/Pago_Pago');
      expect([
        tomorrowIn('Pacific/Kiritimati', before),
        tomorrowIn('Pacific/Kiritimati', after),
      ]).toContain(data.pendingTimezone?.effectiveOn);
      expect(data.pendingTimezone?.effectiveOn).not.toBe(
        tomorrowIn('Pacific/Pago_Pago', before),
      );

      expect(await getMe(user)).toMatchObject({
        timezone: 'Pacific/Kiritimati',
        pendingTimezone: data.pendingTimezone,
      });
      expect(await stored(user)).toMatchObject({
        timezone: 'Pacific/Kiritimati',
        pendingTimezone: 'Pacific/Pago_Pago',
        pendingTimezoneEffectiveOn: data.pendingTimezone?.effectiveOn,
      });
    });

    it('pending baru menimpa pending lama (zona dan effectiveOn)', async () => {
      const user = await withPending(
        'Asia/Jakarta',
        'Europe/London',
        '2026-01-01',
      );

      const before = new Date();
      const res = await patchMe(user, { timezone: 'Asia/Tokyo' });
      const after = new Date();

      expect(res.status).toBe(200);
      const { pendingTimezone, timezone } = (res.body as { data: MeBody }).data;
      expect(timezone).toBe('Asia/Jakarta');
      expect(pendingTimezone?.timezone).toBe('Asia/Tokyo');
      expect([
        tomorrowIn('Asia/Jakarta', before),
        tomorrowIn('Asia/Jakarta', after),
      ]).toContain(pendingTimezone?.effectiveOn);
    });

    it('zona yang sudah tertunda dikirim ulang → tidak berubah (effectiveOn awal dipertahankan)', async () => {
      const user = await withPending(
        'Asia/Jakarta',
        'America/New_York',
        '2026-01-01',
      );

      const res = await patchMe(user, { timezone: 'America/New_York' });

      expect(res.status).toBe(200);
      expect((res.body as { data: MeBody }).data.pendingTimezone).toEqual({
        timezone: 'America/New_York',
        effectiveOn: '2026-01-01',
      });
      await expect(stored(user)).resolves.toEqual(user);
    });

    it('kembali ke zona efektif → pending dihapus, timezone tetap', async () => {
      const user = await withPending(
        'Asia/Jakarta',
        'America/New_York',
        '2027-01-02',
      );

      const res = await patchMe(user, { timezone: 'Asia/Jakarta' });

      expect(res.status).toBe(200);
      expect((res.body as { data: MeBody }).data).toMatchObject({
        timezone: 'Asia/Jakarta',
        pendingTimezone: null,
      });
      expect(await getMe(user)).toMatchObject({ pendingTimezone: null });
      expect(await stored(user)).toMatchObject({
        timezone: 'Asia/Jakarta',
        pendingTimezone: null,
        pendingTimezoneEffectiveOn: null,
      });
    });

    it.each(['Mars/Olympus_Mons', '+07:00', ''])(
      'zona tidak valid %j → 400 isTimeZone, pending lama utuh',
      async (timezone) => {
        const user = await withPending(
          'Asia/Jakarta',
          'America/New_York',
          '2027-01-02',
        );

        const res = await patchMe(user, { timezone });

        expect(res.status).toBe(400);
        expect(res.body).toEqual({
          type: 'validationError',
          errors: [
            { code: 'isTimeZone', attr: 'timezone', detail: ANY_STRING },
          ],
          timestamp: ANY_STRING,
        });
        await expect(stored(user)).resolves.toEqual(user);
      },
    );

    it('dikirim bersama field lain: name dan periodStartDay langsung berlaku, timezone tertunda', async () => {
      const user = await createUser(ds);

      const res = await patchMe(user, {
        name: 'Budi',
        periodStartDay: 25,
        timezone: 'Asia/Makassar',
      });

      expect(res.status).toBe(200);
      expect((res.body as { data: MeBody }).data).toMatchObject({
        name: 'Budi',
        periodStartDay: 25,
        timezone: 'Asia/Jakarta',
        pendingTimezone: { timezone: 'Asia/Makassar' },
      });
    });

    it('pending tidak mengubah offset occurredAt di sinkron; setelah diterapkan offset ikut zona baru', async () => {
      const user = await createUser(ds);
      await createTransaction(ds, user.id, {
        occurredOn: '2026-12-21',
        occurredAt: new Date('2026-12-21T05:00:00.000Z'),
      });

      await patchMe(user, { timezone: 'America/New_York' }).expect(200);
      expect(await pullOccurredAt(user)).toEqual([
        '2026-12-21T12:00:00.000+07:00',
      ]);

      const { pendingTimezone } = await getMe(user);
      // Jauh setelah effectiveOn di kedua zona.
      await service.applyPendingTimezones(
        new Date(`${pendingTimezone?.effectiveOn}T23:00:00Z`),
      );
      expect((await getMe(user)).timezone).toBe('America/New_York');
      expect(await pullOccurredAt(user)).toEqual([
        '2026-12-21T00:00:00.000-05:00',
      ]);
    });

    it('hanya mengubah pending pemilik token', async () => {
      const user = await createUser(ds);
      const other = await withPending(
        'Asia/Jakarta',
        'Asia/Tokyo',
        '2027-01-02',
      );

      await patchMe(user, { timezone: 'Europe/Paris' }).expect(200);

      await expect(stored(other)).resolves.toEqual(other);
    });
  });

  describe('UsersService.applyPendingTimezones', () => {
    // Satu DB per file: pending dari tes lain tidak boleh ikut dihitung.
    beforeEach(async () => {
      await users
        .createQueryBuilder()
        .update()
        .set({ pendingTimezone: null, pendingTimezoneEffectiveOn: null })
        .execute();
    });

    const expectPending = async (user: User, timezone: string) =>
      expect(await stored(user)).toMatchObject({
        timezone,
        pendingTimezone: user.pendingTimezone,
        pendingTimezoneEffectiveOn: user.pendingTimezoneEffectiveOn,
      });

    it.each<[string, string, string[], string]>([
      // Zona baru di belakang: menunggu tanggal New York.
      [
        'Asia/Jakarta',
        'America/New_York',
        [
          '2027-01-01T16:59:59Z', // keduanya 2027-01-01
          '2027-01-01T17:00:00Z', // Jakarta 2027-01-02, New York 2027-01-01
          '2027-01-02T04:59:59Z', // New York 2027-01-01 23:59
        ],
        '2027-01-02T05:00:00Z', // New York 2027-01-02 00:00
      ],
      // Zona lama di belakang: menunggu tanggal zona lama.
      [
        'America/New_York',
        'Asia/Jakarta',
        [
          '2027-01-01T17:00:00Z', // Jakarta 2027-01-02, New York 2027-01-01
          '2027-01-02T04:59:59Z',
        ],
        '2027-01-02T05:00:00Z',
      ],
    ])(
      '%s → %s: belum berlaku sebelum kedua tanggal ≥ effectiveOn, berlaku sesudahnya, idempoten',
      async (from, to, tooEarly, due) => {
        const user = await withPending(from, to, '2027-01-02');

        for (const now of tooEarly) {
          await expect(
            service.applyPendingTimezones(new Date(now)),
          ).resolves.toEqual({ applied: 0, failed: 0 });
          await expectPending(user, from);
        }

        await expect(
          service.applyPendingTimezones(new Date(due)),
        ).resolves.toEqual({ applied: 1, failed: 0 });
        const applied = await stored(user);
        expect(applied).toMatchObject({
          timezone: to,
          pendingTimezone: null,
          pendingTimezoneEffectiveOn: null,
        });

        // Jalan kedua (tick ulang/telat): tidak ada kandidat, baris tidak disentuh.
        await expect(
          service.applyPendingTimezones(new Date(due)),
        ).resolves.toEqual({ applied: 0, failed: 0 });
        await expect(stored(user)).resolves.toEqual(applied);
      },
    );

    it('pengguna lain tak terpengaruh (tanpa pending, pending belum jatuh tempo)', async () => {
      const due = await withPending('Asia/Jakarta', 'Asia/Tokyo', '2027-01-02');
      const plain = await createUser(ds, { timezone: 'Europe/Paris' });
      const later = await withPending(
        'Asia/Jakarta',
        'Asia/Tokyo',
        '2027-01-03',
      );

      await expect(
        service.applyPendingTimezones(new Date('2027-01-02T03:00:00Z')),
      ).resolves.toEqual({ applied: 1, failed: 0 });

      expect((await stored(due)).timezone).toBe('Asia/Tokyo');
      await expect(stored(plain)).resolves.toEqual(plain);
      await expect(stored(later)).resolves.toEqual(later);
    });

    it('kegagalan satu pengguna dicatat dan tidak menghentikan yang lain', async () => {
      const errorLog = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        // Kolom DB tidak memvalidasi IANA: zona rusak membuat konversi tanggal melempar.
        const broken = await withPending(
          'Asia/Jakarta',
          'Mars/Olympus_Mons',
          '2027-01-02',
        );
        const healthy = await withPending(
          'Asia/Jakarta',
          'Asia/Tokyo',
          '2027-01-02',
        );

        await expect(
          service.applyPendingTimezones(new Date('2027-01-02T03:00:00Z')),
        ).resolves.toEqual({ applied: 1, failed: 1 });

        await expect(stored(broken)).resolves.toEqual(broken);
        expect((await stored(healthy)).timezone).toBe('Asia/Tokyo');
        expect(errorLog).toHaveBeenCalledWith(
          expect.stringContaining(broken.id),
          expect.anything(),
        );
      } finally {
        errorLog.mockRestore();
      }
    });

    it('kandidat dibaca berhalaman: semua yang jatuh tempo diterapkan, yang belum dilewati', async () => {
      const total = PENDING_TIMEZONE_PAGE_SIZE * 2 + 10;
      const rows = Array.from({ length: total }, (_, index) => {
        const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
        return {
          email: `bulk_${suffix}@example.test`,
          username: `bulk_${suffix}`,
          passwordHash: '!unusable',
          name: `Massal ${suffix}`,
          timezone: 'Asia/Jakarta',
          pendingTimezone: 'America/New_York',
          // Tiap baris ketiga belum jatuh tempo di New York, tetapi lolos saringan SQL.
          pendingTimezoneEffectiveOn:
            index % 3 === 0 ? '2027-01-03' : '2027-01-02',
        };
      });
      await users.insert(rows);
      const notYet = rows.filter(
        (row) => row.pendingTimezoneEffectiveOn === '2027-01-03',
      ).length;

      // New York 2027-01-02 07:00, Jakarta 2027-01-02 19:00.
      await expect(
        service.applyPendingTimezones(new Date('2027-01-02T12:00:00Z')),
      ).resolves.toEqual({ applied: total - notYet, failed: 0 });

      const remaining = await users.countBy({
        pendingTimezone: 'America/New_York',
      });
      expect(remaining).toBe(notYet);
    });

    it('snapshot harian tidak dibaca maupun ditulis', async () => {
      const user = await withPending(
        'Asia/Jakarta',
        'America/New_York',
        '2027-01-02',
      );
      const snapshot = await createDailySnapshot(ds, {
        userId: user.id,
        date: '2027-01-01',
      });

      // Kunci ACCESS EXCLUSIVE: SELECT/INSERT/UPDATE apa pun pada daily_snapshots akan tertahan.
      const runner = ds.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      try {
        await runner.query(
          'LOCK TABLE daily_snapshots IN ACCESS EXCLUSIVE MODE',
        );
        const outcome = await Promise.race([
          service.applyPendingTimezones(new Date('2027-01-02T05:00:00Z')),
          sleep(3_000).then(() => 'tertahan kunci daily_snapshots'),
        ]);
        expect(outcome).toEqual({ applied: 1, failed: 0 });
      } finally {
        await runner.rollbackTransaction();
        await runner.release();
      }

      expect((await stored(user)).timezone).toBe('America/New_York');
      await expect(
        ds.getRepository(DailySnapshot).findOneByOrFail({ id: snapshot.id }),
      ).resolves.toEqual(snapshot);
    });
  });
});
