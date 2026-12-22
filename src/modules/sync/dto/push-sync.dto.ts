import { ApiExtraModels, ApiProperty, getSchemaPath } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray } from 'class-validator';
import {
  SyncDeleteOperationDto,
  SyncUpsertOperationDto,
} from './sync-operation-doc.dto';

export const SYNC_PUSH_MAX_OPERATIONS = 100;

/**
 * Body `POST /sync/transactions` (kontrak §3.3 #21). **Hanya amplop** yang divalidasi di sini:
 * `operations` array berisi 1–100 elemen. Isi tiap operasi sengaja tidak divalidasi pipe global
 * (tanpa `ValidateNested`, jadi tidak ada whitelist bersarang): satu operasi yang rusak harus
 * menjadi hasil `rejected` miliknya sendiri, bukan 400 yang menolak seluruh batch dan membuat
 * antrean klien macet (D-27). Validasi per operasi dikerjakan `TransactionWriter`.
 *
 * Urutan dekorator: yang paling bawah diperiksa lebih dulu (`isArray` mendahului `arrayMinSize`).
 */
@ApiExtraModels(SyncUpsertOperationDto, SyncDeleteOperationDto)
export class PushSyncDto {
  @ApiProperty({
    type: 'array',
    items: {
      oneOf: [
        { $ref: getSchemaPath(SyncUpsertOperationDto) },
        { $ref: getSchemaPath(SyncDeleteOperationDto) },
      ],
    },
    minItems: 1,
    maxItems: SYNC_PUSH_MAX_OPERATIONS,
    description:
      'Operasi diproses berurutan; hasil dikembalikan dengan urutan yang sama. Create: `{ clientId, id, baseVersion: null, data }`. Update: `{ clientId, id, baseVersion, data }` (keadaan penuh). Hapus: `{ clientId, id, baseVersion, deleted: true }`.',
  })
  @ArrayMaxSize(SYNC_PUSH_MAX_OPERATIONS)
  @ArrayMinSize(1)
  @IsArray()
  operations: unknown[];
}
