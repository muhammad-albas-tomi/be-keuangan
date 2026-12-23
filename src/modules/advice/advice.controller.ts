import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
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
import { PathParameterDto } from 'src/common/dto/path-paramater.dto';
import {
  DetailSwaggerExample,
  UnauthorizedSwaggerExample,
} from 'src/common/swagger/swagger-example.response';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdviceService } from './advice.service';
import { AdviceFeedbackDto } from './dto/advice-feedback.dto';
import { ResponseAdviceDto } from './dto/response-advice.dto';
import { AdviceLog } from './entities/advice-log.entity';

const toResponse = <T extends AdviceLog | AdviceLog[]>(advice: T) =>
  plainToInstance(ResponseAdviceDto, advice, {
    excludeExtraneousValues: true,
  });

/**
 * Saran (F09), kontrak S4 §4 #36–#37. Saran dibuat worker (`AdviceService.evaluate`), bukan
 * endpoint. `userId` selalu dari token; saran pengguna lain → 404.
 */
@Controller('advice')
@ApiTags('Advice')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class AdviceController {
  constructor(private readonly adviceService: AdviceService) {}

  @Get()
  @ApiOperation({
    summary:
      'Saran hari ini (zona pengguna), maks 2, terbaru dulu (seri: prioritas R05, R01, R03, R04, R02)',
  })
  @ApiExtraModels(ResponseAdviceDto)
  @ApiOkResponse({
    description: 'Success',
    schema: {
      properties: {
        data: {
          type: 'array',
          items: { $ref: getSchemaPath(ResponseAdviceDto) },
        },
      },
    },
  })
  @UnauthorizedSwaggerExample()
  async findToday(
    @CurrentUser('id') userId: string,
  ): Promise<BaseSuccessResponse<ResponseAdviceDto>> {
    return {
      data: toResponse(await this.adviceService.findToday(userId)),
    };
  }

  @Post(':id/feedback')
  @HttpCode(HttpStatus.OK)
  @DetailSwaggerExample(
    ResponseAdviceDto,
    'Umpan balik saran; memanggil lagi menimpa nilai sebelumnya',
    {
      errors: {
        badRequest:
          '`isUuid` (`attr: id`); `isIn` (`attr: feedback`, selain `helpful`/`not_helpful`); `whitelistValidation` (field lain)',
        notFound:
          '`notFound` (`attr: id`): saran tidak ada atau milik pengguna lain',
      },
    },
  )
  async feedback(
    @CurrentUser('id') userId: string,
    @Param() { id }: PathParameterDto,
    @Body() { feedback }: AdviceFeedbackDto,
  ): Promise<BaseSuccessResponse<ResponseAdviceDto>> {
    const advice = await this.adviceService.setFeedback(userId, id, feedback);
    return { data: toResponse(advice) };
  }
}
