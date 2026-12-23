import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { BadRequestException } from 'src/common/bases/exceptions/templates/bad-request.exception';

/** Kode error `GET /exports/transactions.csv` (kontrak S4 §6, §11). FE memetakan pesan dari `code`. */

/** 400 `dateRangeInvalid`: `to` sebelum `from`, atau rentang inklusif lebih dari `maxDays` hari. */
export const dateRangeInvalid = (maxDays: number): BadRequestException =>
  new BadRequestException(
    new BaseExceptionResponse(
      'dateRangeInvalid',
      `Date range must not be reversed or longer than ${maxDays} days.`,
      'to',
    ),
  );

/** 400 `exportTooLarge`: lebih dari `maxRows` transaksi di rentang. */
export const exportTooLarge = (maxRows: number): BadRequestException =>
  new BadRequestException(
    new BaseExceptionResponse(
      'exportTooLarge',
      `Export must not exceed ${maxRows} transactions; choose a shorter range.`,
    ),
  );
