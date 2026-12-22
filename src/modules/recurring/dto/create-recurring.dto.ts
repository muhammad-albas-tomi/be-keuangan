import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  RECURRING_RULE_NAME_MAX_LENGTH,
  RECURRING_RULE_NOTE_MAX_LENGTH,
} from '../entities/recurring-rule.entity';
import { RecurringFrequency } from '../enums/recurring-frequency.enum';
import { RecurringRuleType } from '../enums/recurring-rule-type.enum';
import {
  IsEntityId,
  IsNullable,
  IsRuleAmount,
  IsRuleFrequency,
  IsRuleName,
  IsRuleNote,
  IsRuleType,
  IsScheduleDay,
  IsStartOn,
} from './recurring-field.decorators';

/**
 * Body `POST /recurring` (`RecurringRuleInput`, kontrak S3 §3 #25). Field nullable boleh tidak
 * dikirim (= `null`). Properti lain (mis. `userId`, `nextRunOn`) → 400 `whitelistValidation`.
 */
export class CreateRecurringDto {
  @ApiProperty({
    description: 'Nama aturan, di-trim',
    minLength: 1,
    maxLength: RECURRING_RULE_NAME_MAX_LENGTH,
    example: 'Tagihan listrik',
  })
  @IsRuleName()
  name: string;

  @ApiProperty({
    enum: RecurringRuleType,
    description: 'Transfer tidak didukung. Tidak bisa diubah lewat PATCH',
  })
  @IsRuleType()
  type: RecurringRuleType;

  @ApiProperty({
    format: 'uuid',
    description: 'Akun milik pengguna (akun diarsip diterima)',
  })
  @IsEntityId()
  accountId: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'expense: wajib, kategori milik pengguna (`categoryRequired`); income: null (`categoryNotAllowed`)',
  })
  @IsNullable()
  @IsEntityId()
  categoryId?: string | null;

  @ApiProperty({
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
    example: 350000,
  })
  @IsRuleAmount()
  amount: number;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: RECURRING_RULE_NOTE_MAX_LENGTH,
    description: 'Di-trim; string kosong menjadi null',
  })
  @IsRuleNote()
  note?: string | null;

  @ApiProperty({ enum: RecurringFrequency })
  @IsRuleFrequency()
  frequency: RecurringFrequency;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: 7,
    description:
      'weekly: wajib, 1 = Senin … 7 = Minggu (ISO); selain itu null (`scheduleFieldInvalid`)',
  })
  @IsScheduleDay(1, 7)
  dayOfWeek?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: 31,
    description:
      'monthly: wajib 1..31 (bulan lebih pendek → hari terakhir bulan); selain itu null (`scheduleFieldInvalid`)',
  })
  @IsScheduleDay(1, 31)
  dayOfMonth?: number | null;

  @ApiProperty({
    example: '2027-01-31',
    description:
      'YYYY-MM-DD ≥ hari ini menurut zona pengguna (`startOnInPast`)',
  })
  @IsStartOn()
  startOn: string;
}
