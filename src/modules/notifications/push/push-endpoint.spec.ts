import { canonicalPushEndpoint, toCanonicalUrl } from './push-endpoint';

describe('canonicalPushEndpoint', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/dXyZ:APA91bH-abc_123',
    'https://web.push.apple.com/QGuQyavXutnMH7xCUHfCqHA',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABk',
    'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB%3d',
    'https://api.push.apple.com/3/device/abc',
  ])('menerima %s apa adanya', (endpoint) => {
    expect(canonicalPushEndpoint(endpoint)).toBe(endpoint);
  });

  it('port 443 eksplisit diterima dan dibuang dari bentuk kanonik', () => {
    expect(
      canonicalPushEndpoint('https://fcm.googleapis.com:443/fcm/send/x'),
    ).toBe('https://fcm.googleapis.com/fcm/send/x');
  });

  it('host dibandingkan setelah parse (huruf besar, percent-encoding)', () => {
    expect(canonicalPushEndpoint('https://FCM.googleapis.com/fcm/send/x')).toBe(
      'https://fcm.googleapis.com/fcm/send/x',
    );
    expect(canonicalPushEndpoint('https://fcm%2Egoogleapis.com/x')).toBe(
      'https://fcm.googleapis.com/x',
    );
  });

  it.each([
    ['http:', 'http://fcm.googleapis.com/fcm/send/x'],
    ['skema lain', 'wss://fcm.googleapis.com/fcm/send/x'],
    [
      'domain penyerang berawalan host sah',
      'https://fcm.googleapis.com.evil.com/x',
    ],
    ['host berawalan bebas tanpa titik', 'https://evilfcm.googleapis.com/x'],
    ['subdomain host persis', 'https://a.fcm.googleapis.com/x'],
    [
      'kredensial: host sebenarnya evil.com',
      'https://fcm.googleapis.com@evil.com/x',
    ],
    ['username dan password', 'https://user:pass@fcm.googleapis.com/x'],
    ['username saja', 'https://user@fcm.googleapis.com/x'],
    ['IPv4', 'https://142.250.4.95/fcm/send/x'],
    ['IPv4 heksadesimal', 'https://0x7f.1/x'],
    ['IPv6', 'https://[::1]/x'],
    ['localhost', 'https://localhost/x'],
    ['host berakhiran titik', 'https://fcm.googleapis.com./x'],
    ['sufiks berakhiran titik', 'https://updates.push.services.mozilla.com./x'],
    ['sufiks tanpa label di depannya', 'https://push.services.mozilla.com/x'],
    ['sufiks tanpa titik pemisah', 'https://evilpush.services.mozilla.com/x'],
    ['port lain', 'https://fcm.googleapis.com:8443/x'],
    ['port 80', 'https://fcm.googleapis.com:80/x'],
    ['bukan URL', 'fcm.googleapis.com/fcm/send/x'],
    ['string kosong', ''],
  ])('menolak %s', (_case, endpoint) => {
    expect(canonicalPushEndpoint(endpoint)).toBeNull();
  });
});

describe('toCanonicalUrl', () => {
  it('mengkanonikkan URL dan membiarkan yang bukan URL', () => {
    expect(toCanonicalUrl('https://fcm.googleapis.com:443/x')).toBe(
      'https://fcm.googleapis.com/x',
    );
    expect(toCanonicalUrl('bukan url')).toBe('bukan url');
  });
});
