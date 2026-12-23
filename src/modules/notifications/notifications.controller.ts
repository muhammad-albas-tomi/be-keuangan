import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Res,
  Type,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { BaseSuccessResponse } from 'src/common/bases/base.response';
import { UnauthorizedSwaggerExample } from 'src/common/swagger/swagger-example.response';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AuthThrottle } from '../auth/security/auth-throttle';
import { UpdateNotificationSettingsDto } from './dto/notification-settings.dto';
import {
  CreatePushSubscriptionDto,
  DeletePushSubscriptionDto,
} from './dto/push-subscription.dto';
import {
  ResponseNotificationSettingsDto,
  ResponsePushConfigDto,
  ResponsePushSubscriptionDto,
  ResponseTestNotificationDto,
} from './dto/response-notifications.dto';
import { NotificationsService } from './notifications.service';

const dataSchema = (model: Type<unknown>) => ({
  properties: { data: { $ref: getSchemaPath(model) } },
});

const PUSH_NOT_CONFIGURED =
  '`pushNotConfigured`: `VAPID_*` tidak diisi di server';

/**
 * Notifikasi (F10-2, F10-3), kontrak S4 §2 #30–#35. Semua rute butuh JWT; `userId` dari token.
 */
@Controller()
@ApiTags('Notifications')
@ApiBearerAuth()
@ApiExtraModels(
  ResponseNotificationSettingsDto,
  ResponsePushConfigDto,
  ResponsePushSubscriptionDto,
  ResponseTestNotificationDto,
)
@UnauthorizedSwaggerExample()
@UseGuards(JwtAuthGuard)
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get('push/config')
  @ApiOperation({ summary: 'Kunci publik VAPID untuk berlangganan Web Push' })
  @ApiOkResponse({ schema: dataSchema(ResponsePushConfigDto) })
  getPushConfig(): BaseSuccessResponse<ResponsePushConfigDto> {
    return { data: this.notificationsService.getPushConfig() };
  }

  @Get('me/notification-settings')
  @ApiOperation({
    summary: 'Pengaturan notifikasi (default bila belum pernah diubah)',
  })
  @ApiOkResponse({ schema: dataSchema(ResponseNotificationSettingsDto) })
  async getSettings(
    @CurrentUser('id') userId: string,
  ): Promise<BaseSuccessResponse<ResponseNotificationSettingsDto>> {
    return { data: await this.notificationsService.getSettings(userId) };
  }

  @Put('me/notification-settings')
  @ApiOperation({
    summary: 'Ganti seluruh pengaturan notifikasi (semua field wajib)',
  })
  @ApiOkResponse({ schema: dataSchema(ResponseNotificationSettingsDto) })
  @ApiBadRequestResponse({
    description:
      '`validationError`: `isDefined`, `isBoolean` (bukan boolean asli), `isInt`/`min`/`max` (`summaryHour` bukan bilangan bulat 0..23), `whitelistValidation`',
  })
  async updateSettings(
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateNotificationSettingsDto,
  ): Promise<BaseSuccessResponse<ResponseNotificationSettingsDto>> {
    return {
      data: await this.notificationsService.updateSettings(userId, dto),
    };
  }

  @Post('me/push-subscriptions')
  @ApiOperation({
    summary:
      'Daftarkan langganan Web Push perangkat ini (upsert per endpoint, maks 10 per pengguna)',
    description:
      'Endpoint yang sudah ada diperbarui dan dipindahkan ke pengguna ini (200). Melebihi 10 → langganan yang paling lama tidak didaftarkan ulang dihapus.',
  })
  @ApiBody({ type: CreatePushSubscriptionDto })
  @ApiCreatedResponse({
    description: 'Endpoint baru',
    schema: dataSchema(ResponsePushSubscriptionDto),
  })
  @ApiOkResponse({
    description: 'Endpoint sudah ada: diperbarui/dipindahkan',
    schema: dataSchema(ResponsePushSubscriptionDto),
  })
  @ApiBadRequestResponse({
    description:
      '`pushEndpointNotAllowed` (`attr: endpoint`, bukan https/host tidak diizinkan/kredensial/port lain); `isPushKeys`, `maxLength`, `whitelistValidation`, dst.',
  })
  @ApiServiceUnavailableResponse({ description: PUSH_NOT_CONFIGURED })
  async subscribe(
    @CurrentUser('id') userId: string,
    @Body() dto: CreatePushSubscriptionDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<BaseSuccessResponse<ResponsePushSubscriptionDto>> {
    const { subscription, created } = await this.notificationsService.subscribe(
      userId,
      dto,
    );
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return { data: subscription };
  }

  @Delete('me/push-subscriptions')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Hapus langganan perangkat ini (idempoten; hanya milik pengguna ini)',
  })
  @ApiBody({ type: DeletePushSubscriptionDto })
  @ApiNoContentResponse({
    description: 'Terhapus, atau memang tidak ada/milik pengguna lain',
  })
  @ApiBadRequestResponse({ description: '`validationError` pada `endpoint`' })
  async unsubscribe(
    @CurrentUser('id') userId: string,
    @Body() { endpoint }: DeletePushSubscriptionDto,
  ): Promise<void> {
    await this.notificationsService.unsubscribe(userId, endpoint);
  }

  /**
   * Dibatasi per IP dan per akun (D-67): `JwtAuthGuard` (level controller) berjalan lebih dulu, jadi
   * request tanpa token → 401 dan tidak dihitung; lewat batas → 429 tanpa mengirim apa pun.
   */
  @Post('me/notifications/test')
  @HttpCode(HttpStatus.OK)
  @AuthThrottle({ perAccount: true })
  @ApiOperation({
    summary: 'Kirim notifikasi uji ke semua langganan pengguna',
  })
  @ApiOkResponse({ schema: dataSchema(ResponseTestNotificationDto) })
  @ApiConflictResponse({
    description: '`noPushSubscription`: belum ada langganan',
  })
  @ApiTooManyRequestsResponse({
    description:
      '`tooManyRequests` + `Retry-After`: > 10 permintaan per menit per akun atau per IP; tidak ada yang dikirim',
  })
  @ApiServiceUnavailableResponse({ description: PUSH_NOT_CONFIGURED })
  async sendTest(
    @CurrentUser('id') userId: string,
  ): Promise<BaseSuccessResponse<ResponseTestNotificationDto>> {
    return { data: await this.notificationsService.sendTest(userId) };
  }
}
