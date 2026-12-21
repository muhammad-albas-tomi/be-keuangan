import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { CookieOptions, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { IsNull, Repository } from 'typeorm';
import { IAccessTokenClaims } from '../../../common/interfaces/jwt-payload.interface';
import { EnvironmentVariables } from '../../../config/env.validation';
import { ResponseUserDto } from '../../users/dto/response-user.dto';
import { User } from '../../users/entities/user.entity';
import {
  REFRESH_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE_PATH,
} from '../auth.constants';
import { refreshTokenInvalid, refreshTokenReused } from '../auth.exceptions';
import { ResponseAuthSessionDto } from '../dto/response-auth-session.dto';
import { RefreshToken } from '../entities/refresh-token.entity';
import {
  generateRefreshToken,
  hashRefreshToken,
  isWellFormedRefreshToken,
} from './refresh-token';

const DAY_MS = 86_400_000;
const USER_AGENT_MAX = 255;

type Rotation =
  | { status: 'rotated'; user: User; token: string }
  | { status: 'invalid' | 'reused' };

/**
 * Sesi D-18: access token JWT di body + refresh token opak di cookie HttpOnly,
 * dirotasi setiap refresh dengan deteksi pemakaian ulang per family (D-12).
 */
@Injectable()
export class SessionService {
  private readonly accessTtlSeconds: number;
  private readonly refreshTtlMs: number;
  private readonly cookieOptions: CookieOptions;

  constructor(
    @InjectRepository(RefreshToken)
    private readonly refreshTokens: Repository<RefreshToken>,
    private readonly jwtService: JwtService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.accessTtlSeconds = config.get('JWT_ACCESS_TTL_SECONDS', {
      infer: true,
    });
    this.refreshTtlMs =
      config.get('REFRESH_TOKEN_TTL_DAYS', { infer: true }) * DAY_MS;
    this.cookieOptions = {
      httpOnly: true,
      secure: config.get('AUTH_COOKIE_SECURE', { infer: true }),
      sameSite: 'strict',
      path: REFRESH_TOKEN_COOKIE_PATH,
    };
  }

  /** Sesi baru (family baru) untuk `user`: menyetel cookie refresh dan mengembalikan `AuthSessionDto`. */
  async issue(user: User, res: Response): Promise<ResponseAuthSessionDto> {
    const token = await this.storeToken(
      this.refreshTokens,
      user.id,
      randomUUID(),
      res,
    );
    return this.respond(user, token, res);
  }

  /** Menghapus cookie refresh (atribut sama, `Max-Age=0`). */
  clear(res: Response): void {
    res.cookie(REFRESH_TOKEN_COOKIE, '', { ...this.cookieOptions, maxAge: 0 });
  }

  /**
   * Rotasi: token lama dicabut, token baru di family yang sama. Gagal → cookie dihapus lalu
   * 401 `refreshTokenInvalid` (tidak ada/rusak/kedaluwarsa) atau `refreshTokenReused`
   * (token sudah dicabut dipakai lagi → seluruh family dicabut).
   */
  async refresh(
    rawToken: unknown,
    res: Response,
  ): Promise<ResponseAuthSessionDto> {
    const rotation: Rotation = isWellFormedRefreshToken(rawToken)
      ? await this.rotate(rawToken, res)
      : { status: 'invalid' };

    if (rotation.status === 'rotated') {
      return this.respond(rotation.user, rotation.token, res);
    }
    this.clear(res);
    throw rotation.status === 'reused'
      ? refreshTokenReused()
      : refreshTokenInvalid();
  }

  /** Logout: mencabut family milik token ini. Token tidak ada/rusak diabaikan (idempoten). */
  async revoke(rawToken: unknown): Promise<void> {
    if (!isWellFormedRefreshToken(rawToken)) return;
    const token = await this.refreshTokens.findOneBy({
      tokenHash: hashRefreshToken(rawToken),
    });
    if (token) await this.revokeFamily(this.refreshTokens, token.familyId);
  }

  private rotate(rawToken: string, res: Response): Promise<Rotation> {
    // Hasil dikembalikan (bukan dilempar) agar pencabutan family saat reuse tetap ter-commit.
    return this.refreshTokens.manager.transaction(
      async (manager): Promise<Rotation> => {
        const repository = manager.getRepository(RefreshToken);
        const current = await repository.findOne({
          where: { tokenHash: hashRefreshToken(rawToken) },
          relations: { user: true },
        });

        if (!current?.user) return { status: 'invalid' };
        if (current.revokedAt) {
          await this.revokeFamily(repository, current.familyId);
          return { status: 'reused' };
        }
        if (current.expiresAt.getTime() <= Date.now()) {
          return { status: 'invalid' };
        }

        // Bersyarat `revokedAt IS NULL`: dua refresh serentak dengan token yang sama → yang kalah
        // tidak mengubah baris (menunggu kunci baris yang menang) dan diperlakukan sebagai reuse.
        const { affected } = await repository.update(
          { id: current.id, revokedAt: IsNull() },
          { revokedAt: new Date() },
        );
        if (!affected) {
          await this.revokeFamily(repository, current.familyId);
          return { status: 'reused' };
        }

        const token = await this.storeToken(
          repository,
          current.userId,
          current.familyId,
          res,
        );
        return { status: 'rotated', user: current.user, token };
      },
    );
  }

  private async revokeFamily(
    repository: Repository<RefreshToken>,
    familyId: string,
  ): Promise<void> {
    await repository.update(
      { familyId, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }

  private async storeToken(
    repository: Repository<RefreshToken>,
    userId: string,
    familyId: string,
    res: Response,
  ): Promise<string> {
    const token = generateRefreshToken();
    await repository.insert({
      userId,
      familyId,
      tokenHash: hashRefreshToken(token),
      expiresAt: new Date(Date.now() + this.refreshTtlMs),
      userAgent:
        res.req.headers['user-agent']?.slice(0, USER_AGENT_MAX) ?? null,
    });
    return token;
  }

  private async respond(
    user: User,
    refreshToken: string,
    res: Response,
  ): Promise<ResponseAuthSessionDto> {
    res.cookie(REFRESH_TOKEN_COOKIE, refreshToken, {
      ...this.cookieOptions,
      maxAge: this.refreshTtlMs,
    });
    const claims: IAccessTokenClaims = { sub: user.id, email: user.email };

    return {
      accessToken: await this.jwtService.signAsync(claims),
      expiresIn: this.accessTtlSeconds,
      user: plainToInstance(ResponseUserDto, user, {
        excludeExtraneousValues: true,
      }),
    };
  }
}
