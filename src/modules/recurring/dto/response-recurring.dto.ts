import { ApiProperty } from '@nestjs/swagger';
import { RecurringFrequency } from '../enums/recurring-frequency.enum';
import { RecurringRuleType } from '../enums/recurring-rule-type.enum';

/** `RecurringRuleDto` kontrak S3 §3. Dibangun eksplisit oleh `RecurringService`. */
export class ResponseRecurringRuleDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Tagihan listrik' })
  name: string;

  @ApiProperty({ enum: RecurringRuleType })
  type: RecurringRuleType;

  @ApiProperty({ format: 'uuid' })
  accountId: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  categoryId: string | null;

  @ApiProperty({ example: 350000 })
  amount: number;

  @ApiProperty({ type: String, nullable: true })
  note: string | null;

  @ApiProperty({ enum: RecurringFrequency })
  frequency: RecurringFrequency;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: '1 = Senin … 7 = Minggu',
  })
  dayOfWeek: number | null;

  @ApiProperty({ type: Number, nullable: true })
  dayOfMonth: number | null;

  @ApiProperty({ example: '2027-01-31' })
  startOn: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '2027-02-28',
    description: 'Jatuh tempo berikutnya; null bila dijeda',
  })
  nextRunOn: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Jatuh tempo terakhir yang diproses worker',
  })
  lastRunOn: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  pausedAt: Date | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'accountNotFound',
    description:
      'Kode error kemunculan terakhir yang gagal dibuat worker; null bila kemunculan terakhir berhasil',
  })
  lastError: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt: Date;
}

/** `RecurringUpcomingDto` kontrak S3 §3 #28. */
export class ResponseRecurringUpcomingDto {
  @ApiProperty({ format: 'uuid' })
  ruleId: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: RecurringRuleType })
  type: RecurringRuleType;

  @ApiProperty()
  amount: number;

  @ApiProperty({ format: 'uuid' })
  accountId: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  categoryId: string | null;

  @ApiProperty({ example: '2027-01-31' })
  dueOn: string;

  @ApiProperty({ description: '0 = hari ini' })
  daysUntil: number;

  @ApiProperty({ description: 'expense dengan kategori `kind = fixed`' })
  isFixedBill: boolean;

  @ApiProperty({ description: 'isFixedBill && daysUntil ≤ 2 (F08-3)' })
  remind: boolean;
}
