import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { BaseSuccessResponse } from 'src/common/bases/base.response';
import { DetailSwaggerExample } from 'src/common/swagger/swagger-example.response';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ResponseUserDto } from './dto/response-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UsersService } from './users.service';

/** Profil pengguna yang sedang masuk (kontrak §2.3 #5–#6). Tanpa `:id`: id dari token. */
@Controller('me')
@ApiTags('Me')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class MeController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @DetailSwaggerExample(ResponseUserDto, 'Mengambil profil pengguna')
  async findMe(
    @CurrentUser('id') userId: string,
  ): Promise<BaseSuccessResponse<ResponseUserDto>> {
    const user = await this.usersService.findProfileOrFail(userId);
    return {
      data: plainToInstance(ResponseUserDto, user, {
        excludeExtraneousValues: true,
      }),
    };
  }

  @Patch()
  @DetailSwaggerExample(ResponseUserDto, 'Mengubah profil pengguna')
  async updateMe(
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateUserDto,
  ): Promise<BaseSuccessResponse<ResponseUserDto>> {
    const user = await this.usersService.updateProfile(userId, dto);
    return {
      data: plainToInstance(ResponseUserDto, user, {
        excludeExtraneousValues: true,
      }),
    };
  }
}
