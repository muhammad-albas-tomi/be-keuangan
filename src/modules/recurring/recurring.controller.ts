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
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiExtraModels,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  getSchemaPath,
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
import { CreateRecurringDto } from './dto/create-recurring.dto';
import {
  FilteringRecurringDto,
  UpcomingRecurringDto,
} from './dto/filtering-recurring.dto';
import {
  ResponseRecurringRuleDto,
  ResponseRecurringUpcomingDto,
} from './dto/response-recurring.dto';
import { UpdateRecurringDto } from './dto/update-recurring.dto';
import { RecurringService } from './recurring.service';

const RULE_BAD_REQUEST =
  '`validationError` per field; `startOnInPast` (`attr: startOn`); `scheduleFieldInvalid` (`attr: dayOfWeek|dayOfMonth`, kombinasi dengan `frequency` salah); `categoryRequired` / `categoryNotAllowed` (`attr: categoryId`, expense tanpa kategori / income berkategori); `accountNotFound` (`attr: accountId`) / `categoryNotFound` (`attr: categoryId`): bukan milik pengguna';

/**
 * Transaksi berulang (F08), kontrak S3 §3 #24–#28. `userId` selalu dari token; aturan pengguna
 * lain → 404. Rute `upcoming` didaftarkan sebelum `:id`.
 */
@Controller('recurring')
@ApiTags('Recurring')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class RecurringController {
  constructor(private readonly recurringService: RecurringService) {}

  @Get()
  @ListSwaggerExample(
    ResponseRecurringRuleDto,
    'Daftar aturan berulang (filter status, default all; orderBy createdAt|name|nextRunOn)',
  )
  // Deskripsi `orderBy` bawaan `QueryParameterDto` menyebut whitelist umum (`createdAt`, `name`).
  @ApiQuery({
    name: 'orderBy',
    required: false,
    description:
      'Field:arah dipisah koma. Field yang diterima: `createdAt`, `name`, `nextRunOn` (lainnya → 400 `isIn`). Default `createdAt:DESC`.',
    example: 'nextRunOn:ASC',
    schema: {
      type: 'string',
      pattern:
        '^[a-zA-Z_][a-zA-Z0-9_]*:(ASC|DESC)(?:,[a-zA-Z_][a-zA-Z0-9_]*:(ASC|DESC))*$',
    },
  })
  async findAll(
    @CurrentUser('id') userId: string,
    @Query() query: FilteringRecurringDto,
  ): Promise<BaseSuccessResponse<ResponseRecurringRuleDto>> {
    const { page, limit, isPaginate = true } = query;
    const [rules, total] = await this.recurringService.findAll(userId, query);

    return {
      data: rules,
      meta: {
        page: isPaginate ? page : 1,
        totalPage: isPaginate ? Math.ceil(total / limit) : 1,
        totalData: total,
      },
    };
  }

  @Get('upcoming')
  @ApiOperation({
    summary:
      'Jatuh tempo berikutnya per aturan aktif dalam `days` hari mulai hari ini (zona pengguna), urut dueOn lalu name',
  })
  @ApiExtraModels(ResponseRecurringUpcomingDto)
  @ApiOkResponse({
    description: 'Success',
    schema: {
      properties: {
        data: {
          type: 'array',
          items: { $ref: getSchemaPath(ResponseRecurringUpcomingDto) },
        },
      },
    },
  })
  @UnauthorizedSwaggerExample()
  @ApiBadRequestResponse({
    description: '`days` bukan bilangan bulat 1–31',
  })
  async upcoming(
    @CurrentUser('id') userId: string,
    @Query() { days }: UpcomingRecurringDto,
  ): Promise<BaseSuccessResponse<ResponseRecurringUpcomingDto>> {
    return { data: await this.recurringService.upcoming(userId, days) };
  }

  @Post()
  @CreateSwaggerExample(
    CreateRecurringDto,
    ResponseRecurringRuleDto,
    false,
    'Membuat aturan berulang; nextRunOn = kemunculan pertama ≥ startOn',
    {
      badRequest: RULE_BAD_REQUEST,
      conflict:
        '`recurringLimitReached` (sudah 50 aturan, aktif maupun dijeda)',
    },
  )
  async create(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateRecurringDto,
  ): Promise<BaseSuccessResponse<ResponseRecurringRuleDto>> {
    return { data: await this.recurringService.create(userId, dto) };
  }

  @Patch(':id')
  @DetailSwaggerExample(
    ResponseRecurringRuleDto,
    'Ubah aturan (hanya ke depan); `paused` jeda/lanjut tanpa membuat kemunculan yang terlewat',
    {
      errors: {
        badRequest: `${RULE_BAD_REQUEST}; \`recurringTypeImmutable\` (\`attr: type\`, type berbeda dari aturan)`,
        notFound: '`notFound`: aturan tidak ada atau milik pengguna lain',
      },
    },
  )
  async update(
    @CurrentUser('id') userId: string,
    @Param() { id }: PathParameterDto,
    @Body() dto: UpdateRecurringDto,
  ): Promise<BaseSuccessResponse<ResponseRecurringRuleDto>> {
    return { data: await this.recurringService.update(userId, id, dto) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Hapus aturan permanen; transaksi yang sudah dibuat dari aturan ini tetap ada',
  })
  @ApiNoContentResponse({ description: 'Aturan terhapus.' })
  @UnauthorizedSwaggerExample()
  @ApiNotFoundResponse({
    description: '`notFound`: aturan tidak ada atau milik pengguna lain',
  })
  async remove(
    @CurrentUser('id') userId: string,
    @Param() { id }: PathParameterDto,
  ): Promise<void> {
    await this.recurringService.remove(userId, id);
  }
}
