import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import { EnvironmentVariables } from '../../../config/env.validation';
import { originNotAllowed } from '../auth.exceptions';

/**
 * Lapisan CSRF untuk rute yang diautentikasi cookie (`/auth/refresh`, `/auth/logout`):
 * header `Origin` wajib ada dan persis salah satu `CORS_ORIGINS`. Selain itu → 403 `originNotAllowed`.
 */
@Injectable()
export class OriginAllowlistGuard implements CanActivate {
  private readonly allowedOrigins: ReadonlySet<string>;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.allowedOrigins = new Set(config.get('CORS_ORIGINS', { infer: true }));
  }

  canActivate(context: ExecutionContext): boolean {
    const { origin } = context.switchToHttp().getRequest<Request>().headers;
    if (origin && this.allowedOrigins.has(origin)) return true;
    throw originNotAllowed();
  }
}
