import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { IsIntInRange } from 'src/modules/budgets/dto/int-range.decorator';

/** Body `POST /budgets/current/allocations/move` (§3.3 #16). */
export class MoveAllocationDto {
  @IsUUID()
  @ApiProperty({ format: 'uuid' })
  fromCategoryId: string;

  @IsUUID()
  @ApiProperty({ format: 'uuid' })
  toCategoryId: string;

  @IsIntInRange(1, Number.MAX_SAFE_INTEGER)
  @ApiProperty({
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
    description: 'Dipindah dari jatah kategori asal; tidak boleh melebihinya.',
  })
  amount: number;
}
