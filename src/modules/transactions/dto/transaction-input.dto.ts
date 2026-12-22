import { ApiProperty } from '@nestjs/swagger';
import { TRANSACTION_NOTE_MAX_LENGTH } from '../entities/transaction.entity';
import { TransactionSource } from '../enums/transaction-source.enum';
import { TransactionType } from '../enums/transaction-type.enum';
import {
  IsEntityId,
  IsNullableField,
  IsOccurredAt,
  IsOccurredOn,
  IsTransactionAmount,
  IsTransactionNote,
  IsTransactionSource,
  IsTransactionType,
} from './transaction-field.decorators';

/**
 * `TransactionInput` kontrak §3.2: keadaan **penuh** transaksi (bukan patch). Setiap field wajib
 * ada; `toAccountId`, `categoryId`, dan `note` boleh `null`. Properti lain (`userId`, `version`,
 * `syncSeq`, `deletedAt`, …) → `whitelistValidation`. Kombinasi antarfield dan kepemilikan
 * relasi diperiksa `TransactionWriter` setelah DTO ini valid.
 */
export class TransactionInputDto {
  @ApiProperty({ enum: TransactionType })
  @IsTransactionType()
  type: TransactionType;

  @ApiProperty({
    enum: TransactionSource,
    description:
      'Create dari sinkron hanya `manual`/`adjustment` (`recurring` → `sourceNotAllowed`). Update wajib sama dengan sumber baris di server (selain itu `sourceImmutable`).',
  })
  @IsTransactionSource()
  source: TransactionSource;

  @ApiProperty({ format: 'uuid' })
  @IsEntityId()
  accountId: string;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Akun tujuan; wajib untuk transfer, null selain itu',
  })
  @IsNullableField()
  @IsEntityId()
  toAccountId: string | null;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Wajib untuk pengeluaran manual dan berulang; null untuk pemasukan, transfer, dan penyesuaian',
  })
  @IsNullableField()
  @IsEntityId()
  categoryId: string | null;

  @ApiProperty({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
  @IsTransactionAmount()
  amount: number;

  @ApiProperty({
    example: '2026-12-21',
    description:
      'Tanggal anggaran lokal pengguna; ≥ 2000-01-01 dan ≤ hari ini + 1',
  })
  @IsOccurredOn()
  occurredOn: string;

  @ApiProperty({
    example: '2026-12-21T12:30:00+07:00',
    description: 'ISO 8601 ber-offset; hanya untuk urutan dalam hari',
  })
  @IsOccurredAt()
  occurredAt: string;

  @ApiProperty({
    nullable: true,
    maxLength: TRANSACTION_NOTE_MAX_LENGTH,
    description: 'Di-trim; string kosong menjadi null',
  })
  @IsTransactionNote()
  note: string | null;
}
