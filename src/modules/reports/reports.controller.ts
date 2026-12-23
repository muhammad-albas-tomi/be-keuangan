import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { BaseSuccessResponse } from 'src/common/bases/base.response';
import {
  DetailSwaggerExample,
  UnauthorizedSwaggerExample,
} from 'src/common/swagger/swagger-example.response';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { FilteringMonthlyReportDto } from './dto/filtering-reports.dto';
import {
  ResponseMonthlyReportDto,
  ResponseReportPeriodDto,
} from './dto/response-reports.dto';
import { ReportsService } from './reports.service';

/** Laporan (F10-5), kontrak S4 §5 #38–#39. `userId` selalu dari token; hanya membaca. */
@Controller('reports')
@ApiTags('Reports')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get('periods')
  @ApiOperation({
    summary:
      'Periode anggaran ber-income milik pengguna, terbaru dulu (maks 24)',
  })
  @ApiExtraModels(ResponseReportPeriodDto)
  @ApiOkResponse({
    description: 'Success',
    schema: {
      properties: {
        data: {
          type: 'array',
          items: { $ref: getSchemaPath(ResponseReportPeriodDto) },
        },
      },
    },
  })
  @UnauthorizedSwaggerExample()
  async periods(
    @CurrentUser('id') userId: string,
  ): Promise<BaseSuccessResponse<ResponseReportPeriodDto>> {
    return {
      data: plainToInstance(
        ResponseReportPeriodDto,
        await this.reportsService.periods(userId),
        { excludeExtraneousValues: true },
      ),
    };
  }

  @Get('monthly')
  @DetailSwaggerExample(
    ResponseMonthlyReportDto,
    'Laporan satu periode (default periode ber-income terbaru). Periode berjalan = angka sementara s/d hari ini; tidak membuat anggaran',
    {
      errors: {
        badRequest:
          '`incomeRequired` (anggaran `periodStart` belum punya income); validasi `periodStart` (`isDateString`/`matches`)',
        notFound:
          '`budgetNotFound` (tidak ada anggaran pada `periodStart`, atau belum ada anggaran ber-income)',
      },
    },
  )
  async monthly(
    @CurrentUser('id') userId: string,
    @Query() { periodStart }: FilteringMonthlyReportDto,
  ): Promise<BaseSuccessResponse<ResponseMonthlyReportDto>> {
    return {
      data: plainToInstance(
        ResponseMonthlyReportDto,
        await this.reportsService.monthly(userId, periodStart),
        { excludeExtraneousValues: true },
      ),
    };
  }
}
