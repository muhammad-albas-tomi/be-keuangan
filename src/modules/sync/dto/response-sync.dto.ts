import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { ErrorMeta } from 'src/common/bases/base.response';
import { Expose, Type } from 'class-transformer';
import { ResponseTransactionDto } from 'src/modules/transactions/dto/response-transaction.dto';
import {
  SYNC_STATUSES,
  type SyncStatus,
} from '../entities/sync-receipt.entity';

export class ResponseSyncErrorDto {
  @ApiProperty({ example: 'accountNotFound' })
  @Expose()
  code: string;

  @ApiProperty()
  @Expose()
  detail: string;

  @ApiProperty({ type: String, nullable: true, example: 'accountId' })
  @Expose()
  attr: string | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { oneOf: [{ type: 'number' }, { type: 'string' }] },
    description:
      'Data terstruktur pendamping error; key hanya ada bila error membawanya (mis. `goalUnrealistic` → `{ maxRealistic }`). Saat ini tidak ada error sinkron yang memakainya. Jangan mem-parse `detail`.',
    example: { maxRealistic: 5000000 },
  })
  @Expose()
  meta?: ErrorMeta;
}

/** `SyncResultDto` kontrak §3.2: satu per operasi permintaan, dengan urutan yang sama. */
export class ResponseSyncResultDto {
  @ApiProperty({
    description:
      'Dikembalikan apa adanya dari operasi (kosong bila bukan string).',
  })
  @Expose()
  clientId: string;

  @ApiProperty()
  @Expose()
  id: string;

  @ApiProperty({ enum: SYNC_STATUSES })
  @Expose()
  status: SyncStatus;

  @ApiProperty({
    type: ResponseTransactionDto,
    nullable: true,
    description:
      'Baris server terkini milik pengguna (termasuk tombstone); `null` bila tidak ada baris.',
  })
  @Expose()
  @Type(() => ResponseTransactionDto)
  transaction: ResponseTransactionDto | null;

  @ApiProperty({
    type: [ResponseSyncErrorDto],
    nullable: true,
    description: 'Hanya untuk `rejected`.',
  })
  @Expose()
  @Type(() => ResponseSyncErrorDto)
  errors: ResponseSyncErrorDto[] | null;
}

/** Respons push: envelope `{ data }` standar (kontrak §3.3 #21), satu hasil per operasi. */
export class ResponseSyncPushDto {
  @ApiProperty({ type: [ResponseSyncResultDto] })
  data: ResponseSyncResultDto[];
}

export class ResponseSyncPullMetaDto {
  @ApiProperty({
    description:
      '`syncSeq` baris terakhir halaman ini; bila halaman kosong, kursor masukan (atau `0` bila tanpa kursor).',
    example: '1042',
  })
  nextCursor: string;

  @ApiProperty({
    description:
      'Jumlah baris = `limit`: mungkin masih ada halaman berikutnya.',
  })
  hasMore: boolean;
}

/** Respons pull dengan `meta` kursor sendiri (pengecualian D-14, K-2). */
export class ResponseSyncPullDto {
  @ApiProperty({ type: [ResponseTransactionDto] })
  data: ResponseTransactionDto[];

  @ApiProperty({ type: ResponseSyncPullMetaDto })
  meta: ResponseSyncPullMetaDto;
}
