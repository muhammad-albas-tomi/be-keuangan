import { HttpException, HttpStatus } from '@nestjs/common';
import { BaseExceptionResponse } from '../../common/bases/base.response';
import { UnauthorizedException } from '../../common/bases/exceptions/templates/unauthorized.exception';

/** Kode error auth (katalog §2.5). FE memetakan pesan dari `code`, bukan `detail`. */

/** Satu pesan untuk identifier tak dikenal maupun sandi salah: tidak membocorkan akun mana yang ada. */
export const invalidCredentials = (): UnauthorizedException =>
  new UnauthorizedException(
    'invalidCredentials',
    'Email/username or password is incorrect.',
  );

export const refreshTokenInvalid = (): UnauthorizedException =>
  new UnauthorizedException(
    'refreshTokenInvalid',
    'Refresh token is missing, invalid, or expired.',
  );

export const refreshTokenReused = (): UnauthorizedException =>
  new UnauthorizedException(
    'refreshTokenReused',
    'Refresh token was already used; the session has been revoked.',
  );

export const originNotAllowed = (): HttpException =>
  new HttpException(
    new BaseExceptionResponse(
      'originNotAllowed',
      'Request origin is not allowed.',
    ),
    HttpStatus.FORBIDDEN,
  );

export const tooManyRequests = (): HttpException =>
  new HttpException(
    new BaseExceptionResponse(
      'tooManyRequests',
      'Too many requests. Please try again later.',
    ),
    HttpStatus.TOO_MANY_REQUESTS,
  );

export const emailTaken = (): BaseExceptionResponse =>
  new BaseExceptionResponse(
    'emailTaken',
    'Email is already registered.',
    'email',
  );

export const usernameTaken = (): BaseExceptionResponse =>
  new BaseExceptionResponse(
    'usernameTaken',
    'Username is already taken.',
    'username',
  );

/** 409 `conflictError` dengan satu atau lebih error (mis. email dan username sama-sama bentrok). */
export const conflict = (errors: BaseExceptionResponse[]): HttpException =>
  new HttpException(errors, HttpStatus.CONFLICT);
