import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, Matches, ValidateBy } from 'class-validator';

/** Batas bawah `date` (kontrak S3 §2). Batas atas (hari ini) butuh zona pengguna: dicek service. */
export const MIN_DAILY_LIMIT_DATE = '2000-01-01';

const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Query `GET /daily-limit` (kontrak S3 §2 #23). */
export class FilteringDailyLimitDto {
  @ApiPropertyOptional({
    description:
      'Tanggal lokal pengguna `YYYY-MM-DD`, ≥ 2000-01-01. Default = hari ini (zona pengguna). Hari ini → `live`, lampau → `snapshot`, setelah hari ini → 400 `dateInFuture`.',
    example: '2027-03-15',
  })
  @IsOptional()
  @IsDateString({ strict: true, strictSeparator: true })
  @Matches(LOCAL_DATE_PATTERN, { message: 'date harus berformat YYYY-MM-DD' })
  @ValidateBy({
    name: 'minDate',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' && value >= MIN_DAILY_LIMIT_DATE,
      defaultMessage: () =>
        `tanggal tidak boleh sebelum ${MIN_DAILY_LIMIT_DATE}`,
    },
  })
  date?: string;
}
