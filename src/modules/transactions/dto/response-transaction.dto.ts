import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import { TransactionSource } from '../enums/transaction-source.enum';
import { TransactionType } from '../enums/transaction-type.enum';

/**
 * `TransactionDto` kontrak §3.2. Pakai dengan
 * `plainToInstance(ResponseTransactionDto, transaction, { excludeExtraneousValues: true })`.
 * Berbeda dengan entitas, `deletedAt` ikut keluar: tombstone harus sampai ke klien (D-17).
 * `occurredAt` diisi pemanggil dengan `zonedIsoFormatter(users.timezone)` (bukan `Date`).
 */
export class ResponseTransactionDto {
  @ApiProperty({ format: 'uuid' })
  @Expose()
  id: string;

  @ApiProperty({ format: 'uuid' })
  @Expose()
  clientId: string;

  @ApiProperty({ enum: TransactionType })
  @Expose()
  type: TransactionType;

  @ApiProperty({ enum: TransactionSource })
  @Expose()
  source: TransactionSource;

  @ApiProperty({ format: 'uuid' })
  @Expose()
  accountId: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  @Expose()
  toAccountId: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  @Expose()
  categoryId: string | null;

  @ApiProperty({ minimum: 1, example: 25000 })
  @Expose()
  amount: number;

  @ApiProperty({ example: '2026-12-21' })
  @Expose()
  occurredOn: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2026-12-21T12:30:00.000+07:00',
    description:
      'Instan yang sama dengan masukan, ditulis dengan offset zona waktu profil pengguna (`users.timezone`) pada instan itu, bukan `Z` dan bukan offset perangkat asli.',
  })
  @Expose()
  occurredAt: string;

  @ApiProperty({ type: String, nullable: true })
  @Expose()
  note: string | null;

  @ApiProperty({ minimum: 1 })
  @Expose()
  version: number;

  @ApiProperty({ type: String, format: 'date-time' })
  @Expose()
  createdAt: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  @Expose()
  updatedAt: Date;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  @Expose()
  deletedAt: Date | null;
}
