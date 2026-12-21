/** Nama cookie refresh token (D-18). */
export const REFRESH_TOKEN_COOKIE = 'refresh_token';

/**
 * Cookie refresh hanya dikirim browser ke `/api/v1/auth/*` (D-18).
 * Wajib sama dengan prefix global `api` + versi URI `1` (`configureApp`).
 */
export const REFRESH_TOKEN_COOKIE_PATH = '/api/v1/auth';
