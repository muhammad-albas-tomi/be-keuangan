import { UserOwnedEntity } from 'src/common/bases/user-owned.entity';
import { Column, Entity, Index } from 'typeorm';

export const PUSH_ENDPOINT_MAX_LENGTH = 2048;
export const PUSH_P256DH_MAX_LENGTH = 255;
export const PUSH_AUTH_MAX_LENGTH = 64;
export const PUSH_USER_AGENT_MAX_LENGTH = 255;

/**
 * `endpoint` unik GLOBAL (lintas pengguna, kontrak S4 §2): satu peramban = satu akun aktif.
 * Target `ON CONFLICT ("endpoint")` saat endpoint didaftarkan ulang/berpindah pemilik.
 */
export const PUSH_SUBSCRIPTIONS_ENDPOINT_UNIQUE =
  'UQ_push_subscriptions_endpoint';

/**
 * Langganan Web Push satu perangkat (F10-2, kontrak S4 §2, §9). Indeks `(userId)` berasal dari
 * `UserOwnedEntity`. Dihapus permanen (`DELETE`), bukan soft delete: saat pengguna mencabut,
 * layanan push membalas 404/410, atau melebihi 10 langganan per pengguna.
 */
@Entity('push_subscriptions')
@Index(PUSH_SUBSCRIPTIONS_ENDPOINT_UNIQUE, ['endpoint'], { unique: true })
export class PushSubscription extends UserOwnedEntity {
  /** URL layanan push (https, host diizinkan; divalidasi aplikasi, cegah SSRF). */
  @Column({ type: 'varchar', length: PUSH_ENDPOINT_MAX_LENGTH })
  endpoint: string;

  /** Kunci publik ECDH klien, base64url. */
  @Column({ type: 'varchar', length: PUSH_P256DH_MAX_LENGTH })
  p256dh: string;

  /** Rahasia autentikasi klien, base64url. */
  @Column({ type: 'varchar', length: PUSH_AUTH_MAX_LENGTH })
  auth: string;

  /** Hanya untuk tampilan/debug. */
  @Column({
    type: 'varchar',
    length: PUSH_USER_AGENT_MAX_LENGTH,
    nullable: true,
  })
  userAgent: string | null;
}
