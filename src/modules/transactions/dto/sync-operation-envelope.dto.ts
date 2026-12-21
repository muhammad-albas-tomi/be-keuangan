import {
  Equals,
  IsInt,
  IsNotEmpty,
  IsUUID,
  Min,
  ValidateIf,
} from 'class-validator';

/**
 * Amplop satu operasi sinkron (kontrak §3.4, "Struktur"). `data`/`deleted` hanya diperiksa
 * kehadirannya oleh `parseSyncOperation`; isi `data` divalidasi `TransactionInputDto`.
 * `baseVersion` tidak diperiksa untuk hapus (hapus menang, nilainya diabaikan).
 */
export class SyncOperationEnvelopeDto {
  @IsNotEmpty()
  @IsUUID()
  clientId: unknown;

  @IsNotEmpty()
  @IsUUID()
  id: unknown;

  @ValidateIf(
    (operation: SyncOperationEnvelopeDto, value: unknown) =>
      operation.deleted === undefined && value !== null,
  )
  @IsInt()
  @Min(1)
  baseVersion: unknown;

  @ValidateIf(
    (_operation: SyncOperationEnvelopeDto, value: unknown) =>
      value !== undefined,
  )
  @Equals(true)
  deleted?: unknown;
}
