import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { seconds, ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EnvironmentVariables } from '../../config/env.validation';
import { CategoriesModule } from '../categories/categories.module';
import { User } from '../users/entities/user.entity';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { RefreshToken } from './entities/refresh-token.entity';
import { PasswordService } from './password/password.service';
import { UserProvisioningService } from './provisioning/user-provisioning.service';
import { SessionService } from './session/session.service';

/**
 * Register (provisioning: user + kategori bawaan dalam satu transaksi), login, refresh (rotasi), logout. `ThrottlerModule` (global) didaftarkan di sini,
 * bukan `APP_GUARD`: throttle hanya aktif pada rute ber-`@AuthThrottle()`.
 * Diekspor untuk modul lain: `SessionService` (issue/clear), `PasswordService` (reauth `DELETE /me`),
 * `UserProvisioningService` (user + kategori bawaan dalam satu transaksi);
 * `OriginAllowlistGuard` dan `AuthThrottle()` dipakai langsung lewat import.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([User, RefreshToken]),
    CategoriesModule,
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => ({
        throttlers: [
          {
            // Tanpa `name` (= 'default'): header standar `Retry-After` / `X-RateLimit-*` tanpa sufiks.
            limit: config.get('THROTTLE_AUTH_LIMIT', { infer: true }),
            ttl: seconds(
              config.get('THROTTLE_AUTH_TTL_SECONDS', { infer: true }),
            ),
          },
        ],
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    SessionService,
    PasswordService,
    UserProvisioningService,
  ],
  exports: [SessionService, PasswordService, UserProvisioningService],
})
export class AuthModule {}
