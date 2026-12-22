import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateBy,
  ValidationOptions,
} from 'class-validator';

export const SYNC_PULL_DEFAULT_LIMIT = 200;
export const SYNC_PULL_MAX_LIMIT = 500;

/** Kursor yang dikeluarkan server: `syncSeq` desimal tanpa nol di depan, muat di `bigint` (≤ 18 digit). */
const CURSOR_PATTERN = /^(0|[1-9]\d{0,17})$/;

/** Kursor bukan bentuk yang dikeluarkan server → `cursorInvalid` (bukan `matches`), dipetakan FE. */
const IsSyncCursor = (options?: ValidationOptions): PropertyDecorator =>
  ValidateBy(
    {
      name: 'cursorInvalid',
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && CURSOR_PATTERN.test(value),
        defaultMessage: () => 'Kursor sinkron tidak valid',
      },
    },
    options,
  );

/** Query `GET /sync/transactions` (kontrak §3.3 #22). */
export class PullSyncQueryDto {
  @ApiPropertyOptional({
    description:
      '`nextCursor` dari respons sebelumnya (opak bagi klien). Kosong = dari awal.',
    example: '1042',
  })
  // `?cursor=` (kosong) = dari awal, sama dengan tidak mengirim kursor.
  @Transform(({ value }: { value: unknown }) =>
    value === '' ? undefined : value,
  )
  @IsSyncCursor()
  @IsOptional()
  cursor?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: SYNC_PULL_MAX_LIMIT,
    default: SYNC_PULL_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @Max(SYNC_PULL_MAX_LIMIT)
  @Min(1)
  @IsInt()
  limit: number = SYNC_PULL_DEFAULT_LIMIT;
}
