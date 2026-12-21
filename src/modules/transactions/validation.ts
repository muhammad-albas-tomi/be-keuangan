import { plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';
import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { SyncOperationEnvelopeDto } from './dto/sync-operation-envelope.dto';
import { TransactionInputDto } from './dto/transaction-input.dto';

export const isPlainObject = (
  value: unknown,
): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Satu error per properti: constraint pertama yang gagal (sama dengan `BaseValidationPipe`). */
function toErrors(errors: ValidationError[]): BaseExceptionResponse[] {
  return errors.map(({ constraints, property }) => {
    const [code, detail] = Object.entries(constraints ?? {})[0] ?? [
      'unknownError',
      'Validasi gagal',
    ];
    return new BaseExceptionResponse(code, detail, property);
  });
}

export type ParsedOperation =
  | {
      kind: 'create';
      id: string;
      clientId: string;
      data: Record<string, unknown>;
    }
  | {
      kind: 'update';
      id: string;
      clientId: string;
      baseVersion: number;
      data: Record<string, unknown>;
    }
  | { kind: 'delete'; id: string; clientId: string };

/**
 * Memvalidasi struktur satu operasi: `clientId`/`id` UUID, `baseVersion` int ≥ 1 atau null,
 * tepat satu dari `data` (objek) atau `deleted: true`. Gagal → daftar error (`rejected`).
 */
export async function parseSyncOperation(
  operation: unknown,
): Promise<ParsedOperation | BaseExceptionResponse[]> {
  if (!isPlainObject(operation)) {
    return [
      new BaseExceptionResponse(
        'isObject',
        'Operasi harus berupa objek',
        undefined,
      ),
    ];
  }

  const envelope = Object.assign(new SyncOperationEnvelopeDto(), {
    clientId: operation.clientId,
    id: operation.id,
    baseVersion: operation.baseVersion,
    deleted: operation.deleted,
  });
  const errors = toErrors(await validate(envelope, { stopAtFirstError: true }));

  const hasData = operation.data !== undefined;
  const hasDeleted = operation.deleted !== undefined;
  if (hasData === hasDeleted) {
    errors.push(
      new BaseExceptionResponse(
        'operationInvalid',
        'Operasi harus memuat tepat satu dari data atau deleted',
        hasData ? 'deleted' : 'data',
      ),
    );
  } else if (hasData && !isPlainObject(operation.data)) {
    errors.push(
      new BaseExceptionResponse('isObject', 'data harus berupa objek', 'data'),
    );
  }
  if (errors.length > 0) return errors;

  const id = operation.id as string;
  const clientId = operation.clientId as string;
  if (hasDeleted) return { kind: 'delete', id, clientId };

  const data = operation.data as Record<string, unknown>;
  return operation.baseVersion === null
    ? { kind: 'create', id, clientId, data }
    : {
        kind: 'update',
        id,
        clientId,
        baseVersion: operation.baseVersion as number,
        data,
      };
}

/** Memvalidasi `data` sebagai keadaan penuh transaksi; properti asing ditolak (`whitelistValidation`). */
export async function parseTransactionInput(
  data: Record<string, unknown>,
): Promise<TransactionInputDto | BaseExceptionResponse[]> {
  const input = plainToInstance(TransactionInputDto, data);
  const errors = await validate(input, {
    whitelist: true,
    forbidNonWhitelisted: true,
    stopAtFirstError: true,
  });
  return errors.length > 0 ? toErrors(errors) : input;
}
