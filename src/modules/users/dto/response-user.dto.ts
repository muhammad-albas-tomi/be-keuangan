import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';

/**
 * `UserDto` kontrak §2.2. Pakai dengan
 * `plainToInstance(ResponseUserDto, user, { excludeExtraneousValues: true })`;
 * hanya field ber-`@Expose` yang keluar, jadi `passwordHash` tidak pernah terekspos.
 */
export class ResponseUserDto {
  @ApiProperty({ format: 'uuid' })
  @Expose()
  id: string;

  @ApiProperty({ example: 'budi@example.com' })
  @Expose()
  email: string;

  @ApiProperty({ example: 'budi_santoso', pattern: '^[a-z0-9_.]{3,30}$' })
  @Expose()
  username: string;

  @ApiProperty({ example: 'Budi Santoso' })
  @Expose()
  name: string;

  @ApiProperty({ example: 'Asia/Jakarta' })
  @Expose()
  timezone: string;

  @ApiProperty({ minimum: 1, maximum: 31, example: 1 })
  @Expose()
  periodStartDay: number;

  @ApiProperty({ type: String, format: 'date-time' })
  @Expose()
  createdAt: Date;
}
