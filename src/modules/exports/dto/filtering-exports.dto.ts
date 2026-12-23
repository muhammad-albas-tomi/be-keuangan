import { ApiPropertyOptional } from '@nestjs/swagger';
import { applyDecorators } from '@nestjs/common';
import { IsDateString, IsOptional, Matches } from 'class-validator';

const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const IsOptionalLocalDate = (field: string): PropertyDecorator =>
  applyDecorators(
    IsOptional(),
    IsDateString({ strict: true, strictSeparator: true }),
    Matches(LOCAL_DATE_PATTERN, {
      message: `${field} harus berformat YYYY-MM-DD`,
    }),
  );

/**
 * Query `GET /exports/transactions.csv` (kontrak S4 §6 #40). Inklusif; batas yang tidak diisi
 * mengikuti periode berjalan. Urutan dan panjang rentang dicek service (`dateRangeInvalid`).
 */
export class FilteringExportsDto {
  @ApiPropertyOptional({
    description:
      'Tanggal lokal awal `YYYY-MM-DD`, inklusif. Default = awal periode berjalan.',
    example: '2027-03-01',
  })
  @IsOptionalLocalDate('from')
  from?: string;

  @ApiPropertyOptional({
    description:
      'Tanggal lokal akhir `YYYY-MM-DD`, inklusif, ≥ `from`, rentang ≤ 366 hari. Default = akhir periode berjalan.',
    example: '2027-03-31',
  })
  @IsOptionalLocalDate('to')
  to?: string;
}
