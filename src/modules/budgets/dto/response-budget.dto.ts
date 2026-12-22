import { ApiProperty } from '@nestjs/swagger';

export class ResponseFixedItemDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Sewa kos' })
  name: string;

  @ApiProperty({ minimum: 1, example: 1500000 })
  amount: number;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  categoryId: string | null;

  @ApiProperty({ type: Number, nullable: true, minimum: 1, maximum: 31 })
  dueDay: number | null;
}

export class ResponseAllocationDto {
  @ApiProperty({ format: 'uuid' })
  categoryId: string;

  @ApiProperty({ minimum: 1, example: 500000 })
  amount: number;
}

/** `BudgetDto` kontrak §3.2. Dibangun eksplisit oleh `BudgetsService.toDto`. */
export class ResponseBudgetDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: '2027-01-01' })
  periodStart: string;

  @ApiProperty({ example: '2027-01-31' })
  periodEnd: string;

  @ApiProperty({ minimum: 1, example: 31 })
  totalDays: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'P rencana; `null` = belum diisi (tanpa F dan B_h).',
  })
  income: number | null;

  @ApiProperty({ description: 'T = Σ fixedItems', example: 3000000 })
  fixedTotal: number;

  @ApiProperty({ type: [ResponseFixedItemDto] })
  fixedItems: ResponseFixedItemDto[];

  @ApiProperty({
    description:
      'S terkunci untuk periode ini (D-31); 0 tanpa target tabungan utama.',
    example: 1500000,
  })
  savingsTarget: number;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  primaryGoalId: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'F (D-03); `null` bila income null. Boleh negatif.',
    example: 3500000,
  })
  flexibleFund: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'max(0, P − T); `null` bila income null.',
  })
  maxRealistic: number | null;

  @ApiProperty({
    description: 'S > P − T (BR-5 terlampaui setelah P/T berubah).',
  })
  savingsRejected: boolean;

  @ApiProperty({ type: [ResponseAllocationDto] })
  allocations: ResponseAllocationDto[];

  @ApiProperty()
  allocationTotal: number;

  @ApiProperty({
    description:
      'Σ jatah > max(F, 0) (peringatan, tidak memblokir; D-11). `false` bila F null atau Σ jatah 0.',
  })
  overAllocated: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt: Date;
}
