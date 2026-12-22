import { ApiProperty } from '@nestjs/swagger';
import { TransactionInputDto } from 'src/modules/transactions/dto/transaction-input.dto';

/**
 * Hanya untuk dokumentasi OpenAPI (kontrak §3.2 `SyncOperation`). `PushSyncDto.operations`
 * sengaja tidak divalidasi bersarang (satu operasi rusak menjadi `rejected`, D-27), jadi
 * kelas-kelas ini tidak dipakai pipe validasi maupun kode runtime.
 */
export class SyncUpsertOperationDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Id operasi (idempotensi, K-3).',
  })
  clientId: string;

  @ApiProperty({ format: 'uuid', description: 'Id transaksi, dibuat klien.' })
  id: string;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 1,
    description:
      '`null` = create. Selain itu versi terakhir yang diketahui klien (update).',
  })
  baseVersion: number | null;

  @ApiProperty({
    type: TransactionInputDto,
    description: 'Keadaan penuh transaksi (bukan patch).',
  })
  data: TransactionInputDto;
}

export class SyncDeleteOperationDto {
  @ApiProperty({ format: 'uuid' })
  clientId: string;

  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 1,
    description: 'Diabaikan untuk hapus (hapus menang).',
  })
  baseVersion: number | null;

  @ApiProperty({ type: Boolean, enum: [true] })
  deleted: true;
}
