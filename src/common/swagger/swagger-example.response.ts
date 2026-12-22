import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiInternalServerErrorResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnsupportedMediaTypeResponse,
  getSchemaPath,
  type SchemaObject,
} from '@nestjs/swagger';
import {
  BaseErrorResponse,
  BaseExceptionResponse,
  BasePaginationResponse,
  BaseSuccessResponse,
} from '../bases/base.response';

interface Model {
  new (...args: object[]): object;
}

/**
 * Catatan kode error per rute, ditambahkan ke deskripsi respons 400/404/409 generik
 * (mis. `{ badRequest: '`incomeRequired`, `allocationExceedsFund`' }`). Hanya dokumentasi.
 */
export interface ErrorNotes {
  badRequest?: string;
  notFound?: string;
  conflict?: string;
}

const withNote = (base: string, note?: string): string =>
  note ? `${base}: ${note}` : base;

function successSchema(
  data: Model,
  isArray: boolean = false,
  isMeta: boolean = false,
  isNullable: boolean = false,
): SchemaObject {
  let meta: SchemaObject | undefined = undefined;
  if (isMeta) {
    meta = {
      example: new BasePaginationResponse(),
    };
  }
  let dataValue: object = isNullable
    ? { nullable: true, allOf: [{ $ref: getSchemaPath(data) }] }
    : { $ref: getSchemaPath(data) };
  if (isArray) {
    dataValue = {
      type: 'array',
      items: {
        $ref: getSchemaPath(data),
      },
    };
  }
  return {
    allOf: [
      {
        example: BaseSuccessResponse,
      },
      {
        properties: {
          data: dataValue,
          ...(meta && { meta }),
        },
      },
    ],
  };
}

function errorSchema<T extends object>(
  type: string,
  errors?: T | T[],
): SchemaObject {
  return {
    allOf: [
      {
        example: BaseErrorResponse,
      },
      {
        properties: {
          type: {
            example: type,
          },
          errors: {
            example: [errors],
          },
          timestamp: {
            example: new Date(),
          },
        },
      },
    ],
  };
}

function listSuccessResponse(data: Model) {
  return ApiOkResponse({
    description: 'Success',
    schema: successSchema(data, true, true),
  });
}

function detailSuccessResponse(data: Model, isNullable = false) {
  return ApiOkResponse({
    description: 'Success',
    schema: successSchema(data, false, false, isNullable),
  });
}

function createSuccessResponse(data: Model, isArray?: boolean) {
  if (isArray) {
    return ApiCreatedResponse({
      description: 'Success Created',
      schema: successSchema(data, isArray),
    });
  }
  return ApiCreatedResponse({
    description: 'Success Created',
    schema: successSchema(data),
  });
}

function deleteSuccessResponse() {
  return ApiNoContentResponse({ description: 'Success' });
}

function errorServerResponse() {
  const errorResponse = new BaseExceptionResponse(
    'internalServerError',
    'Server error occurred.',
  );
  return ApiInternalServerErrorResponse({
    description: 'Internal Server Error',
    schema: errorSchema('serverError', errorResponse),
  });
}

function errorUnauthorizedResponse() {
  const notAuthResponse = new BaseExceptionResponse(
    'notAuthenticated',
    'Authentication credentials not provided.',
  );
  const invalidAuthResponse = new BaseExceptionResponse(
    'tokenInvalid',
    'Access token is invalid or expired.',
  );
  const coreNotAuth = new BaseErrorResponse('clientError', [notAuthResponse]);
  const coreInvalidAuth = new BaseErrorResponse('clientError', [
    invalidAuthResponse,
  ]);
  return ApiUnauthorizedResponse({
    description:
      'Unauthorized: `notAuthenticated` (tanpa Bearer) atau `tokenInvalid` (token rusak/kedaluwarsa, atau akun sudah dihapus)',
    content: {
      'application/json': {
        examples: {
          notAuthenticated: { value: coreNotAuth },
          tokenInvalid: { value: coreInvalidAuth },
        },
      },
    },
  });
}

