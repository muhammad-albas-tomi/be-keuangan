import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiTags } from '@nestjs/swagger';
import { BaseSuccessResponse } from 'src/common/bases/base.response';
import { DetailSwaggerExample } from 'src/common/swagger/swagger-example.response';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BudgetsService } from './budgets.service';
import { ResponseBudgetDto } from './dto/response-budget.dto';
import { UpdateBudgetDto } from './dto/update-budget.dto';

/**
 * Anggaran periode berjalan (F02), kontrak §3.3 #13–#14. `userId` selalu dari token. Rute jatah
 * (`/budgets/current/allocations/*`) dimiliki BE-9.
 */
@Controller('budgets')
@ApiTags('Budgets')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class BudgetsController {
  constructor(private readonly budgetsService: BudgetsService) {}

  @Get('current')
  @DetailSwaggerExample(
    ResponseBudgetDto,
    'Anggaran periode berjalan (membuat periode baru dengan menyalin periode terakhir bila perlu). `data: null` = belum pernah ada anggaran',
    { nullable: true },
  )
  async findCurrent(
    @CurrentUser('id') userId: string,
  ): Promise<BaseSuccessResponse<ResponseBudgetDto | null>> {
    const budget = await this.budgetsService.findCurrent(userId);
    return {
      data: budget ? await this.budgetsService.toDto(userId, budget) : null,
    };
  }

  @Put('current')
  @ApiBody({ type: UpdateBudgetDto })
  @DetailSwaggerExample(
    ResponseBudgetDto,
    'Mengisi pendapatan (P) dan/atau mengganti seluruh tagihan tetap periode berjalan',
    {
      errors: {
        badRequest:
          'validasi field (`attr` berindeks untuk butir: `fixedItems[i].amount`, dst.); `fixedItemCategoryInvalid` (`fixedItems[i].categoryId` bukan kategori tetap milik pengguna)',
      },
    },
  )
  async updateCurrent(
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateBudgetDto,
  ): Promise<BaseSuccessResponse<ResponseBudgetDto>> {
    return { data: await this.budgetsService.updateCurrent(userId, dto) };
  }
}
