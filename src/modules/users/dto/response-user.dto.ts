import { ApiProperty } from '@nestjs/swagger';
import { Expose, Transform } from 'class-transformer';
import type { User } from '../entities/user.entity';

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

/** Zona waktu yang menunggu diterapkan worker (kontrak S3 §5, D-06). */
export class PendingTimezoneDto {
  @ApiProperty({ example: 'America/New_York', description: 'Zona IANA baru' })
  timezone: string;

  @ApiProperty({
    format: 'date',
    example: '2026-12-23',
    description:
      'Tanggal lokal mulai berlaku: besok menurut zona efektif saat diminta',
  })
  effectiveOn: string;
}

/**
 * `MeDto` (kontrak S3 §5) untuk `GET /me` dan `PATCH /me`: `UserDto` ditambah `pendingTimezone`.
 * Sesi auth (`AuthSessionDto.user`) tetap `ResponseUserDto`.
 */
export class ResponseMeDto extends ResponseUserDto {
  @ApiProperty({
    type: PendingTimezoneDto,
    nullable: true,
    description:
      'Ganti zona waktu yang belum berlaku; `timezone` tetap zona efektif sampai worker menerapkannya',
  })
  @Expose()
  @Transform(({ obj }: { obj: User }) =>
    obj.pendingTimezone
      ? {
          timezone: obj.pendingTimezone,
          effectiveOn: obj.pendingTimezoneEffectiveOn,
        }
      : null,
  )
  pendingTimezone: PendingTimezoneDto | null;
}