function errorForbiddenResponse() {
  const errorsResponse = new BaseExceptionResponse(
    'permissionDenied',
    "You don't have permission to access this resource.",
  );
  return ApiForbiddenResponse({
    description: 'Forbidden',
    schema: errorSchema('clientError', errorsResponse),
  });
}

function errorNotFoundResponse(note?: string) {
  const errorsResponse = new BaseExceptionResponse(
    'notFound',
    'Resource not found.',
    'fieldName',
  );
  return ApiNotFoundResponse({
    description: withNote('Not Found', note),
    schema: errorSchema('clientError', errorsResponse),
  });
}

function errorBadRequestResponse(note?: string) {
  const firstErrorResponse = new BaseExceptionResponse(
    'required',
    'This field is required.',
    'fieldName',
  );
  const secondErrorResponse = new BaseExceptionResponse(
    'minLength',
    'This field is too short.',
    'fieldName',
  );
  return ApiBadRequestResponse({
    description: withNote('Bad Request', note),
    schema: errorSchema('validationError', [
      firstErrorResponse,
      secondErrorResponse,
    ]),
  });
}

function errorConflictResponse(note?: string) {
  const firstErrorResponse = new BaseExceptionResponse(
    'duplicateError',
    'Duplicate value for unique field.',
    'fieldName',
  );

  return ApiConflictResponse({
    description: withNote('Conflict', note),
    schema: errorSchema('duplicateError', [firstErrorResponse]),
  });
}

function errorUnsupportedMediaResponse() {
  const errorsResponse = new BaseExceptionResponse(
    'notAcceptable',
    'Unsupported media type.',
  );
  return ApiUnsupportedMediaTypeResponse({
    description: 'Unsupported Media',
    schema: errorSchema('clientError', errorsResponse),
  });
}

function errorTooManyRequestResponse() {
  const errorsResponse = new BaseExceptionResponse(
    'throttled',
    'Too many requests.',
  );
  return ApiTooManyRequestsResponse({
    description: 'Too Many Requests.',
    schema: errorSchema('clientError', errorsResponse),
  });
}

function basicError(note?: string) {
  return applyDecorators(
    errorUnauthorizedResponse(),
    errorForbiddenResponse(),
    errorUnsupportedMediaResponse(),
    errorServerResponse(),
    errorTooManyRequestResponse(),
    errorBadRequestResponse(note),
  );
}

/** Respons 401 standar (`notAuthenticated` / `tokenInvalid`) untuk rute yang tidak memakai helper lain. */
export function UnauthorizedSwaggerExample() {
  return errorUnauthorizedResponse();
}

export function ListSwaggerExample(data: Model, message: string) {
  return applyDecorators(
    ApiOperation({ summary: message }),
    ApiExtraModels(data),
    listSuccessResponse(data),
    basicError(),
  );
}

export function DetailSwaggerExample(
  data: Model,
  message?: string,
  options: { nullable?: boolean; errors?: ErrorNotes } = {},
) {
  return applyDecorators(
    ApiOperation({ summary: message }),
    ApiExtraModels(data),
    detailSuccessResponse(data, options.nullable),
    basicError(options.errors?.badRequest),
    errorNotFoundResponse(options.errors?.notFound),
    errorConflictResponse(options.errors?.conflict),
  );
}

export function CreateSwaggerExample(
  data: Model,
  response: Model,
  isArray: boolean,
  message?: string,
  errors?: ErrorNotes,
) {
  return applyDecorators(
    ApiOperation({ summary: message }),
    ApiExtraModels(data),
    createSuccessResponse(response, isArray),
    basicError(errors?.badRequest),
    errorConflictResponse(errors?.conflict),
    ApiBody({
      type: data,
      isArray: isArray,
    }),
  );
}

export function DeleteSwaggerExample(message?: string) {
  return applyDecorators(
    ApiOperation({ summary: message }),
    deleteSuccessResponse(),
    basicError(),
  );
}
