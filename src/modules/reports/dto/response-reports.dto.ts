import { ApiProperty } from '@nestjs/swagger';
import { Expose, Type } from 'class-transformer';
import { CategoryKind } from 'src/modules/categories/enums/kind.enum';

/**
 * DTO laporan kontrak S4 §5. Pakai dengan
 * `plainToInstance(..., { excludeExtraneousValues: true })`.
 */
export class ResponseReportPeriodDto {
  @ApiProperty({ example: '2027-03-01' })
  @Expose()
  periodStart: string;

  @ApiProperty({ example: '2027-03-31' })
  @Expose()
  periodEnd: string;

  @ApiProperty({ description: '`periodEnd` < hari ini (angka final)' })
  @Expose()
  isComplete: boolean;
}

export class ResponseReportCategoryExpenseDto {
  @ApiProperty({ format: 'uuid' })
  @Expose()
  categoryId: string;

  @ApiProperty({ example: 'Makan' })
  @Expose()
  name: string;

  @ApiProperty({
    enum: CategoryKind,
    description: '`kind` yang berlaku sekarang',
  })
  @Expose()
  kind: CategoryKind;

  @ApiProperty({
    example: 850000,
    description:
      'Σ expense (bukan penyesuaian, bukan terhapus) di periode; periode berjalan s/d hari ini',
  })
  @Expose()
  amount: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Jatah periode itu (hanya fleksibel); `null` bila tidak ada',
  })
  @Expose()
  allocated: number | null;
}

export class ResponseReportDaysDto {
  @ApiProperty({ example: 10 })
  @Expose()
  green: number;

  @ApiProperty({ example: 3 })
  @Expose()
  yellow: number;

  @ApiProperty({ example: 1 })
  @Expose()
  red: number;

  @ApiProperty({ description: 'Jumlah snapshot di rentang', example: 14 })
  @Expose()
  tracked: number;

  @ApiProperty({
    description: 'Tanggal yang seharusnya dilacak tetapi tanpa snapshot',
    example: 0,
  })
  @Expose()
  untracked: number;
}

export class ResponseReportSavingsDto {
  @ApiProperty({ description: 'S terkunci periode itu', example: 1000000 })
  @Expose()
  target: number;

  @ApiProperty({
    description:
      'min(target, max(0, income − fixedTotal − flexibleSpent)) (D-60)',
    example: 1000000,
  })
  @Expose()
  achieved: number;
}

export class ResponseMonthlyReportDto {
  @ApiProperty({ example: '2027-03-01' })
  @Expose()
  periodStart: string;

  @ApiProperty({ example: '2027-03-31' })
  @Expose()
  periodEnd: string;

  @ApiProperty({ minimum: 1, example: 31 })
  @Expose()
  totalDays: number;

  @ApiProperty({ description: '`periodEnd` < hari ini (angka final)' })
  @Expose()
  isComplete: boolean;

  @ApiProperty({ description: 'P', example: 6000000 })
  @Expose()
  income: number;

  @ApiProperty({ description: 'T', example: 1500000 })
  @Expose()
  fixedTotal: number;

  @ApiProperty({ description: 'S terkunci periode itu', example: 1000000 })
  @Expose()
  savingsTarget: number;

  @ApiProperty({ description: 'F (boleh negatif)', example: 3500000 })
  @Expose()
  flexibleFund: number;

  @ApiProperty({
    description:
      'U: belanja fleksibel periode (s/d hari ini bila belum selesai)',
    example: 1200000,
  })
  @Expose()
  flexibleSpent: number;

  @ApiProperty({
    type: [ResponseReportCategoryExpenseDto],
    description: 'Urut amount DESC, lalu name',
  })
  @Expose()
  @Type(() => ResponseReportCategoryExpenseDto)
  expenseByCategory: ResponseReportCategoryExpenseDto[];

  @ApiProperty({
    type: ResponseReportDaysDto,
    description:
      'Tanggal ≥ max(periodStart, trackingStartOn) dan < min(hari ini, periodEnd + 1)',
  })
  @Expose()
  @Type(() => ResponseReportDaysDto)
  days: ResponseReportDaysDto;

  @ApiProperty({ type: ResponseReportSavingsDto })
  @Expose()
  @Type(() => ResponseReportSavingsDto)
  savings: ResponseReportSavingsDto;
}
