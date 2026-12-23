import { HttpException, HttpStatus } from '@nestjs/common';
import { BaseExceptionResponse } from 'src/common/bases/base.response';

/**
 * Kode error notifikasi (kontrak S4 §2, §11). FE memetakan pesan dari `code`, bukan `detail`.
 * `pushEndpointNotAllowed` adalah nama validator field `endpoint` (lihat
 * `dto/push-subscription.dto.ts`), jadi keluar lewat pipe validasi sebagai `validationError`.
 */

/** Nama constraint = kode error 400 `pushEndpointNotAllowed` (`attr: endpoint`). */
export const PUSH_ENDPOINT_NOT_ALLOWED = 'pushEndpointNotAllowed';

/** 503 `pushNotConfigured`: `VAPID_*` tidak diisi, Web Push mati di server ini. */
export const pushNotConfigured = (): HttpException =>
  new HttpException(
    new BaseExceptionResponse(
      'pushNotConfigured',
      'Web Push is not configured on this server.',
    ),
    HttpStatus.SERVICE_UNAVAILABLE,
  );

/** 409 `noPushSubscription`: pengguna belum punya langganan push di perangkat mana pun. */
export const noPushSubscription = (): HttpException =>
  new HttpException(
    new BaseExceptionResponse(
      'noPushSubscription',
      'No push subscription is registered for this account.',
    ),
    HttpStatus.CONFLICT,
  );
