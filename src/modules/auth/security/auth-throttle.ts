import { Injectable, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { tooManyRequests } from '../auth.exceptions';

/**
 * `ThrottlerGuard` dengan error format proyek: 429 `tooManyRequests` (header `Retry-After` tetap dikirim).
 * Opsi (limit/ttl) berasal dari `ThrottlerModule.forRootAsync` di `AuthModule`.
 * Kunci hitungan = IP (`req.ip`, mengikuti `TRUST_PROXY`).
 */
@Injectable()
export class AuthThrottlerGuard extends ThrottlerGuard {
  protected throwThrottlingException(): Promise<void> {
    throw tooManyRequests();
  }
}

/**
 * Hitungan kedua per akun (`req.user.id` dari `JwtAuthGuard`), dengan limit/ttl yang sama.
 * Menutup brute force sandi dengan token curian dari banyak IP, yang lolos dari batas per-IP.
 * Fail-closed: tanpa `req.user` (guard JWT tidak terpasang lebih dulu) → error, bukan kunci umum.
 */
@Injectable()
export class AccountThrottlerGuard extends AuthThrottlerGuard {
  protected getTracker(req: Record<string, unknown>): Promise<string> {
    const userId = (req as unknown as Request).user?.id;
    if (!userId) {
      throw new Error(
        'AuthThrottle({ perAccount: true }) dipakai tanpa JwtAuthGuard (req.user kosong).',
      );
    }
    return Promise.resolve(`user:${userId}`);
  }
}

/**
 * Batasi rute/controller: `THROTTLE_AUTH_LIMIT` request per `THROTTLE_AUTH_TTL_SECONDS` per IP
 * (`req.ip`, mengikuti `TRUST_PROXY`). Hitungan terpisah per rute. Butuh `AuthModule` di aplikasi.
 *
 * `perAccount: true` menambah hitungan kedua per pengguna (rute ber-Bearer; `JwtAuthGuard` wajib
 * berjalan lebih dulu, mis. di level controller). Request ditolak bila salah satu batas terlewati.
 * Keduanya dipasang dalam satu `UseGuards` supaya urutan evaluasi pasti: IP, lalu akun.
 */
export const AuthThrottle = (
  options: { perAccount?: boolean } = {},
): MethodDecorator & ClassDecorator =>
  options.perAccount
    ? UseGuards(AuthThrottlerGuard, AccountThrottlerGuard)
    : UseGuards(AuthThrottlerGuard);
