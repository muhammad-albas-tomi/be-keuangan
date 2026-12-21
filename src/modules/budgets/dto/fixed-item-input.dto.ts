import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNotEmpty,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { IsIntInRange } from './int-range.decorator';
import { FIXED_ITEM_NAME_MAX_LENGTH } from '../entities/budget-fixed-item.entity';

/** Maks butir tagihan tetap per anggaran (§3.6). */
export const FIXED_ITEMS_MAX = 50;

/** Field opsional yang boleh `null`: tidak divalidasi bila absen atau `null` (absen = `null`). */
const Nullable = (): PropertyDecorator =>
  ValidateIf((_object: object, value: unknown) => value != null);

/** Urutan = urutan pemeriksaan (lihat `IsIntInRange`). */
const IsFixedItemName = (): PropertyDecorator =>
  applyDecorators(
    IsNotEmpty(),
    IsString(),
    MaxLength(FIXED_ITEM_NAME_MAX_LENGTH),
  );

/**
 * `FixedItemInput` kontrak §3.2. Divalidasi per butir di `parseFixedItems` (bukan lewat pipe
 * global), supaya `attr` error memuat indeks butir: `fixedItems[2].amount`.
 */
export class FixedItemInputDto {
  @ApiProperty({ minLength: 1, maxLength: FIXED_ITEM_NAME_MAX_LENGTH })
  @IsFixedItemName()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name: string;

  @ApiProperty({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
  @IsNotEmpty()
  @IsIntInRange(1, Number.MAX_SAFE_INTEGER)
  amount: number;

  /** Harus milik pengguna dan `kind = fixed` (A-26); dicek service. */
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  @Nullable()
  @IsUUID()
  categoryId: string | null;

  @ApiProperty({ type: Number, nullable: true, minimum: 1, maximum: 31 })
  @Nullable()
  @IsIntInRange(1, 31)
  dueDay: number | null;
}
