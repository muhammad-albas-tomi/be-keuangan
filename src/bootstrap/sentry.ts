import type { ErrorEvent } from '@sentry/nestjs';

const FILTERED_HEADERS = new Set(['cookie', 'set-cookie', 'authorization']);

/** URL tanpa query string dan fragment (nilai filter/cursor dari klien tidak ikut terkirim). */
function stripQuery(url: string): string {
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}

/**
 * `beforeSend` Sentry/GlitchTip: event tidak boleh membawa data pengguna (D-21; UU PDP).
 * Pendekatan allowlist: dari `request` hanya `method`, `url` (tanpa query string), dan header selain
 * `cookie`/`set-cookie`/`authorization` yang dipertahankan. `request.data` (body: `password`, juga
 * `note`, `amount`, `income`, `targetAmount`, dst. pada `POST /sync/transactions`, `PUT /budgets/current`,
 * `POST /goals`), `query_string`, dan `cookies` selalu dibuang, tanpa memandang jenis error
 * (error non-HttpException seperti `EntityNotFoundError`/`RangeError` tetap dilaporkan ke Sentry).
 * `extra` dibuang karena bebas isi. Dipakai bersama `sendDefaultPii: false` (tanpa IP/cookie default);
 * ini lapisan kedua bila SDK tetap melampirkannya.
 */
export function scrubSensitiveRequestData(event: ErrorEvent): ErrorEvent {
  delete event.extra;

  const { request } = event;
  if (!request) return event;

  if (request.headers) {
    request.headers = Object.fromEntries(
      Object.entries(request.headers).filter(
        ([name]) => !FILTERED_HEADERS.has(name.toLowerCase()),
      ),
    );
  }
  if (request.url) request.url = stripQuery(request.url);
  delete request.cookies;
  delete request.data;
  delete request.query_string;
  return event;
}
