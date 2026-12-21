import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateIf,
  ValidationOptions,
} from 'class-validator';
import { TRANSACTION_NOTE_MAX_LENGTH } from '../entities/transaction.entity';
import { TRANSACTION_SOURCES } from '../enums/transaction-source.enum';
import { TRANSACTION_TYPES } from '../enums/transaction-type.enum';

/*
 * Aturan validasi field transaksi (kontrak §3.6). Dipakai `validate()` per operasi sinkron
 * (bukan pipe global): kegagalan menjadi `rejected` + `errors`, bukan 400. Urutan di
 * `applyDecorators` = urutan pemeriksaan; hanya constraint pertama yang gagal yang dilaporkan.
 */

/** Batas bawah tanggal transaksi (A-22). */
export const MIN_OCCURRED_ON = '2000-01-01';

const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Sama dengan `ISO_INSTANT` di engine: ISO 8601 wajib ber-offset (`Z` atau `±hh:mm`). */
export const OFFSET_INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** `null` lolos tanpa validasi lain; `undefined` (field hilang) tetap divalidasi dan ditolak. */
export const IsNullableField = (): PropertyDecorator =>
  ValidateIf((_object: object, value: unknown) => value !== null);

const IsOnOrAfter = (
  min: string,
  options?: ValidationOptions,
): PropertyDecorator =>
  ValidateBy(
    {
      name: 'minDate',
      validator: {
        validate: (value: unknown) => typeof value === 'string' && value >= min,
        defaultMessage: () => `tanggal tidak boleh sebelum ${min}`,
      },
    },
    options,
  );

export const IsTransactionType = (): PropertyDecorator =>
  applyDecorators(IsNotEmpty(), IsIn(TRANSACTION_TYPES));

export const IsTransactionSource = (): PropertyDecorator =>
  applyDecorators(IsNotEmpty(), IsIn(TRANSACTION_SOURCES));

export const IsEntityId = (): PropertyDecorator =>
  applyDecorators(IsNotEmpty(), IsUUID());

/** Rupiah bulat 1..MAX_SAFE_INTEGER (D-13). */
export const IsTransactionAmount = (): PropertyDecorator =>
  applyDecorators(IsNotEmpty(), IsInt(), Min(1), Max(Number.MAX_SAFE_INTEGER));

/** `YYYY-MM-DD` kalender valid, ≥ 2000-01-01. Batas atas (hari ini + 1) butuh zona waktu pengguna. */
export const IsOccurredOn = (): PropertyDecorator =>
  applyDecorators(
    IsNotEmpty(),
    IsDateString({ strict: true, strictSeparator: true }),
    Matches(LOCAL_DATE_PATTERN, {
      message: 'occurredOn harus berformat YYYY-MM-DD',
    }),
    IsOnOrAfter(MIN_OCCURRED_ON),
  );

export const IsOccurredAt = (): PropertyDecorator =>
  applyDecorators(
    IsNotEmpty(),
    IsString(),
    Matches(OFFSET_INSTANT_PATTERN, {
      message: 'occurredAt harus ISO 8601 dengan offset zona waktu',
    }),
    IsDateString({ strict: true, strictSeparator: true }),
  );

/** String ≤ 200 setelah trim; string kosong menjadi `null`. */
export const IsTransactionNote = (): PropertyDecorator =>
  applyDecorators(
    Transform(({ value }: { value: unknown }) => {
      if (typeof value !== 'string') return value;
      const trimmed = value.trim();
      return trimmed === '' ? null : trimmed;
    }),
    IsNullableField(),
    IsString(),
    MaxLength(TRANSACTION_NOTE_MAX_LENGTH),
  );
