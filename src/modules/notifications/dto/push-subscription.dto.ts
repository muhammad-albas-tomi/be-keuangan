import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsDefined,
  IsNotEmpty,
  IsString,
  MaxLength,
  ValidateBy,
  ValidateIf,
} from 'class-validator';
import {
  PUSH_AUTH_MAX_LENGTH,
  PUSH_ENDPOINT_MAX_LENGTH,
  PUSH_P256DH_MAX_LENGTH,
  PUSH_USER_AGENT_MAX_LENGTH,
} from '../entities/push-subscription.entity';
import { PUSH_ENDPOINT_NOT_ALLOWED } from '../notifications.exceptions';
import { canonicalPushEndpoint, toCanonicalUrl } from '../push/push-endpoint';

/*
 * Urutan di `applyDecorators` = urutan pemeriksaan; `BaseValidationPipe` hanya melaporkan
 * constraint pertama yang gagal per field.
 */

/** base64url (RFC 4648 §5), padding opsional; `PushSubscription.toJSON()` memberi tanpa padding. */
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;

const isBase64Url = (value: unknown, maxLength: number): boolean =>
  typeof value === 'string' &&
  value.length <= maxLength &&
  BASE64URL_PATTERN.test(value);

/**
 * Endpoint dikanonikkan WHATWG sebelum divalidasi, jadi `POST` dan `DELETE` mencocokkan bentuk
 * yang sama dengan yang tersimpan (mis. `:443` dibuang).
 */
const IsEndpoint = (): PropertyDecorator =>
  applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? toCanonicalUrl(value) : value,
    ),
    IsDefined(),
    IsString(),
    IsNotEmpty(),
    MaxLength(PUSH_ENDPOINT_MAX_LENGTH),
  );

/** Endpoint + daftar host (cegah SSRF) → 400 `pushEndpointNotAllowed`, `attr: endpoint`. */
const IsAllowedEndpoint = (): PropertyDecorator =>
  applyDecorators(
    IsEndpoint(),
    ValidateBy({
      name: PUSH_ENDPOINT_NOT_ALLOWED,
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && canonicalPushEndpoint(value) !== null,
        defaultMessage: () =>
          'endpoint harus URL https layanan push yang diizinkan',
      },
    }),
  );

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

/**
 * Body `POST /me/push-subscriptions` (`PushSubscriptionInput`, kontrak S4 §2 #33). Properti lain
 * (mis. `expirationTime` dari `PushSubscription.toJSON()`) → 400 `whitelistValidation`.
 */
export class CreatePushSubscriptionDto {
  @ApiProperty({
    description:
      'URL layanan push https; host fcm.googleapis.com, web.push.apple.com, *.push.services.mozilla.com, *.notify.windows.com, *.push.apple.com; tanpa kredensial, port kosong/443',
    maxLength: PUSH_ENDPOINT_MAX_LENGTH,
    example: 'https://fcm.googleapis.com/fcm/send/dXyZ:APA91b',
  })
  @IsAllowedEndpoint()
  endpoint: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: false,
    required: ['p256dh', 'auth'],
    properties: {
      p256dh: { type: 'string', maxLength: PUSH_P256DH_MAX_LENGTH },
      auth: { type: 'string', maxLength: PUSH_AUTH_MAX_LENGTH },
    },
    description: `Kunci dari \`PushSubscription.toJSON().keys\`, base64url (p256dh ≤ ${PUSH_P256DH_MAX_LENGTH}, auth ≤ ${PUSH_AUTH_MAX_LENGTH} karakter)`,
    example: { p256dh: 'BNcRdreALRFX…', auth: 'tBHItJI5svbpez7KI4CCXg' },
  })
  @ValidateBy({
    name: 'isPushKeys',
    validator: {
      validate: (value: unknown) => {
        if (typeof value !== 'object' || value === null) return false;
        if (Array.isArray(value)) return false;
        const { p256dh, auth, ...rest } = value as Record<string, unknown>;
        return (
          Object.keys(rest).length === 0 &&
          isBase64Url(p256dh, PUSH_P256DH_MAX_LENGTH) &&
          isBase64Url(auth, PUSH_AUTH_MAX_LENGTH)
        );
      },
      defaultMessage: () =>
        `keys harus { p256dh, auth } base64url (p256dh ≤ ${PUSH_P256DH_MAX_LENGTH}, auth ≤ ${PUSH_AUTH_MAX_LENGTH} karakter)`,
    },
  })
  keys: PushSubscriptionKeys;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: PUSH_USER_AGENT_MAX_LENGTH,
    description: 'Hanya untuk tampilan/debug; di-trim, kosong = null',
  })
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  })
  @applyDecorators(
    ValidateIf((_object: object, value: unknown) => value != null),
    IsString(),
    MaxLength(PUSH_USER_AGENT_MAX_LENGTH),
  )
  userAgent?: string | null;
}

/** Body `DELETE /me/push-subscriptions` (kontrak S4 §2 #34). Host tidak diperiksa: hapus selalu aman. */
export class DeletePushSubscriptionDto {
  @ApiProperty({
    maxLength: PUSH_ENDPOINT_MAX_LENGTH,
    example: 'https://fcm.googleapis.com/fcm/send/dXyZ:APA91b',
  })
  @IsEndpoint()
  endpoint: string;
}
