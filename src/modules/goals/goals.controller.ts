import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { BaseSuccessResponse } from 'src/common/bases/base.response';
import { PathParameterDto } from 'src/common/dto/path-paramater.dto';
import {
  CreateSwaggerExample,
  DetailSwaggerExample,
  ListSwaggerExample,
  UnauthorizedSwaggerExample,
} from 'src/common/swagger/swagger-example.response';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateGoalDto } from './dto/create-goal.dto';
import { FilteringGoalDto } from './dto/filtering-goal.dto';
import { ResponseGoalDto } from './dto/response-goal.dto';
import { UpdateGoalDto } from './dto/update-goal.dto';
import { GoalsService } from './goals.service';

/**
 * Target (F03), kontrak §3.3 #17–#19. `userId` selalu dari token; target pengguna lain → 404.
 * Maks 3 target aktif (409 `goalLimitReached`), tepat satu utama di antara yang aktif (D-12).
 */
@Controller('goals')
@ApiTags('Goals')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class GoalsController {
  constructor(private readonly goalsService: GoalsService) {}

  @Get()
  @ListSwaggerExample(
    ResponseGoalDto,
    'Daftar target (filter status, default active)',
  )
  async findAll(
    @CurrentUser('id') userId: string,
    @Query() query: FilteringGoalDto,
  ): Promise<BaseSuccessResponse<ResponseGoalDto>> {
    const { page, limit, isPaginate = true } = query;
    const [goals, total] = await this.goalsService.findAll(userId, query);

    return {
      data: goals,
      meta: {
        page: isPaginate ? page : 1,
        totalPage: isPaginate ? Math.ceil(total / limit) : 1,
        totalData: total,
      },
    };
  }

  @Post()
  @CreateSwaggerExample(
    CreateGoalDto,
    ResponseGoalDto,
    false,
    'Membuat target. Target aktif pertama otomatis menjadi utama',
    {
      badRequest:
        '`goalUnrealistic` (BR-5, `meta: { maxRealistic }` = nilai maksimum realistis, integer rupiah), `deadlineInPast`, `deadlineNotAllowed` (batas belanja bertenggat), `savedAmountNotAllowed`',
      conflict:
        '`goalLimitReached` (sudah 3 target aktif), `goalPrimaryConflict` (balapan target utama; coba lagi)',
    },
  )
  async create(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateGoalDto,
  ): Promise<BaseSuccessResponse<ResponseGoalDto>> {
    return { data: await this.goalsService.create(userId, dto) };
  }

  @Patch(':id')
  @DetailSwaggerExample(
    ResponseGoalDto,
    'Ubah target; `isPrimary: true` ganti utama, `archived` arsip/buka arsip',
    {
      errors: {
        badRequest:
          '`goalUnrealistic` (`meta: { maxRealistic }`), `deadlineInPast`, `deadlineNotAllowed`, `savedAmountNotAllowed`, `goalArchived` (`archived: true` + `isPrimary: true`)',
        notFound: '`notFound`: target tidak ada atau milik pengguna lain',
        conflict:
          '`goalLimitReached` (buka arsip di atas 3 aktif), `goalPrimaryConflict` (balapan target utama; coba lagi)',
      },
    },
  )
  async update(
    @CurrentUser('id') userId: string,
    @Param() { id }: PathParameterDto,
    @Body() dto: UpdateGoalDto,
  ): Promise<BaseSuccessResponse<ResponseGoalDto>> {
    return { data: await this.goalsService.update(userId, id, dto) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Hapus target permanen; bila utama, target aktif tertua dinaikkan menjadi utama',
  })
  @ApiNoContentResponse({ description: 'Target terhapus.' })
  @UnauthorizedSwaggerExample()
  @ApiNotFoundResponse({
    description: '`notFound`: target tidak ada atau milik pengguna lain',
  })
  async remove(
    @CurrentUser('id') userId: string,
    @Param() { id }: PathParameterDto,
  ): Promise<void> {
    await this.goalsService.remove(userId, id);
  }
}
