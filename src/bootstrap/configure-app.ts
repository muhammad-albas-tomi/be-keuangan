import { VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { EnvironmentVariables } from '../config/env.validation';

/**
 * Konfigurasi HTTP bersama untuk `main.ts` dan harness e2e (`test/utils/app.ts`),
 * supaya perilaku di tes sama dengan produksi. Dipanggil sebelum `app.init()`/`listen()`.
 */
export function configureApp(app: NestExpressApplication): void {
  const config =
    app.get<ConfigService<EnvironmentVariables, true>>(ConfigService);

  // IP klien asli (throttle per IP) hanya dipercaya dari proxy yang dikonfigurasi.
  app.set('trust proxy', config.get('TRUST_PROXY', { infer: true }));
  // Refresh token dikirim lewat cookie HttpOnly (D-18).
  app.use(cookieParser());
  app.enableCors({
    origin: config.get('CORS_ORIGINS', { infer: true }),
    credentials: true,
  });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.setGlobalPrefix('api');
}
