import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiExtraModels,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import type { Response } from 'express';
import { BaseSuccessResponse } from 'src/common/bases/base.response';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AuthThrottle } from '../auth/security/auth-throttle';
import { SessionService } from '../auth/session/session.service';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { ResponseMeDto } from './dto/response-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UsersService } from './users.service';

const ME_SCHEMA = {
  properties: { data: { $ref: getSchemaPath(ResponseMeDto) } },
};

const NOT_AUTHENTICATED =
  '`notAuthenticated` (tanpa Bearer) atau `tokenInvalid` (token rusak/kedaluwarsa, atau akun sudah dihapus)';

/** Profil dan akun pengguna yang sedang masuk (kontrak §2.3 #5–#7). Tanpa `:id`: id dari token. */
@Controller('me')
@ApiTags('Me')
@ApiBearerAuth()
@ApiExtraModels(ResponseMeDto)
@UseGuards(JwtAuthGuard)
export class MeController {
  constructor(
    private readonly usersService: UsersService,
    private readonly sessionService: SessionService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Mengambil profil pengguna' })
  @ApiOkResponse({ schema: ME_SCHEMA })
  @ApiUnauthorizedResponse({ description: NOT_AUTHENTICATED })
  async findMe(
    @CurrentUser('id') userId: string,
  ): Promise<BaseSuccessResponse<ResponseMeDto>> {
    const user = await this.usersService.findProfileOrFail(userId);
    return {
      data: plainToInstance(ResponseMeDto, user, {
        excludeExtraneousValues: true,
      }),
    };
  }

  @Patch()
  @ApiOperation({
    summary: 'Mengubah profil pengguna',
    description:
      '`timezone` berlaku mulai besok (D-06): zona berbeda dari zona efektif disimpan sebagai `pendingTimezone` ' +
      '(`effectiveOn` = besok menurut zona efektif; pending lama ditimpa) dan `timezone` di respons tidak berubah; ' +
      'zona yang sama dengan zona efektif menghapus pending. Field lain langsung berlaku.',
  })
  @ApiOkResponse({ schema: ME_SCHEMA })
  @ApiBadRequestResponse({
    description:
      '`validationError`: `isTimeZone`, `min`/`max`, `matches`, `whitelistValidation`, dst.',
  })
  @ApiUnauthorizedResponse({ description: NOT_AUTHENTICATED })
  @ApiConflictResponse({ description: '`usernameTaken`' })
  async updateMe(
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateUserDto,
  ): Promise<BaseSuccessResponse<ResponseMeDto>> {
    const user = await this.usersService.updateProfile(userId, dto);
    return {
      data: plainToInstance(ResponseMeDto, user, {
        excludeExtraneousValues: true,
      }),
    };
  }

  /**
   * Hapus akun permanen (D-20). `JwtAuthGuard` (level controller) berjalan lebih dulu daripada
   * `AuthThrottle()`, sehingga hanya request ber-Bearer yang dihitung throttle (per IP dan per
   * akun, supaya token curian dari banyak IP tidak bisa menebak sandi); guard berjalan sebelum
   * validasi body. Cookie refresh dihapus hanya bila penghapusan berhasil.
   */
  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @AuthThrottle({ perAccount: true })
  @ApiOperation({
    summary:
      'Hapus akun permanen (konfirmasi sandi); semua data pengguna ikut terhapus',
  })
  @ApiNoContentResponse({
    description: 'Akun terhapus; cookie refresh dihapus.',
  })
  @ApiBadRequestResponse({
    description:
      '`validationError`: `password` kosong/tidak ada, properti lain',
  })
  @ApiUnauthorizedResponse({
    description: '`reauthFailed` (sandi salah), ' + NOT_AUTHENTICATED,
  })
  @ApiTooManyRequestsResponse({ description: '`tooManyRequests`' })
  async deleteMe(
    @CurrentUser('id') userId: string,
    @Body() dto: DeleteAccountDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.usersService.deleteAccount(userId, dto.password);
    this.sessionService.clear(res);
  }
}
