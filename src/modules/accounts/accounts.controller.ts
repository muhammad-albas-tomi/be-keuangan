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
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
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
import { AccountsService } from './accounts.service';
import { CreateAccountDto } from './dto/create-account.dto';
import { FilteringAccountDto } from './dto/filtering-account.dto';
import { ResponseAccountDto } from './dto/response-account.dto';
import { UpdateAccountDto } from './dto/update-account.dto';
import { Account } from './entities/account.entity';

const toResponse = <T extends Account | Account[]>(accounts: T) =>
  plainToInstance(ResponseAccountDto, accounts, {
    excludeExtraneousValues: true,
  });

/**
 * Akun/dompet (F04), kontrak §2.3 #8–#10 dan S2 #20 (`DELETE`). Akun yang pernah dipakai
 * transaksi tidak bisa dihapus (409); arsipkan lewat `PATCH { archived: true }`. `userId`
 * selalu dari token; akun pengguna lain → 404.
 */
@Controller('accounts')
@ApiTags('Accounts')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class AccountsController {
  constructor(private readonly accountsService: AccountsService) {}

  @Post()
  @CreateSwaggerExample(
    CreateAccountDto,
    ResponseAccountDto,
    false,
    'Membuat akun/dompet',
  )
  async create(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateAccountDto,
  ): Promise<BaseSuccessResponse<ResponseAccountDto>> {
    const account = await this.accountsService.create(userId, dto);
    return { data: toResponse(account) };
  }

  @Get()
  @ListSwaggerExample(
    ResponseAccountDto,
    'Daftar akun/dompet (filter status, default active)',
  )
  async findAll(
    @CurrentUser('id') userId: string,
    @Query() query: FilteringAccountDto,
  ): Promise<BaseSuccessResponse<ResponseAccountDto>> {
    const { page, limit, isPaginate = true } = query;
    const [accounts, total] = await this.accountsService.findAll(userId, query);

    return {
      data: toResponse(accounts),
      meta: {
        page: isPaginate ? page : 1,
        totalPage: isPaginate ? Math.ceil(total / limit) : 1,
        totalData: total,
      },
    };
  }

  @Get(':id')
  @DetailSwaggerExample(ResponseAccountDto, 'Detail akun/dompet')
  async findOne(
    @CurrentUser('id') userId: string,
    @Param() { id }: PathParameterDto,
  ): Promise<BaseSuccessResponse<ResponseAccountDto>> {
    const account = await this.accountsService.findOne(userId, id);
    return { data: toResponse(account) };
  }

  @Patch(':id')
  @DetailSwaggerExample(
    ResponseAccountDto,
    'Ubah akun/dompet; arsip/buka arsip lewat archived',
  )
  async update(
    @CurrentUser('id') userId: string,
    @Param() { id }: PathParameterDto,
    @Body() dto: UpdateAccountDto,
  ): Promise<BaseSuccessResponse<ResponseAccountDto>> {
    const account = await this.accountsService.update(userId, id, dto);
    return { data: toResponse(account) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Hapus akun permanen; ditolak bila pernah dipakai transaksi atau dirujuk aturan berulang',
  })
  @ApiNoContentResponse({ description: 'Akun terhapus.' })
  @UnauthorizedSwaggerExample()
  @ApiNotFoundResponse({
    description: '`notFound`: akun tidak ada atau milik pengguna lain',
  })
  @ApiConflictResponse({
    description:
      '`accountHasTransactions`: ada transaksi (termasuk yang sudah dihapus) yang merujuk akun (dicek lebih dulu). ' +
      '`accountHasRecurringRules`: ada aturan transaksi berulang (aktif maupun dijeda) yang merujuk akun',
  })
  async remove(
    @CurrentUser('id') userId: string,
    @Param() { id }: PathParameterDto,
  ): Promise<void> {
    await this.accountsService.remove(userId, id);
  }
}
