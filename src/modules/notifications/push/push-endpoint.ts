/**
 * Daftar host layanan Web Push yang boleh dihubungi server (kontrak S4 §2, cegah SSRF). Sengaja
 * konstanta kode, bukan env: menambah host = perubahan kode yang ditinjau.
 */
export const PUSH_ALLOWED_HOSTS: readonly string[] = [
  'fcm.googleapis.com',
  'web.push.apple.com',
];

/** Host yang diterima bila berakhiran salah satu sufiks ini (subdomain layanan push). */
export const PUSH_ALLOWED_HOST_SUFFIXES: readonly string[] = [
  '.push.services.mozilla.com',
  '.notify.windows.com',
  '.push.apple.com',
];

/**
 * URL endpoint push yang diizinkan, sudah dikanonikkan WHATWG (`URL.href`), atau `null` bila
 * ditolak. Syarat: `https:`, tanpa username/password, port kosong atau 443 (WHATWG membuang `:443`
 * untuk `https:`), dan `hostname` hasil parse cocok persis dengan `PUSH_ALLOWED_HOSTS` atau
 * berakhiran `PUSH_ALLOWED_HOST_SUFFIXES`. Host berakhiran titik ditolak (tidak cocok persis, dan
 * resolver memperlakukannya sebagai nama mutlak). IP dan `localhost` tidak pernah cocok.
 *
 * Yang disimpan dan dikirimi adalah bentuk kanonik, jadi variasi penulisan (`%2E`, huruf besar,
 * `:443`) tidak bisa membuat pustaka HTTP mem-parse host yang berbeda dari host yang diperiksa.
 */
export function canonicalPushEndpoint(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.port !== '') return null;
  const { hostname } = url;
  if (hostname.endsWith('.')) return null;
  const allowed =
    PUSH_ALLOWED_HOSTS.includes(hostname) ||
    PUSH_ALLOWED_HOST_SUFFIXES.some(
      (suffix) => hostname.length > suffix.length && hostname.endsWith(suffix),
    );
  return allowed ? url.href : null;
}

/**
 * Bentuk kanonik `value` bila bisa di-parse sebagai URL, selain itu `value` apa adanya. Dipakai
 * transform DTO supaya `POST` dan `DELETE` mencocokkan endpoint yang sama dengan bentuk tersimpan.
 */
export function toCanonicalUrl(value: string): string {
  try {
    return new URL(value).href;
  } catch {
    return value;
  }
}
