import {
  applyDecorators,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { BaseSuccessResponse } from '../../common/bases/base.response';
import { REFRESH_TOKEN_COOKIE } from './auth.constants';
import { AuthService } from './auth.service';
import { LoginAuthDto } from './dto/login-auth.dto';
import { RegisterAuthDto } from './dto/register-auth.dto';
import { ResponseAuthSessionDto } from './dto/response-auth-session.dto';
import { AuthThrottle } from './security/auth-throttle';
import { OriginAllowlistGuard } from './security/origin-allowlist.guard';
import { SessionService } from './session/session.service';

type SessionResponse = BaseSuccessResponse<ResponseAuthSessionDto>;

const refreshCookieOf = (req: Request): unknown =>
  (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_TOKEN_COOKIE];

const SESSION_SCHEMA = {
  properties: { data: { $ref: getSchemaPath(ResponseAuthSessionDto) } },
};

/** Rute ber-cookie: wajib `Origin` di `CORS_ORIGINS` (CSRF), dokumentasi 403. */
const CookieRoute = () =>
  applyDecorators(
    UseGuards(OriginAllowlistGuard),
    ApiCookieAuth(REFRESH_TOKEN_COOKIE),
    ApiForbiddenResponse({ description: '`originNotAllowed`' }),
  );

@Controller('auth')
@ApiTags('Auth')
@ApiExtraModels(ResponseAuthSessionDto)
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly sessionService: SessionService,
  ) {}

  @Post('register')
  @AuthThrottle()
  @ApiOperation({
    summary: 'Daftar dengan email, username, dan sandi; set cookie refresh',
  })
  @ApiCreatedResponse({ schema: SESSION_SCHEMA })
  @ApiTooManyRequestsResponse({ description: '`tooManyRequests`' })
  async register(
    @Body() dto: RegisterAuthDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse> {
    const user = await this.authService.register(dto);
    return { data: await this.sessionService.issue(user, res) };
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @AuthThrottle()
  @ApiOperation({ summary: 'Masuk dengan email atau username + sandi' })
  @ApiOkResponse({ schema: SESSION_SCHEMA })
  @ApiUnauthorizedResponse({ description: '`invalidCredentials`' })
  @ApiTooManyRequestsResponse({ description: '`tooManyRequests`' })
  async login(
    @Body() dto: LoginAuthDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse> {
    const user = await this.authService.login(dto);
    return { data: await this.sessionService.issue(user, res) };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @CookieRoute()
  @ApiOperation({ summary: 'Rotasi refresh token (cookie) → sesi baru' })
  @ApiOkResponse({ schema: SESSION_SCHEMA })
  @ApiUnauthorizedResponse({
    description: '`refreshTokenInvalid` / `refreshTokenReused`',
  })
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse> {
    return {
      data: await this.sessionService.refresh(refreshCookieOf(req), res),
    };
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @CookieRoute()
  @ApiOperation({
    summary: 'Cabut sesi ini dan hapus cookie refresh (idempoten)',
  })
  @ApiNoContentResponse()
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.sessionService.revoke(refreshCookieOf(req));
    this.sessionService.clear(res);
  }
}
