import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { QueryParameterDto } from 'src/common/dto/query-parameter.dto';

/** Filter `status` pada `GET /goals` (§3.3 #17). */
export enum GoalStatusFilter {
  ACTIVE = 'active',
  ARCHIVED = 'archived',
  ALL = 'all',
}

export const GOAL_STATUS_FILTERS: readonly GoalStatusFilter[] =
  Object.values(GoalStatusFilter);

/**
 * Query `GET /goals`: page/limit/isPaginate/orderBy (`createdAt`, `name`) + `status`.
 * `search`/`withDeleted`/`onlyDeleted` tidak didukung `UserScopedService`, jadi dibuang dari
 * DTO (dikirim → 400 `whitelistValidation`), bukan diterima lalu diabaikan.
 */
export class FilteringGoalDto extends OmitType(QueryParameterDto, [
  'search',
  'withDeleted',
  'onlyDeleted',
] as const) {
  @ApiPropertyOptional({
    enum: GoalStatusFilter,
    default: GoalStatusFilter.ACTIVE,
  })
  @IsOptional()
  @IsIn(GOAL_STATUS_FILTERS)
  status: GoalStatusFilter = GoalStatusFilter.ACTIVE;
}
