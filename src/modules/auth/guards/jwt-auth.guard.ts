import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { UnauthorizedException } from '../../../common/bases/exceptions/templates/unauthorized.exception';
import { IAccessTokenClaims } from '../../../common/interfaces/jwt-payload.interface';

const BEARER_PATTERN = /^Bearer\s+(\S+)\s*$/i;

/**
 * Memverifikasi `Authorization: Bearer <accessToken>` dan mengisi `req.user = { id, email }`.
 * - Header tidak ada / bukan skema Bearer → 401 `notAuthenticated`.
 * - Token rusak, tanda tangan salah, kedaluwarsa, atau klaim tidak lengkap → 401 `tokenInvalid`.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwtService: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const token = BEARER_PATTERN.exec(request.headers.authorization ?? '')?.[1];

    if (!token) {
      throw new UnauthorizedException(
        'notAuthenticated',
        'Authentication credentials not provided.',
      );
    }

    let claims: Partial<IAccessTokenClaims>;
    try {
      claims = await this.jwtService.verifyAsync<IAccessTokenClaims>(token);
    } catch {
      throw this.tokenInvalid();
    }

    if (
      typeof claims.sub !== 'string' ||
      claims.sub === '' ||
      typeof claims.email !== 'string'
    ) {
      throw this.tokenInvalid();
    }

    request.user = { id: claims.sub, email: claims.email };
    return true;
  }

  private tokenInvalid(): UnauthorizedException {
    return new UnauthorizedException(
      'tokenInvalid',
      'Access token is invalid or expired.',
    );
  }
}
