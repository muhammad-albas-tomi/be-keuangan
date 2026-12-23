import { Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { UnauthorizedSwaggerExample } from 'src/common/swagger/swagger-example.response';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AuthThrottle } from '../auth/security/auth-throttle';
import { FilteringExportsDto } from './dto/filtering-exports.dto';
import { ExportsService } from './exports.service';

/**
 * Ekspor (F10-6), kontrak S4 §6 #40. `userId` selalu dari token. `JwtAuthGuard` (level controller)
 * berjalan sebelum throttle, jadi request tanpa token → 401 dan tidak dihitung (D-67).
 */
@Controller('exports')
@ApiTags('Exports')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class ExportsController {
  constructor(private readonly exportsService: ExportsService) {}

  @Get('transactions.csv')
  @AuthThrottle({ perAccount: true })
  @ApiOperation({
    summary:
      'Transaksi tidak terhapus dengan `occurredOn` di [from, to] sebagai CSV (BOM UTF-8, CRLF), urut occurredOn, occurredAt, id. Default rentang = periode berjalan',
  })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description:
      'Berkas CSV. Kolom: tanggal, waktu, jenis, sumber, akun, akun_tujuan, kategori, nominal, catatan, id',
    content: { 'text/csv': { schema: { type: 'string' } } },
    headers: {
      'Content-Disposition': {
        description: '`attachment; filename="transaksi-<from>-<to>.csv"`',
        schema: { type: 'string' },
      },
      'Cache-Control': {
        description: '`no-store`',
        schema: { type: 'string' },
      },
    },
  })
  @UnauthorizedSwaggerExample()
  @ApiBadRequestResponse({
    description:
      '`dateRangeInvalid` (`attr: to`, `to` < `from` atau > 366 hari inklusif); `exportTooLarge` (> 50.000 baris); validasi `from`/`to` (`isDateString`/`matches`)',
  })
  @ApiTooManyRequestsResponse({
    description:
      '`tooManyRequests`: > 10 permintaan per menit per akun atau per IP (+ `Retry-After`), atau sudah ada 1 ekspor berjalan untuk akun ini / 3 di server (tanpa `Retry-After`). JSON, sebelum header CSV',
  })
  async transactionsCsv(
    @CurrentUser('id') userId: string,
    @Query() query: FilteringExportsDto,
    @Res() res: Response,
  ): Promise<void> {
    await this.exportsService.exportTransactions(
      userId,
      query,
      ({ from, to }) =>
        res.status(200).set({
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="transaksi-${from}-${to}.csv"`,
          'Cache-Control': 'no-store',
        }),
    );
  }
}
