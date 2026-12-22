import { ApiProperty } from '@nestjs/swagger';
import { GoalType } from '../enums/goal-type.enum';

/** `GoalDto` kontrak §3.2. Dibangun eksplisit oleh `GoalsService` (ada nilai turunan). */
export class ResponseGoalDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ enum: GoalType })
  type: GoalType;

  @ApiProperty({ example: 'Laptop baru' })
  name: string;

  @ApiProperty({
    description: 'savings: X. spending_cap: C.',
    example: 12000000,
  })
  targetAmount: number;

  @ApiProperty({ description: 'spending_cap: selalu 0.', example: 2000000 })
  savedAmount: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'savings: wajib. spending_cap: null.',
    example: '2027-12-31',
  })
  deadline: string | null;

  @ApiProperty()
  isPrimary: boolean;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'savings: savingsNeed().amount hari ini (live, bukan S terkunci). spending_cap: null.',
  })
  monthlyNeed: number | null;

  @ApiProperty({
    description:
      'savings: min(100, floor(saved·100/target)). spending_cap: floor(U periode·100/C), boleh > 100 (A-27).',
  })
  progressPercent: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Perkiraan tercapai (A-19). null = belum cukup data (target tabungan aktif tanpa setoran, atau < 1 periode penuh).',
    example: '2027-09-30',
  })
  estimatedDate: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  archivedAt: Date | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt: Date;
}
