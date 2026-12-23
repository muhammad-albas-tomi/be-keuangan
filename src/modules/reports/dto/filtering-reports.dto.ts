import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, Matches } from 'class-validator';

const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Query `GET /reports/monthly` (kontrak S4 §5 #39). */
export class FilteringMonthlyReportDto {
  @ApiPropertyOptional({
    description:
      'Salah satu `periodStart` dari `GET /reports/periods`. Default = periode ber-income terbaru.',
    example: '2027-03-01',
  })
  @IsOptional()
  @IsDateString({ strict: true, strictSeparator: true })
  @Matches(LOCAL_DATE_PATTERN, {
    message: 'periodStart harus berformat YYYY-MM-DD',
  })
  periodStart?: string;
}
