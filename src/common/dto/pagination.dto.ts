import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

// Dekorator validasi dievaluasi dari yang terdekat ke properti: `IsInt` diletakkan paling bawah
// supaya error pertama (yang dikirim BaseValidationPipe) untuk nilai non-angka adalah `isInt`.
export class PaginationDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @IsInt()
  page: number = 1;

  // Batas atas mencegah klien meminta seluruh tabel lewat satu halaman (kontrak §2.1: 1–100).
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 10 })
  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @Max(100)
  @IsInt()
  limit: number = 10;
}
