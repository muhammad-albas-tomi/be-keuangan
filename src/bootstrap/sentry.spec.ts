import type { ErrorEvent } from '@sentry/nestjs';
import { scrubSensitiveRequestData } from './sentry';

const eventWith = (request: ErrorEvent['request']): ErrorEvent => ({
  type: undefined,
  message: 'boom',
  request,
});

describe('scrubSensitiveRequestData', () => {
  it('membuang header cookie/authorization (tanpa peduli kapitalisasi) dan menyisakan header lain', () => {
    const event = scrubSensitiveRequestData(
      eventWith({
        headers: {
          Cookie: 'refresh_token=rahasia',
          Authorization: 'Bearer eyJ.rahasia',
          'set-cookie': 'refresh_token=rahasia',
          'user-agent': 'jest',
          'content-type': 'application/json',
        },
      }),
    );

    expect(event.request?.headers).toEqual({
      'user-agent': 'jest',
      'content-type': 'application/json',
    });
  });

  it('membuang request.cookies', () => {
    const event = scrubSensitiveRequestData(
      eventWith({ cookies: { refresh_token: 'rahasia' }, url: '/api/v1/me' }),
    );

    expect(event.request).toEqual({ url: '/api/v1/me' });
  });

  it('membuang field password dari body objek tanpa mengubah field lain', () => {
    const event = scrubSensitiveRequestData(
      eventWith({ data: { identifier: 'budi', password: 'rahasia' } }),
    );

    expect(event.request?.data).toEqual({ identifier: 'budi' });
  });

  it('membuang password dari body berupa string JSON', () => {
    const event = scrubSensitiveRequestData(
      eventWith({ data: '{"password":"rahasia","name":"Budi"}' }),
    );

    expect(JSON.parse(event.request?.data as string)).toEqual({ name: 'Budi' });
  });

  it('body string non-JSON dibuang seluruhnya', () => {
    const event = scrubSensitiveRequestData(
      eventWith({ data: 'password=rahasia&name=Budi' }),
    );

    expect(event.request?.data).toBe('[Filtered]');
  });

  it('event tanpa request dikembalikan apa adanya', () => {
    const event: ErrorEvent = { type: undefined, message: 'boom' };

    expect(scrubSensitiveRequestData(event)).toBe(event);
  });
});
