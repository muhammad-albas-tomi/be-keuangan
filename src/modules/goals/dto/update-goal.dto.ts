import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn } from 'class-validator';
import { GOAL_NAME_MAX_LENGTH } from '../entities/goal.entity';
import {
  IsGoalDeadline,
  IsGoalName,
  IsOmittable,
  IsSavedAmount,
  IsTargetAmount,
} from './goal-field.decorators';

/**
 * Body `PATCH /goals/:id` (§3.3 #19). Semua field opsional; `type` tidak bisa diubah. Tidak
 * memakai `PartialType` karena `@IsOptional()` bawaannya meloloskan `null`.
 */
export class UpdateGoalDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: GOAL_NAME_MAX_LENGTH })
  @IsOmittable()
  @IsGoalName()
  name?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
  @IsOmittable()
  @IsTargetAmount()
  targetAmount?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: Number.MAX_SAFE_INTEGER,
    description: 'Tidak menghitung ulang S periode berjalan (D-31)',
  })
  @IsOmittable()
  @IsSavedAmount()
  savedAmount?: number;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '2027-12-31',
    description:
      'YYYY-MM-DD. Diubah ke tanggal sebelum hari ini → `deadlineInPast`. null hanya untuk spending_cap',
  })
  @IsGoalDeadline()
  deadline?: string | null;

  @ApiPropertyOptional({
    enum: [true],
    description:
      'Hanya `true`: menjadikan target utama dan menurunkan yang lama (satu transaksi)',
  })
  @IsOmittable()
  @IsIn([true])
  isPrimary?: true;

  @ApiPropertyOptional({
    description:
      '`true` arsipkan (utama diarsip → target aktif tertua dinaikkan); `false` buka arsip (maks 3 aktif). Idempoten',
  })
  @IsOmittable()
  @IsBoolean()
  archived?: boolean;
}
