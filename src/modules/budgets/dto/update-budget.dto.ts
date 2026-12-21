import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, ValidateIf } from 'class-validator';
import { IsIntInRange } from './int-range.decorator';
import { FIXED_ITEMS_MAX, FixedItemInputDto } from './fixed-item-input.dto';

/** `isArray` didahulukan dari `arrayMaxSize` (urutan = urutan pemeriksaan, lihat `IsIntInRange`). */
const IsArrayMaxSize = (max: number): PropertyDecorator =>
  applyDecorators(IsArray(), ArrayMaxSize(max));

/**
 * Body `PUT /budgets/current` (§3.3 #14). Field yang tidak dikirim tidak diubah; `income: null`
 * mengosongkan P. Isi `fixedItems` divalidasi per butir oleh `parseFixedItems` (service).
 */
export class UpdateBudgetDto {
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 0,
    maximum: Number.MAX_SAFE_INTEGER,
    description: 'P rencana. `null` = belum diisi.',
  })
  @ValidateIf((_object: object, value: unknown) => value != null)
  @IsIntInRange(0, Number.MAX_SAFE_INTEGER)
  income?: number | null;

  @ApiPropertyOptional({
    type: [FixedItemInputDto],
    maxItems: FIXED_ITEMS_MAX,
    description: 'Bila dikirim, mengganti semua butir tagihan tetap.',
  })
  @ValidateIf((_object: object, value: unknown) => value !== undefined)
  @IsArrayMaxSize(FIXED_ITEMS_MAX)
  fixedItems?: unknown[];
}
