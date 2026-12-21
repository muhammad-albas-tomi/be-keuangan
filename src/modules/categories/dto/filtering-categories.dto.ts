import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { QueryParameterDto } from 'src/common/dto/query-parameter.dto';
import { CategoryKind, CategoryStatusFilter } from '../enums/kind.enum';
import { CATEGORY_KINDS } from './create-categories.dto';

/**
 * Query `GET /categories` (§2.3 #11): page/limit/isPaginate/orderBy + `status`, `kind`.
 * `search`/`withDeleted`/`onlyDeleted` tidak didukung `UserScopedService`, jadi dibuang dari DTO
 * (dikirim → 400 `whitelistValidation`), bukan diterima lalu diabaikan. Sama dengan `FilteringAccountDto`.
 */
export class FilteringCategoriesDto extends OmitType(QueryParameterDto, [
  'search',
  'withDeleted',
  'onlyDeleted',
] as const) {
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
