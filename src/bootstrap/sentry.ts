import type { ErrorEvent } from '@sentry/nestjs';

const FILTERED_HEADERS = new Set(['cookie', 'set-cookie', 'authorization']);
const FILTERED_BODY_FIELDS = ['password'] as const;

function scrubBody(data: unknown): unknown {
  if (typeof data === 'string') {
    try {
      const parsed: unknown = JSON.parse(data);
      if (parsed === null || typeof parsed !== 'object') return data;
      return JSON.stringify(scrubBody(parsed));
    } catch {
      // Bukan JSON (mis. form-encoded): tidak bisa disaring per field, buang seluruhnya.
      return '[Filtered]';
    }
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return data;
  }
  const copy: Record<string, unknown> = { ...data };
  for (const field of FILTERED_BODY_FIELDS) delete copy[field];
  return copy;
}

/**
 * `beforeSend` Sentry/GlitchTip: event tidak boleh membawa kredensial (D-21; UU PDP).
 * Membuang header `cookie`/`authorization` (refresh token HttpOnly dan access token), `request.cookies`,
 * dan field `password` dari body request (`DELETE /me`, register, login). Dipakai bersama
 * `sendDefaultPii: false` (tanpa IP/cookie default); ini lapisan kedua bila SDK tetap melampirkannya.
 */
export function scrubSensitiveRequestData(event: ErrorEvent): ErrorEvent {
  const { request } = event;
  if (!request) return event;

  if (request.headers) {
    request.headers = Object.fromEntries(
      Object.entries(request.headers).filter(
        ([name]) => !FILTERED_HEADERS.has(name.toLowerCase()),
      ),
    );
  }
  delete request.cookies;
  if (request.data !== undefined) request.data = scrubBody(request.data);
  return event;
}
