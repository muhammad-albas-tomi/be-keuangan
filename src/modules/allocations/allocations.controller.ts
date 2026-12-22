import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiTags } from '@nestjs/swagger';
import { BaseSuccessResponse } from 'src/common/bases/base.response';
import { DetailSwaggerExample } from 'src/common/swagger/swagger-example.response';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ResponseBudgetDto } from '../budgets/dto/response-budget.dto';
import { AllocationsService } from './allocations.service';
import { MoveAllocationDto } from './dto/move-allocation.dto';
import { AllocationPathDto, SetAllocationDto } from './dto/set-allocation.dto';

/** Jatah/amplop periode berjalan (F06), kontrak §3.3 #15–#16. `userId` selalu dari token. */
@Controller('budgets/current/allocations')
@ApiTags('Allocations')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class AllocationsController {
  constructor(private readonly allocationsService: AllocationsService) {}

  // Didaftarkan sebelum `:categoryId` agar jelas bahwa `move` bukan id kategori.
  @Post('move')
  @HttpCode(HttpStatus.OK)
  @ApiBody({ type: MoveAllocationDto })
  @DetailSwaggerExample(
    ResponseBudgetDto,
    'Memindah jatah antar kategori fleksibel (atomik, Σ jatah tidak berubah)',
    {
      errors: {
        badRequest:
          '`allocationSameCategory`, `categoryNotFlexible`, `allocationInsufficient` (amount melebihi jatah asal)',
        notFound:
          '`budgetNotFound` (belum ada anggaran periode berjalan); `notFound` (kategori tidak ada atau milik pengguna lain)',
      },
    },
  )
  async move(
    @CurrentUser('id') userId: string,
    @Body() dto: MoveAllocationDto,
  ): Promise<BaseSuccessResponse<ResponseBudgetDto>> {
    return {
      data: await this.allocationsService.moveAllocation(
        userId,
        dto.fromCategoryId,
        dto.toCategoryId,
        dto.amount,
      ),
    };
  }

  @Put(':categoryId')
  @ApiBody({ type: SetAllocationDto })
  @DetailSwaggerExample(
    ResponseBudgetDto,
    'Menulis jatah kategori fleksibel (Σ jatah ≤ F). `amount: null` menghapus jatah',
    {
      errors: {
        badRequest:
          '`categoryNotFlexible`, `incomeRequired` (income null), `allocationExceedsFund` (Σ jatah > max(F, 0))',
        notFound:
          '`budgetNotFound` (belum ada anggaran periode berjalan); `notFound` (kategori tidak ada atau milik pengguna lain)',
      },
    },
  )
  async set(
    @CurrentUser('id') userId: string,
    @Param() path: AllocationPathDto,
    @Body() dto: SetAllocationDto,
  ): Promise<BaseSuccessResponse<ResponseBudgetDto>> {
    return {
      data: await this.allocationsService.setAllocation(
        userId,
        path.categoryId,
        dto.amount,
      ),
    };
  }
}
