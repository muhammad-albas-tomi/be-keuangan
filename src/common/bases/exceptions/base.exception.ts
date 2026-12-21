import {
  type ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { QueryFailedError } from 'typeorm';
import { BaseErrorResponse, BaseExceptionResponse } from '../base.response';
import { SentryExceptionCaptured } from '@sentry/nestjs';
import { UnauthorizedException } from './templates/unauthorized.exception';

function toCamelCase(str: string): string {
  if (typeof str !== 'string') {
    str = '';
  }

  // Remove leading/trailing whitespace and convert to lowercase
  str = str.trim().toLowerCase();

  // Replace any space followed by a letter with the uppercase version of the letter
  return str.replace(/\s+(.)/g, (match, group1) => group1.toUpperCase());
}

/**
 * Normalisasi body 400 menjadi daftar error datar:
 * - array (template `BadRequestException([...])`) dipakai apa adanya;
 * - `{ message: [...] }` (BadRequestException bawaan Nest) → `message`;
 * - selain itu dibungkus satu elemen.
 */
function toValidationErrors(body: string | object): unknown[] {
  if (Array.isArray(body)) return body;
  if (typeof body === 'object' && 'message' in body) {
    const { message } = body;
    return Array.isArray(message) ? message : [message];
  }
  return [body];
}

/**
 * FK 23503 `userId → users(id)`: pemilik baris sudah tidak ada. Satu-satunya sumber yang sah adalah
 * access token yang masih berlaku milik akun yang sudah dihapus (D-20; guard JWT stateless), jadi
 * dipetakan ke 401 `tokenInvalid` seperti `GET /me`. FK lain tetap 500. Dikenali dari `detail`
 * Postgres (`Key (userId)=(…) is not present in table "users".`), bukan nama constraint yang di-hash.
 */
const MISSING_USER_FK_DETAIL =
  /^Key \("?userId"?\)=\(.*\) is not present in table "users"\.$/;

export function isMissingUserForeignKey(exception: unknown): boolean {
  if (!(exception instanceof QueryFailedError)) return false;
  const { code, detail } = exception as unknown as {
    code?: string;
    detail?: unknown;
  };
  return (
    code === '23503' &&
    typeof detail === 'string' &&
    MISSING_USER_FK_DETAIL.test(detail)
  );
}

@Catch()
export class AllExceptionFilter implements ExceptionFilter {
  constructor() {}

  @SentryExceptionCaptured()
  async catch(thrown: unknown, host: ArgumentsHost): Promise<void> {
    const exception: unknown = isMissingUserForeignKey(thrown)
      ? new UnauthorizedException(
          'tokenInvalid',
          'Access token is invalid or expired.',
        )
      : thrown;
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    // Set the status code.
    const isHttpException = exception instanceof HttpException;
    let status: number = isHttpException
      ? exception.getStatus()
      : HttpStatus.INTERNAL_SERVER_ERROR;

    // Set the message to be displayed in the response.
    let message = isHttpException
      ? exception.getResponse()
      : new BaseExceptionResponse(
          'internalServerError',
          'Server error occurred.',
        );

    // Set the error detail to be displayed in the log.
    let errorDetails: string;
    errorDetails = isHttpException
      ? JSON.stringify(exception.getResponse())
      : '';

    // Handle Unique Constraint Error (23505 - PostgreSQL)
    if (
      exception instanceof QueryFailedError &&
      (exception as any).code === '23505'
    ) {
      const detailMessage = (exception as any).detail || '';
      const match = detailMessage.match(/\((.*?)\)=\((.*?)\)/);

      const conflictKeys: string[] = match
        ? match[1]
            .split(',')
            .map((field: string): string => field.trim().replace(/"/g, ''))
        : ['Unknown Field'];

      status = HttpStatus.CONFLICT;
      const message: BaseExceptionResponse[] = [];

      for (const conflictKey of conflictKeys) {
        message.push(
          new BaseExceptionResponse(
            'conflictError',
            `Data sudah ada. Konflik pada field: ${conflictKey}.`,
            conflictKey,
          ),
        );
      }
      errorDetails = exception.message;

      response.status(status).json({
        type: 'conflictError',
        errors: message,
        timestamp: new Date().toISOString(),
      });

      return;
    }

    const isObject = typeof message === 'object';
    let isBaseExceptionFormat: boolean =
      message instanceof BaseExceptionResponse;

    if (isHttpException && status === HttpStatus.BAD_REQUEST) {
      const responseBody = exception.getResponse();

      // Format response untuk validationError. Template `BadRequestException` bisa
      // membawa array `BaseExceptionResponse` langsung; jangan dibungkus lagi.
      response.status(status).json({
        type: 'validationError',
        errors: toValidationErrors(responseBody),
        timestamp: new Date().toISOString(),
      });

      return;
    }

    if (!isBaseExceptionFormat) {
      if (Array.isArray(message)) {
        isBaseExceptionFormat = message[0] instanceof BaseExceptionResponse;
      } else {
        message = new BaseExceptionResponse(
          isObject
            ? toCamelCase((message as any)['error'])
            : 'internalServerError',
          (message as any)['message'],
        );
        errorDetails = JSON.stringify(message);
        isBaseExceptionFormat = true;
      }
    }

    // Check if the message is an object and not an instance of BaseExceptionResponse
    // If true then it will be recognized as an internal server error because the message is non standard.
    if (isObject && !isBaseExceptionFormat) {
      status = HttpStatus.INTERNAL_SERVER_ERROR;
      errorDetails = 'Standard error exception is not implemented correctly.';
      message = new BaseExceptionResponse(
        'internalServerError',
        'Server error occurred.',
      );
    }

    let type: string;
    switch (status) {
      case 400:
        type = 'validationError';
        break;
      case 409:
        type = 'conflictError';
        break;
      case 500:
        type = 'serverError';
        if (!errorDetails) {
          errorDetails = exception instanceof Error ? exception.message : '';
        }
        break;
      default:
        type = 'clientError';
    }

    const result = new BaseErrorResponse(
      type,
      Array.isArray(message) ? message : [message],
      `${request.method} ${request.url}`,
    );

    response.status(status).json(result);
  }
}
