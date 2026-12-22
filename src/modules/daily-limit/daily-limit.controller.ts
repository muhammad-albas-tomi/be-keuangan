import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { BaseSuccessResponse } from 'src/common/bases/base.response';
import { DetailSwaggerExample } from 'src/common/swagger/swagger-example.response';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DailyLimitService } from './daily-limit.service';
import { FilteringDailyLimitDto } from './dto/filtering-daily-limit.dto';
import { ResponseDailyLimitDto } from './dto/response-daily-limit.dto';

/** Batas harian (F07), kontrak S3 §2 #23. `userId` selalu dari token. */
@Controller('daily-limit')
@ApiTags('Daily Limit')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class DailyLimitController {
  constructor(private readonly dailyLimitService: DailyLimitService) {}

  @Get()
  @DetailSwaggerExample(
    ResponseDailyLimitDto,
    'Batas harian pada `date` (default hari ini, zona pengguna): hari ini dihitung live (membuat periode berjalan bila perlu), tanggal lampau dari snapshot',
    {
      errors: {
        badRequest:
          '`dateInFuture` (`attr: date`, setelah hari ini); `incomeRequired` (income periode berjalan belum diisi); validasi `date`: `isDateString`/`matches` (bukan `YYYY-MM-DD` kalender valid), `minDate` (< 2000-01-01)',
        notFound:
          '`budgetNotFound` (hari ini, belum pernah ada anggaran); `snapshotNotFound` (`attr: date`, tanggal lampau tanpa snapshot)',
      },
    },
  )
  async find(
    @CurrentUser('id') userId: string,
    @Query() { date }: FilteringDailyLimitDto,
  ): Promise<BaseSuccessResponse<ResponseDailyLimitDto>> {
    return { data: await this.dailyLimitService.find(userId, date) };
  }
}
