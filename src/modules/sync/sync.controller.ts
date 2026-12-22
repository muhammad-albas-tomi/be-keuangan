import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { BaseSuccessResponse } from 'src/common/bases/base.response';
import { UnauthorizedSwaggerExample } from 'src/common/swagger/swagger-example.response';
import { ResponseTransactionDto } from 'src/modules/transactions/dto/response-transaction.dto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PullSyncQueryDto } from './dto/pull-sync-query.dto';
import { PushSyncDto } from './dto/push-sync.dto';
import {
  ResponseSyncPullDto,
  ResponseSyncPushDto,
  ResponseSyncResultDto,
} from './dto/response-sync.dto';
import { SyncService } from './sync.service';

const toTransaction = <T extends object>(transaction: T) =>
  plainToInstance(ResponseTransactionDto, transaction, {
    excludeExtraneousValues: true,
  });

/**
 * Sinkron transaksi (F05-6), kontrak §3.3 #21–#22: satu-satunya jalur tulis transaksi (D-36).
 * `userId` selalu dari token; baris pengguna lain tidak pernah keluar dari sini (D-15).
 */
@Controller('sync/transactions')
@ApiTags('Sync')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class SyncController {
  constructor(private readonly syncService: SyncService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Kirim batch operasi transaksi (1–100). Hasil per operasi, urutan sama dengan permintaan',
    description:
      'Setiap operasi diproses berurutan dalam transaksi DB sendiri; batch tidak atomik. `clientId` yang sudah pernah diproses dibalas `duplicate` (atau hasil awal `conflict`/`rejected`). Operasi yang salah menjadi `rejected` per operasi, bukan 400.',
  })
  @ApiOkResponse({ type: ResponseSyncPushDto })
  @UnauthorizedSwaggerExample()
  @ApiBadRequestResponse({
    description:
      'Hanya amplop: `operations` hilang, bukan array, kosong, atau lebih dari 100 (`isArray`/`arrayMinSize`/`arrayMaxSize`).',
  })
  async push(
    @CurrentUser('id') userId: string,
    @Body() dto: PushSyncDto,
  ): Promise<BaseSuccessResponse<ResponseSyncResultDto>> {
    const results = await this.syncService.push(userId, dto.operations);
    return {
      data: results.map(({ transaction, ...result }) => ({
        ...result,
        transaction: transaction ? toTransaction(transaction) : null,
      })),
    };
  }

  @Get()
  @ApiOperation({
    summary:
      'Tarik perubahan transaksi sejak kursor, urut `syncSeq`, termasuk tombstone',
  })
  @ApiOkResponse({ type: ResponseSyncPullDto })
  @UnauthorizedSwaggerExample()
  @ApiBadRequestResponse({
    description:
      '`cursorInvalid` bila kursor bukan keluaran server; limit 1–500.',
  })
  async pull(
    @CurrentUser('id') userId: string,
    @Query() { cursor, limit }: PullSyncQueryDto,
  ): Promise<ResponseSyncPullDto> {
    const { rows, nextCursor, hasMore } = await this.syncService.pull(
      userId,
      cursor,
      limit,
    );
    return {
      data: rows.map((row) => toTransaction(row)),
      meta: { nextCursor, hasMore },
    };
  }
}
