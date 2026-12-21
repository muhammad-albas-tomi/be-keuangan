import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { CategoryKind } from '../enums/kind.enum';
import {
  CATEGORY_KINDS,
  CATEGORY_NAME_MAX_LENGTH,
  trimName,
} from './create-categories.dto';

/** Field boleh tidak dikirim, tetapi `null` tetap divalidasi (dan ditolak) karena kolomnya NOT NULL. */
const isPresent = (_: object, value: unknown): boolean => value !== undefined;

/** `PATCH /categories/:id` (§2.3 #12). Tidak memakai `PartialType` karena `IsOptional` meloloskan `null`. */
export class UpdateCategoriesDto {
  @ApiPropertyOptional({
    minLength: 1,
    maxLength: CATEGORY_NAME_MAX_LENGTH,
    example: 'Makan siang',
  })
  @ValidateIf(isPresent)
  @Transform(trimName)
  @MaxLength(CATEGORY_NAME_MAX_LENGTH)
  @MinLength(1)
  @IsString()
  name?: string;

  @ApiPropertyOptional({ enum: CategoryKind })
  @ValidateIf(isPresent)
  @IsIn(CATEGORY_KINDS)
  kind?: CategoryKind;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
    description: '`null` menghapus jatah default',
  })
  @IsOptional()
  @Max(Number.MAX_SAFE_INTEGER)
  @Min(1)
  @IsInt()
  monthlyLimit?: number | null;

  @ApiPropertyOptional({
    description:
      '`true` mengarsipkan (`archivedAt` = waktu arsip pertama), `false` membuka arsip (`null`). Idempoten',
  })
  @ValidateIf(isPresent)
  @IsBoolean()
  archived?: boolean;
}
