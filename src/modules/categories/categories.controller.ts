import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { BaseSuccessResponse } from 'src/common/bases/base.response';
import { PathParameterDto } from 'src/common/dto/path-paramater.dto';
import {
  CreateSwaggerExample,
  DetailSwaggerExample,
  ListSwaggerExample,
} from 'src/common/swagger/swagger-example.response';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CategoriesService } from './categories.service';
import { CreateCategoriesDto } from './dto/create-categories.dto';
import { FilteringCategoriesDto } from './dto/filtering-categories.dto';
import { ResponseCategoriesDto } from './dto/response-categories.dto';
import { UpdateCategoriesDto } from './dto/update-categories.dto';

/** F06. Tidak ada `DELETE`: PRD hanya mengatur arsip (`PATCH { archived }`). */
@Controller('categories')
@ApiTags('Categories')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class CategoriesController {
  constructor(private readonly categoriesService: CategoriesService) {}

  @Post()
  @CreateSwaggerExample(
    CreateCategoriesDto,
    ResponseCategoriesDto,
    false,
    'Membuat kategori',
  )
  async create(
    @CurrentUser('id') userId: string,
    @Body() createDto: CreateCategoriesDto,
  ): Promise<BaseSuccessResponse<ResponseCategoriesDto>> {
    const result = await this.categoriesService.create(userId, createDto);

    return {
      data: plainToInstance(ResponseCategoriesDto, result, {
        excludeExtraneousValues: true,
      }),
    };
  }

  @Get()
  @ListSwaggerExample(
    ResponseCategoriesDto,
    'Daftar kategori (filter status & kind)',
  )
  async findAndCount(
    @CurrentUser('id') userId: string,
    @Query() queryParameterDto: FilteringCategoriesDto,
  ): Promise<BaseSuccessResponse<ResponseCategoriesDto>> {
    const { page = 1, limit = 10, isPaginate = true } = queryParameterDto;
    const [result, total] = await this.categoriesService.findAll(
      userId,
      queryParameterDto,
    );

    return {
      data: plainToInstance(ResponseCategoriesDto, result, {
        excludeExtraneousValues: true,
      }),
      meta: {
        page: isPaginate ? page : 1,
        totalPage: isPaginate ? Math.ceil(total / limit) : 1,
        totalData: total,
      },
    };
  }

  @Get(':id')
  @DetailSwaggerExample(ResponseCategoriesDto, 'Detail kategori')
  async findOne(
    @CurrentUser('id') userId: string,
    @Param() pathParamater: PathParameterDto,
  ): Promise<BaseSuccessResponse<ResponseCategoriesDto>> {
    const result = await this.categoriesService.findOneForUserOrFail(
      userId,
      pathParamater.id,
    );

    return {
      data: plainToInstance(ResponseCategoriesDto, result, {
        excludeExtraneousValues: true,
      }),
    };
  }

  @Patch(':id')
  @DetailSwaggerExample(
    ResponseCategoriesDto,
    'Ubah kategori (nama, kind, jatah default, arsip)',
  )
  async update(
    @CurrentUser('id') userId: string,
    @Param() pathParamater: PathParameterDto,
    @Body() update: UpdateCategoriesDto,
  ): Promise<BaseSuccessResponse<ResponseCategoriesDto>> {
    const result = await this.categoriesService.update(
      userId,
      pathParamater.id,
      update,
    );

    return {
      data: plainToInstance(ResponseCategoriesDto, result, {
        excludeExtraneousValues: true,
      }),
    };
  }
}
