import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { CategoryKind } from '../enums/kind.enum';

export const CATEGORY_NAME_MAX_LENGTH = 50;
export const CATEGORY_KINDS = Object.values(CategoryKind);

/** Nama di-trim sebelum divalidasi; nilai non-string diteruskan agar gagal di `isString`. */
export const trimName = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

// Dekorator validasi dievaluasi dari yang terdekat ke properti: pemeriksaan tipe (`IsString`/`IsInt`)
// diletakkan paling bawah supaya error pertama untuk tipe yang salah adalah kode tipe itu.
export class CreateCategoriesDto {
  @ApiProperty({
    minLength: 1,
    maxLength: CATEGORY_NAME_MAX_LENGTH,
    example: 'Makan',
    description:
      'Di-trim; unik per pengguna tanpa membedakan huruf besar/kecil',
  })
  @Transform(trimName)
  @MaxLength(CATEGORY_NAME_MAX_LENGTH)
  @MinLength(1)
  @IsString()
  name: string;

  @ApiProperty({ enum: CategoryKind, example: CategoryKind.FLEXIBLE })
  @IsIn(CATEGORY_KINDS)
  kind: CategoryKind;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
    example: 1500000,
    description:
      'Jatah default per periode (D-11), rupiah. Kosong/null = belum diatur',
  })
  @IsOptional()
  @Max(Number.MAX_SAFE_INTEGER)
  @Min(1)
  @IsInt()
  monthlyLimit?: number | null;
}
