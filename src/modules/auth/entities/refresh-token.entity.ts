import { Column, Entity, Index, Unique } from 'typeorm';
import { UserOwnedEntity } from '../../../common/bases/user-owned.entity';

export const REFRESH_TOKENS_TOKEN_HASH_UNIQUE = 'UQ_refresh_tokens_tokenHash';

/**
 * Refresh token opak (D-12, D-18). Token mentah hanya ada di cookie klien; DB menyimpan `sha256`.
 * Satu `familyId` = satu sesi login; setiap refresh merotasi token di dalam family yang sama.
 * Dihapus otomatis bersama pengguna (`ON DELETE CASCADE` dari `UserOwnedEntity`).
 */
@Entity('refresh_tokens')
@Unique(REFRESH_TOKENS_TOKEN_HASH_UNIQUE, ['tokenHash'])
export class RefreshToken extends UserOwnedEntity {
  /** sha256 (hex) dari token opak 32 byte base64url. */
  @Column({ type: 'char', length: 64 })
  tokenHash: string;

  @Index('IDX_refresh_tokens_familyId')
  @Column('uuid')
  familyId: string;

  @Column({ type: 'timestamp with time zone' })
  expiresAt: Date;

  /** Terisi saat dirotasi, logout, atau family dicabut. Dipakai ulang → `refreshTokenReused`. */
  @Column({ type: 'timestamp with time zone', nullable: true })
  revokedAt: Date | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  userAgent: string | null;
}
