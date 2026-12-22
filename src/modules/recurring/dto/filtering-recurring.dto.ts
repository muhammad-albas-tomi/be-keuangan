import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { QueryParameterDto } from 'src/common/dto/query-parameter.dto';

/** Filter `status` pada `GET /recurring` (kontrak S3 §3 #24): berdasarkan `pausedAt`. */
export enum RecurringStatusFilter {
  ACTIVE = 'active',
  PAUSED = 'paused',
  ALL = 'all',
}

export const RECURRING_STATUS_FILTERS: readonly RecurringStatusFilter[] =
  Object.values(RecurringStatusFilter);

/**
 * Query `GET /recurring`: page/limit/isPaginate/orderBy (`createdAt`, `name`, `nextRunOn`) +
 * `status`. `search`/`withDeleted`/`onlyDeleted` dibuang dari DTO (dikirim → 400
 * `whitelistValidation`), seperti `GET /goals`.
 */
export class FilteringRecurringDto extends OmitType(QueryParameterDto, [
  'search',
  'withDeleted',
  'onlyDeleted',
] as const) {
  @ApiPropertyOptional({
    enum: RecurringStatusFilter,
    default: RecurringStatusFilter.ALL,
  })
  @IsOptional()
  @IsIn(RECURRING_STATUS_FILTERS)
  status: RecurringStatusFilter = RecurringStatusFilter.ALL;
}

export const UPCOMING_DEFAULT_DAYS = 7;
export const UPCOMING_MAX_DAYS = 31;

/** Query `GET /recurring/upcoming` (kontrak S3 §3 #28). */
export class UpcomingRecurringDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: UPCOMING_MAX_DAYS,
    default: UPCOMING_DEFAULT_DAYS,
    description:
      'Jendela hari mulai hari ini: `dueOn` dari hari ini sampai hari ini + (days − 1)',
  })
  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @Max(UPCOMING_MAX_DAYS)
  @IsInt()
  days: number = UPCOMING_DEFAULT_DAYS;
}
