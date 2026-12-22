import { ApiProperty } from '@nestjs/swagger';
import { IsUUID, ValidateIf } from 'class-validator';
import { IsIntInRange } from 'src/modules/budgets/dto/int-range.decorator';

/** Param `:categoryId` rute jatah. */
export class AllocationPathDto {
  @IsUUID()
  @ApiProperty({ format: 'uuid' })
  categoryId: string;
}

/**
 * Body `PUT /budgets/current/allocations/:categoryId` (§3.3 #15). `amount` wajib dikirim:
 * `null` menghapus jatah, selain itu integer 1..MAX_SAFE (§3.6).
 */
export class SetAllocationDto {
  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
    description: 'Jatah kategori untuk periode berjalan. `null` = hapus jatah.',
  })
  @ValidateIf((_object: object, value: unknown) => value !== null)
  @IsIntInRange(1, Number.MAX_SAFE_INTEGER)
  amount: number | null;
}
