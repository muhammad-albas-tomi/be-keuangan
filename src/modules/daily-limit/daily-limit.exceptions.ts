import { HttpException, HttpStatus } from '@nestjs/common';
import { BaseExceptionResponse } from 'src/common/bases/base.response';
import { BadRequestException } from 'src/common/bases/exceptions/templates/bad-request.exception';

/**
 * Kode error `GET /daily-limit` (kontrak S3 §2, §8). FE memetakan pesan dari `code`, bukan
 * `detail`. `budgetNotFound` dipakai ulang dari amplop (`allocations.exceptions.ts`).
 */

/** 400 `dateInFuture`: `date` setelah hari ini menurut zona pengguna. */
export const dateInFuture = (): BadRequestException =>
  new BadRequestException(
    new BaseExceptionResponse(
      'dateInFuture',
      'Date must not be after today.',
      'date',
    ),
  );

/** 400 `incomeRequired`: periode berjalan belum punya pendapatan, jadi tanpa F dan B_h (F02-4). */
export const incomeRequired = (): BadRequestException =>
  new BadRequestException(
    new BaseExceptionResponse(
      'incomeRequired',
      'Income must be set before the daily limit can be calculated.',
    ),
  );

/**
 * 404 `snapshotNotFound`: tanggal lampau tanpa snapshot (tanpa anggaran/income saat itu, atau belum
 * dibuat worker), atau sebelum `users.trackingStartOn` / `trackingStartOn` kosong (kontrak S4 §7).
 */
export const snapshotNotFound = (): HttpException =>
  new HttpException(
    new BaseExceptionResponse(
      'snapshotNotFound',
      'No daily snapshot exists for this date.',
      'date',
    ),
    HttpStatus.NOT_FOUND,
  );
