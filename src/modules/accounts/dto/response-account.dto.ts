import { ApiProperty } from '@nestjs/swagger';
import { Expose, Transform } from 'class-transformer';
import { ACCOUNT_ICON_PATTERN } from '../entities/account.entity';
import { AccountType } from '../enums/account-type.enum';
import { IAccount } from '../interfaces/account.interface';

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
   * S1: selalu = `openingBalance` karena tabel transaksi belum ada.
   * S2 menggantinya dengan rumus F04-4: saldo awal + pemasukan − pengeluaran ± transfer.
   */
  @ApiProperty({
    description: 'Saldo terkini. Sprint 1: sama dengan openingBalance.',
    example: 150000,
  })
  @Expose()
  @Transform(
    ({ obj }: { obj: Pick<IAccount, 'openingBalance'> }) => obj.openingBalance,
  )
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
