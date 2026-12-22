import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import {
  RECURRING_RULE_NAME_MAX_LENGTH,
  RECURRING_RULE_NOTE_MAX_LENGTH,
} from '../entities/recurring-rule.entity';
import { RecurringFrequency } from '../enums/recurring-frequency.enum';
import { RecurringRuleType } from '../enums/recurring-rule-type.enum';
import {
  IsEntityId,
  IsNullable,
  IsOmittable,
  IsRuleAmount,
  IsRuleFrequency,
  IsRuleName,
  IsRuleNote,
  IsRuleType,
  IsScheduleDay,
  IsStartOn,
} from './recurring-field.decorators';

/**
 * Body `PATCH /recurring/:id` (kontrak S3 §3 #26): sebagian `RecurringRuleInput` + `paused`.
 * Field yang tidak dikirim tidak berubah; `null` pada field nullable = kosongkan. Tidak memakai
 * `PartialType` karena `@IsOptional()` bawaannya meloloskan `null` ke kolom NOT NULL.
 */
export class UpdateRecurringDto {
  @ApiPropertyOptional({
    minLength: 1,
    maxLength: RECURRING_RULE_NAME_MAX_LENGTH,
  })
  @IsOmittable()
  @IsRuleName()
  name?: string;

  @ApiPropertyOptional({
    enum: RecurringRuleType,
    description:
      'Tidak bisa diubah: nilai berbeda dari aturan → 400 `recurringTypeImmutable` (nilai sama diterima tanpa efek)',
  })
  @IsOmittable()
  @IsRuleType()
  type?: RecurringRuleType;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOmittable()
  @IsEntityId()
  accountId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsNullable()
  @IsEntityId()
  categoryId?: string | null;

  @ApiPropertyOptional({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
  @IsOmittable()
  @IsRuleAmount()
  amount?: number;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: RECURRING_RULE_NOTE_MAX_LENGTH,
  })
  @IsRuleNote()
  note?: string | null;

  @ApiPropertyOptional({
    enum: RecurringFrequency,
    description:
      'Perubahan jadwal (`frequency`/`dayOfWeek`/`dayOfMonth`/`startOn`) menghitung ulang `nextRunOn`. Kombinasi diperiksa pada nilai akhir (field yang tidak dikirim = nilai lama)',
  })
  @IsOmittable()
  @IsRuleFrequency()
  frequency?: RecurringFrequency;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 1, maximum: 7 })
  @IsScheduleDay(1, 7)
  dayOfWeek?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: 31,
  })
  @IsScheduleDay(1, 31)
  dayOfMonth?: number | null;

  @ApiPropertyOptional({
    example: '2027-02-01',
    description: 'Diubah ke tanggal sebelum hari ini → `startOnInPast`',
  })
  @IsOmittable()
  @IsStartOn()
  startOn?: string;

  @ApiPropertyOptional({
    description:
      '`true` jeda (`nextRunOn = null`); `false` lanjut dari hari ini tanpa membuat kemunculan yang terlewat. Idempoten',
  })
  @IsOmittable()
  @IsBoolean()
  paused?: boolean;
}
