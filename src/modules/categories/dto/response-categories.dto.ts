import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import { CategoryKind } from '../enums/kind.enum';

/**
 * `CategoryDto` kontrak §2.2. Pakai dengan
 * `plainToInstance(ResponseCategoriesDto, category, { excludeExtraneousValues: true })`.
 */
export class ResponseCategoriesDto {
  @ApiProperty({ format: 'uuid' })
  @Expose()
  id: string;

  @ApiProperty({ example: 'Makan' })
  @Expose()
  name: string;

  @ApiProperty({ enum: CategoryKind, example: CategoryKind.FLEXIBLE })
  @Expose()
  kind: CategoryKind;

  @ApiProperty({ type: Number, nullable: true, minimum: 1, example: 1500000 })
  @Expose()
  monthlyLimit: number | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  @Expose()
  archivedAt: Date | null;

  @ApiProperty({ type: String, format: 'date-time' })
  @Expose()
  createdAt: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  @Expose()
  updatedAt: Date;
}
