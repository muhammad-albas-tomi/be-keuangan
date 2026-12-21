import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import { ACCOUNT_ICON_PATTERN } from '../entities/account.entity';
import { AccountType } from '../enums/account-type.enum';

/**
 * `AccountDto` kontrak §2.2. Pakai dengan
 * `plainToInstance(ResponseAccountDto, account, { excludeExtraneousValues: true })`.
 */
export class ResponseAccountDto {
  @ApiProperty({ format: 'uuid' })
  @Expose()
  id: string;

  @ApiProperty({ example: 'Dompet' })
  @Expose()
  name: string;

  @ApiProperty({ enum: AccountType, example: AccountType.CASH })
  @Expose()
  type: AccountType;

  @ApiProperty({ pattern: ACCOUNT_ICON_PATTERN.source, example: 'wallet' })
  @Expose()
  icon: string;

  @ApiProperty({ minimum: 0, example: 150000 })
  @Expose()
  openingBalance: number;

  /**
   * Rumus F04-4: saldo awal + pemasukan − pengeluaran − transfer keluar + transfer masuk,
   * dari transaksi yang belum dihapus (penyesuaian = pemasukan/pengeluaran). Dihitung
   * `AccountsService` dan dipasang ke entitas sebelum transformasi; bukan kolom DB.
   */
  @ApiProperty({
    description:
      'Saldo terkini (F04-4): openingBalance + pemasukan − pengeluaran ± transfer.',
    example: 150000,
  })
  @Expose()
  balance: number;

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
