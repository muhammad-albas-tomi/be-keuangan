import { ApiProperty } from '@nestjs/swagger';
import {
  DAILY_LIMIT_STATUSES,
  DailyLimitStatus,
} from '../enums/daily-limit-status.enum';

export const DAILY_LIMIT_SOURCES = ['live', 'snapshot'] as const;
export type DailyLimitSource = (typeof DAILY_LIMIT_SOURCES)[number];

/** `DailyLimitDto` kontrak S3 §2. Dibangun eksplisit oleh `DailyLimitService`. */
export class ResponseDailyLimitDto {
  @ApiProperty({ description: 'Tanggal lokal pengguna', example: '2027-03-15' })
  date: string;

  @ApiProperty({
    enum: DAILY_LIMIT_SOURCES,
    description:
      '`live` = hari ini, dihitung dari data server saat ini; `snapshot` = tanggal lampau, nilai persis baris `daily_snapshots`',
  })
  source: DailyLimitSource;

  @ApiProperty({ example: '2027-03-01' })
  periodStart: string;

  @ApiProperty({ example: '2027-03-30' })
  periodEnd: string;

  @ApiProperty({ minimum: 1, example: 30, description: 'Jumlah hari periode' })
  totalDays: number;

  @ApiProperty({
    minimum: 1,
    example: 20,
    description: 'N pada `date`, inklusif',
  })
  daysLeft: number;

  @ApiProperty({ example: 3500000, description: 'F (boleh negatif)' })
  flexibleFund: number;

  @ApiProperty({
    example: 1400000,
    description: 'U_prev: belanja fleksibel periode sebelum `date`',
  })
  spentBeforeToday: number;

  @ApiProperty({
    example: 50000,
    description: 's: belanja fleksibel pada `date`',
  })
  spentToday: number;

  @ApiProperty({
    example: 105000,
    description: 'B_h, dikunci di awal hari (D-01)',
  })
  limit: number;

  @ApiProperty({
    example: 55000,
    description: 'limit − spentToday (boleh negatif)',
  })
  remainingToday: number;

  @ApiProperty({
    example: 2050000,
    description: 'F − U_prev − s (boleh negatif)',
  })
  remainingPeriod: number;

  @ApiProperty({ enum: DAILY_LIMIT_STATUSES, description: 'D-02' })
  status: DailyLimitStatus;

  @ApiProperty({
    example: 116666,
    description: 'floor(F / totalDays), 0 bila F ≤ 0 (D-05)',
  })
  initialPlan: number;

  @ApiProperty({
    example: 55000,
    description: 'limit − spentToday (D-05; boleh negatif)',
  })
  carryOver: number;
}
