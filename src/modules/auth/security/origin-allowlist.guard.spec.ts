import { ExecutionContext, HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnvironmentVariables } from '../../../config/env.validation';
import { OriginAllowlistGuard } from './origin-allowlist.guard';

const ALLOWED = ['https://app.example.com', 'http://localhost:3000'];

function contextWithOrigin(origin?: string): ExecutionContext {
  const request = { headers: origin === undefined ? {} : { origin } };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('OriginAllowlistGuard', () => {
  const config = {
    get: () => ALLOWED,
  } as unknown as ConfigService<EnvironmentVariables, true>;
  const guard = new OriginAllowlistGuard(config);

  it.each(ALLOWED)('mengizinkan origin terdaftar %p', (origin) => {
    expect(guard.canActivate(contextWithOrigin(origin))).toBe(true);
  });

  it.each([
    ['tanpa Origin', undefined],
    ['Origin "null"', 'null'],
    ['origin asing', 'https://evil.example'],
    ['beda skema', 'http://app.example.com'],
    ['beda port', 'http://localhost:3001'],
    ['trailing slash', 'https://app.example.com/'],
    ['subdomain penyerang', 'https://app.example.com.evil.example'],
  ])('%s → 403 originNotAllowed', (_label, origin) => {
    let thrown: unknown;
    try {
      guard.canActivate(contextWithOrigin(origin));
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(HttpException);
    expect((thrown as HttpException).getStatus()).toBe(403);
    expect((thrown as HttpException).getResponse()).toMatchObject({
      code: 'originNotAllowed',
      attr: null,
    });
  });
});
