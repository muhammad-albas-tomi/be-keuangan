import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import { GOAL_NAME_MAX_LENGTH } from '../entities/goal.entity';
import { GoalType } from '../enums/goal-type.enum';
import {
  IsGoalDeadline,
  IsGoalName,
  IsGoalType,
  IsOmittable,
  IsSavedAmount,
  IsTargetAmount,
} from './goal-field.decorators';

/**
 * Body `POST /goals` (§3.3 #18). Properti lain (mis. `userId`, `archivedAt`) → 400
 * `whitelistValidation`. Aturan lintas field (deadline wajib untuk tabungan, `savedAmount`
 * harus 0 untuk batas belanja, BR-5) dicek `GoalsService`.
 */
export class CreateGoalDto {
  @ApiProperty({ enum: GoalType, example: GoalType.SAVINGS })
  @IsGoalType()
  type: GoalType;

  @ApiProperty({
    description: 'Nama target, di-trim',
    minLength: 1,
    maxLength: GOAL_NAME_MAX_LENGTH,
    example: 'Laptop baru',
  })
  @IsGoalName()
  name: string;

  @ApiProperty({
    description:
      'savings: X (yang ingin dicapai). spending_cap: C (batas per periode)',
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
    example: 12000000,
  })
  @IsTargetAmount()
  targetAmount: number;

  @ApiPropertyOptional({
    description: 'Sudah tertabung (default 0). spending_cap: harus 0/absen',
    minimum: 0,
    maximum: Number.MAX_SAFE_INTEGER,
  })
  @IsOmittable()
  @IsSavedAmount()
  savedAmount?: number;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '2027-12-31',
    description:
      'YYYY-MM-DD ≥ hari ini. savings: wajib. spending_cap: harus null/absen',
  })
  @IsGoalDeadline()
  deadline?: string | null;

  @ApiPropertyOptional({
    description:
      'true menjadikannya target utama (yang lama diturunkan). Target aktif pertama selalu utama',
  })
  @IsOmittable()
  @IsBoolean()
  isPrimary?: boolean;
}
