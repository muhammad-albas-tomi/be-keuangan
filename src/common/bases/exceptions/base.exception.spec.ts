import {
  ArgumentsHost,
  BadRequestException as NestBadRequest,
} from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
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

  it('`meta` diteruskan apa adanya; error tanpa meta tidak punya key `meta` (bukan null)', () => {
    const unrealistic = new BaseExceptionResponse(
      'goalUnrealistic',
      'Target tak realistis',
      'targetAmount',
      { maxRealistic: 2_000_000 },
    );
    const { body } = run(new BadRequestException([unrealistic, orderByError]));
    // Bentuk kabel (JSON), bukan instans di memori.
    const { errors } = JSON.parse(JSON.stringify(body)) as {
      errors: object[];
    };
    const [withMeta, withoutMeta] = errors;

    expect(withMeta).toEqual({
      code: 'goalUnrealistic',
      detail: 'Target tak realistis',
      attr: 'targetAmount',
      meta: { maxRealistic: 2_000_000 },
    });
    expect(withoutMeta).not.toHaveProperty('meta');
    expect(orderByError).not.toHaveProperty('meta');
  });

  it('memakai `message` array dari BadRequestException bawaan Nest (jalur pipe validasi)', () => {
    const { body } = run(new NestBadRequest([orderByError]));

    expect(body).toMatchObject({ errors: [orderByError] });
  });
});

function foreignKeyViolation(detail: string): QueryFailedError {
  const driverError = Object.assign(new Error('violates foreign key'), {
    code: '23503',
    detail,
  });
  return new QueryFailedError('INSERT INTO "accounts" ...', [], driverError);
}

describe('AllExceptionFilter — FK userId → users', () => {
  it.each([
    'Key (userId)=(0b1c2d3e-0000-4000-8000-000000000000) is not present in table "users".',
    'Key ("userId")=(0b1c2d3e-0000-4000-8000-000000000000) is not present in table "users".',
  ])(
    'FK userId tidak ada di users → 401 tokenInvalid (akun terhapus): %s',
    (detail) => {
      const { status, body } = run(foreignKeyViolation(detail));

      expect(status).toBe(401);
      expect(body).toMatchObject({
        type: 'clientError',
        errors: [{ code: 'tokenInvalid', attr: null }],
      });
    },
  );

  it.each([
    [
      'FK ke tabel lain',
      'Key ("accountId")=(0b1c2d3e-0000-4000-8000-000000000000) is not present in table "accounts".',
    ],
    [
      'FK kolom lain ke users',
      'Key ("updatedBy")=(0b1c2d3e-0000-4000-8000-000000000000) is not present in table "users".',
    ],
    [
      'delete induk yang masih direferensi',
      'Key (id)=(0b1c2d3e-0000-4000-8000-000000000000) is still referenced from table "accounts".',
    ],
  ])('%s tetap 500', (_label, detail) => {
    const { status, body } = run(foreignKeyViolation(detail));

    expect(status).toBe(500);
    expect(body).toMatchObject({
      type: 'serverError',
      errors: [{ code: 'internalServerError' }],
    });
  });

  it('error DB lain dengan detail serupa (bukan 23503) tetap 500', () => {
    const driverError = Object.assign(new Error('x'), {
      code: '23514',
      detail:
        'Key ("userId")=(0b1c2d3e-0000-4000-8000-000000000000) is not present in table "users".',
    });

    expect(run(new QueryFailedError('q', [], driverError)).status).toBe(500);
  });
});
