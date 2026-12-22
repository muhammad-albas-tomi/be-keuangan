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

  it('membuang request.data seluruhnya: password pada body objek dan string JSON', () => {
    const objectBody = scrubSensitiveRequestData(
      eventWith({ data: { identifier: 'budi', password: 'rahasia' } }),
    );
    const jsonBody = scrubSensitiveRequestData(
      eventWith({ data: '{"password":"rahasia","name":"Budi"}' }),
    );

    expect(objectBody.request).not.toHaveProperty('data');
    expect(jsonBody.request).not.toHaveProperty('data');
  });

  it('body sinkron bersarang (operations[].data.note/amount) tidak ada di event keluar', () => {
    const operations = [
      {
        clientId: 'c1',
        id: 't1',
        baseVersion: null,
        data: {
          amount: 123456,
          note: 'bayar cicilan rahasia',
          type: 'expense',
        },
      },
    ];
    const asObject = scrubSensitiveRequestData(
      eventWith({
        method: 'POST',
        url: '/api/v1/sync/transactions',
        data: { operations },
      }),
    );
    const asString = scrubSensitiveRequestData(
      eventWith({ method: 'POST', data: JSON.stringify({ operations }) }),
    );

    for (const event of [asObject, asString]) {
      const serialized = JSON.stringify(event);
      expect(serialized).not.toContain('bayar cicilan rahasia');
      expect(serialized).not.toContain('123456');
    }
    expect(asObject.request).toEqual({
      method: 'POST',
      url: '/api/v1/sync/transactions',
    });
  });

  it.each([
    ['income', { income: 8_000_000 }],
    ['targetAmount', { targetAmount: 12_000_000, name: 'Laptop rahasia' }],
    ['body non-JSON', 'note=rahasia&amount=5000'],
  ])('request.data %s dibuang', (_label, data) => {
    const event = scrubSensitiveRequestData(eventWith({ data }));

    expect(JSON.stringify(event)).not.toMatch(/rahasia|8000000|12000000|5000/);
  });

  it('membuang query_string dan query pada url, menyisakan method dan path', () => {
    const event = scrubSensitiveRequestData(
      eventWith({
        method: 'GET',
        url: 'http://localhost:3001/api/v1/sync/transactions?cursor=42&q=rahasia#x',
        query_string: 'cursor=42&q=rahasia',
      }),
    );

    expect(event.request).toEqual({
      method: 'GET',
      url: 'http://localhost:3001/api/v1/sync/transactions',
    });
  });

  it('membuang extra (bebas isi) dan tetap melaporkan event tanpa request', () => {
    const event: ErrorEvent = {
      type: undefined,
      message: 'boom',
      extra: { body: { note: 'rahasia' } },
    };

    const scrubbed = scrubSensitiveRequestData(event);

    expect(scrubbed).toBe(event);
    expect(scrubbed).not.toHaveProperty('extra');
    expect(scrubbed.message).toBe('boom');
  });

  it('event tanpa request dikembalikan apa adanya', () => {
    const event: ErrorEvent = { type: undefined, message: 'boom' };

    expect(scrubSensitiveRequestData(event)).toBe(event);
  });
});
