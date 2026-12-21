import { HttpException, HttpStatus } from '@nestjs/common';
import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { BadRequestException } from 'src/common/bases/exceptions/templates/bad-request.exception';

/** Kode error amplop (kontrak §3.3 #15–#16). FE memetakan pesan dari `code`, bukan `detail`. */

/** 404 `budgetNotFound`: pengguna belum pernah punya anggaran, jadi tidak ada periode untuk jatah. */
export const budgetNotFound = (): HttpException =>
  new HttpException(
    new BaseExceptionResponse(
      'budgetNotFound',
      'No budget exists for the current period.',
    ),
    HttpStatus.NOT_FOUND,
  );

export const categoryNotFlexible = (attr: string): BadRequestException =>
  new BadRequestException(
    new BaseExceptionResponse(
      'categoryNotFlexible',
      'Allocations are only for flexible categories.',
      attr,
    ),
  );

export const incomeRequired = (): BadRequestException =>
  new BadRequestException(
    new BaseExceptionResponse(
      'incomeRequired',
      'Income must be set before allocating the flexible fund.',
    ),
  );

export const allocationExceedsFund = (): BadRequestException =>
  new BadRequestException(
    new BaseExceptionResponse(
      'allocationExceedsFund',
      'Total allocations would exceed the flexible fund.',
      'amount',
    ),
  );

export const allocationInsufficient = (): BadRequestException =>
  new BadRequestException(
    new BaseExceptionResponse(
      'allocationInsufficient',
      'The source category does not have enough allocation to move.',
      'amount',
    ),
  );

export const allocationSameCategory = (): BadRequestException =>
  new BadRequestException(
    new BaseExceptionResponse(
      'allocationSameCategory',
      'Source and destination categories must differ.',
      'toCategoryId',
    ),
  );
