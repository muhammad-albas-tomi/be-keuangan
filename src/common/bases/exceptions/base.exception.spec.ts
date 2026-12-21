import {
  ArgumentsHost,
  BadRequestException as NestBadRequest,
} from '@nestjs/common';
import { BaseExceptionResponse } from '../base.response';
import { AllExceptionFilter } from './base.exception';
import { BadRequestException } from './templates/bad-request.exception';

function run(exception: unknown): { status: number; body: unknown } {
  const captured: { status: number; body: unknown } = { status: 0, body: null };
  const res = {
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(body: unknown) {
      captured.body = body;
      return this;
    },
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => res,
      getRequest: () => ({ method: 'GET', url: '/api/v1/categories' }),
    }),
  } as unknown as ArgumentsHost;
  void new AllExceptionFilter().catch(exception, host);
  return captured;
}

const orderByError = new BaseExceptionResponse(
  'isIn',
  'orderBy salah',
  'orderBy',
);

describe('AllExceptionFilter — 400 validationError', () => {
  it('tidak membungkus ulang array dari template BadRequestException', () => {
    const { status, body } = run(new BadRequestException([orderByError]));

    expect(status).toBe(400);
    expect(body).toMatchObject({
      type: 'validationError',
      errors: [orderByError],
    });
  });

  it('membungkus satu BaseExceptionResponse menjadi array satu elemen', () => {
    const { body } = run(new BadRequestException(orderByError));

    expect(body).toMatchObject({ errors: [orderByError] });
  });

  it('memakai `message` array dari BadRequestException bawaan Nest (jalur pipe validasi)', () => {
    const { body } = run(new NestBadRequest([orderByError]));

    expect(body).toMatchObject({ errors: [orderByError] });
  });
});
