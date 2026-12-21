import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { QueryParameterDto } from 'src/common/dto/query-parameter.dto';
import { ACCOUNT_STATUSES, AccountStatus } from '../enums/account-status.enum';

/**
 * Query `GET /accounts` (§2.3 #8): page/limit/isPaginate/orderBy + `status`.
 * `search`/`withDeleted`/`onlyDeleted` tidak didukung `UserScopedService`, jadi dibuang
 * dari DTO (dikirim → 400 `whitelistValidation`), bukan diterima lalu diabaikan.
 */
export class FilteringAccountDto extends OmitType(QueryParameterDto, [
  'search',
  'withDeleted',
  'onlyDeleted',
] as const) {
  @ApiPropertyOptional({
    enum: AccountStatus,
    default: AccountStatus.ACTIVE,
  })
  @IsOptional()
  @IsIn(ACCOUNT_STATUSES)
  status: AccountStatus = AccountStatus.ACTIVE;
}
