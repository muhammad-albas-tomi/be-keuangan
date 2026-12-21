import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { QueryParameterDto } from 'src/common/dto/query-parameter.dto';
import { CategoryKind, CategoryStatusFilter } from '../enums/kind.enum';
import { CATEGORY_KINDS } from './create-categories.dto';

export class FilteringCategoriesDto extends QueryParameterDto {
  @ApiPropertyOptional({
    enum: CategoryStatusFilter,
    default: CategoryStatusFilter.ACTIVE,
  })
  @IsOptional()
  @IsIn(Object.values(CategoryStatusFilter))
  status: CategoryStatusFilter = CategoryStatusFilter.ACTIVE;

  @ApiPropertyOptional({ enum: CategoryKind })
  @IsOptional()
  @IsIn(CATEGORY_KINDS)
  kind?: CategoryKind;
}
