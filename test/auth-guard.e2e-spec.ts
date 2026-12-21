import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import { IsString, MaxLength } from 'class-validator';
import { Request } from 'express';
import { IJwtPayload } from 'src/common/interfaces/jwt-payload.interface';
import { CurrentUser } from 'src/modules/auth/decorators/current-user.decorator';
import { JwtAuthGuard } from 'src/modules/auth/guards/jwt-auth.guard';
import request from 'supertest';
import { App } from 'supertest/types';
import { createTestApp } from './utils/app';
import { signAccessToken } from './utils/auth';

class ProbeBodyDto {
  @IsString()
  @MaxLength(50)
  name: string;
}

@Controller('guard-probe')
class GuardProbeController {
  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: IJwtPayload) {
    return { data: user };
  }

  @Get('me/id')
  @UseGuards(JwtAuthGuard)
  myId(@CurrentUser('id') userId: string) {
    return { data: userId };
  }

  @Get('unguarded')
  unguarded(@CurrentUser() user: IJwtPayload) {
    return { data: user };
  }

  @Post('echo')
  echo(@Body() body: ProbeBodyDto) {
    return { data: body };
  }

  @Get('cookies')
  cookies(@Req() req: Request) {
    return { data: req.cookies as Record<string, string> };
  }
}

interface ErrorBody {
  type: string;
  errors: { code: string; detail: string; attr: string | null }[];
}

const USER: IJwtPayload = {
  id: '3f0c2a1e-8b7d-4c5e-9f6a-1b2c3d4e5f60',
  email: 'budi@example.com',
};
const ALLOWED_ORIGIN = 'http://localhost:3000';
const ANY_STRING: unknown = expect.any(String);

describe('Fondasi HTTP: JwtAuthGuard, whitelist, CORS, cookie (e2e)', () => {
  let app: NestExpressApplication;
  let http: App;

  beforeAll(async () => {
    app = await createTestApp({ controllers: [GuardProbeController] });
    http = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
  });

  const expectUnauthorized = (body: unknown, code: string) => {
    const { type, errors } = body as ErrorBody;
    expect(type).toBe('clientError');
    expect(errors).toEqual([{ code, detail: ANY_STRING, attr: null }]);
  };

  describe('401 notAuthenticated', () => {
    it('tanpa header Authorization', async () => {
      const res = await request(http).get('/api/v1/guard-probe/me');
      expect(res.status).toBe(401);
      expectUnauthorized(res.body, 'notAuthenticated');
    });

    it.each(['Basic dXNlcjpwYXNz', 'Bearer', 'Bearer    '])(
      'skema bukan Bearer atau token kosong: %p',
      async (header) => {
        const res = await request(http)
          .get('/api/v1/guard-probe/me')
          .set('Authorization', header);
        expect(res.status).toBe(401);
        expectUnauthorized(res.body, 'notAuthenticated');
      },
    );
  });

  describe('401 tokenInvalid', () => {
    const forge = (payload: object, secret: string) =>
      new JwtService().sign(payload, { secret, algorithm: 'HS256' });

    it.each<[string, () => string]>([
      ['bukan JWT', () => 'bukan-jwt'],
      [
        'tanda tangan dengan secret lain',
        () => signAccessToken(USER, { secret: 'x'.repeat(48) }),
      ],
      ['kedaluwarsa', () => signAccessToken(USER, { expiresIn: -10 })],
      [
        'alg none (tanpa tanda tangan)',
        () => {
          const b64 = (o: object) =>
            Buffer.from(JSON.stringify(o)).toString('base64url');
          return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: USER.id, email: USER.email })}.`;
        },
      ],
      [
        'klaim sub tidak ada',
        () => forge({ email: USER.email }, process.env.JWT_ACCESS_SECRET ?? ''),
      ],
      [
        'klaim email tidak ada',
        () => forge({ sub: USER.id }, process.env.JWT_ACCESS_SECRET ?? ''),
      ],
    ])('%s', async (_label, makeToken) => {
      const res = await request(http)
        .get('/api/v1/guard-probe/me')
        .set('Authorization', `Bearer ${makeToken()}`);
      expect(res.status).toBe(401);
      expectUnauthorized(res.body, 'tokenInvalid');
    });
  });

  describe('token valid', () => {
    it('req.user = { id, email } tanpa klaim JWT lain', async () => {
      const res = await request(http)
        .get('/api/v1/guard-probe/me')
        .set('Authorization', `Bearer ${signAccessToken(USER)}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ data: USER });
    });

    it('skema Bearer tidak peka huruf besar/kecil; @CurrentUser("id")', async () => {
      const res = await request(http)
        .get('/api/v1/guard-probe/me/id')
        .set('Authorization', `bearer ${signAccessToken(USER)}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ data: USER.id });
    });

    it('@CurrentUser tanpa guard gagal tertutup (500), bukan user kosong', async () => {
      const res = await request(http).get('/api/v1/guard-probe/unguarded');
      expect(res.status).toBe(500);
      expect((res.body as ErrorBody).type).toBe('serverError');
    });
  });

  describe('validasi body (whitelist)', () => {
    it('properti tak dikenal → 400 whitelistValidation', async () => {
      const res = await request(http)
        .post('/api/v1/guard-probe/echo')
        .send({ name: 'Budi', isAdmin: true });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        type: 'validationError',
        errors: [
          {
            code: 'whitelistValidation',
            detail: ANY_STRING,
            attr: 'isAdmin',
          },
        ],
        timestamp: ANY_STRING,
      });
    });

    it('error constraint tetap berbentuk {code, detail, attr}', async () => {
      const res = await request(http)
        .post('/api/v1/guard-probe/echo')
        .send({ name: 'x'.repeat(51) });
      expect(res.status).toBe(400);
      expect((res.body as ErrorBody).errors).toEqual([
        { code: 'maxLength', detail: ANY_STRING, attr: 'name' },
      ]);
    });

    it('body valid diteruskan', async () => {
      const res = await request(http)
        .post('/api/v1/guard-probe/echo')
        .send({ name: 'Budi' });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ data: { name: 'Budi' } });
    });
  });

  describe('CORS allowlist + credentials', () => {
    it('origin di CORS_ORIGINS diizinkan dengan credentials', async () => {
      const res = await request(http)
        .options('/api/v1/guard-probe/me')
        .set('Origin', ALLOWED_ORIGIN)
        .set('Access-Control-Request-Method', 'GET');
      expect(res.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
      expect(res.headers['access-control-allow-credentials']).toBe('true');
    });

    it('origin asing tidak mendapat Access-Control-Allow-Origin', async () => {
      const res = await request(http)
        .options('/api/v1/guard-probe/me')
        .set('Origin', 'https://evil.example')
        .set('Access-Control-Request-Method', 'GET');
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  it('cookie-parser mengisi req.cookies', async () => {
    const res = await request(http)
      .get('/api/v1/guard-probe/cookies')
      .set('Cookie', 'refresh_token=abc123; other=1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { refresh_token: 'abc123', other: '1' } });
  });
});
