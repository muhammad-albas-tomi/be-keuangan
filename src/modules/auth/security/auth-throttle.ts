import { Injectable, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { tooManyRequests } from '../auth.exceptions';

/**
 * `ThrottlerGuard` dengan error format proyek: 429 `tooManyRequests` (header `Retry-After` tetap dikirim).
 * Opsi (limit/ttl) berasal dari `ThrottlerModule.forRootAsync` di `AuthModule`.
 */
@Injectable()
export class AuthThrottlerGuard extends ThrottlerGuard {
  protected throwThrottlingException(): Promise<void> {
    throw tooManyRequests();
  }
}

/**
 * Batasi rute/controller: `THROTTLE_AUTH_LIMIT` request per `THROTTLE_AUTH_TTL_SECONDS` per IP
 * (`req.ip`, mengikuti `TRUST_PROXY`). Hitungan terpisah per rute. Butuh `AuthModule` di aplikasi.
 */
export const AuthThrottle = (): MethodDecorator & ClassDecorator =>
  UseGuards(AuthThrottlerGuard);
