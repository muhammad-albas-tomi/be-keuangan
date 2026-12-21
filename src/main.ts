import * as Sentry from '@sentry/nestjs';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { apiReference } from '@scalar/nestjs-api-reference';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap/configure-app';
import { scrubSensitiveRequestData } from './bootstrap/sentry';
import { EnvironmentVariables } from './config/env.validation';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  Sentry.init({
    dsn: process.env.DSN_SENTRY,
    // Tanpa PII bawaan (IP, cookie, header); `beforeSend` menyaring sisanya (D-21).
    sendDefaultPii: false,
    beforeSend: scrubSensitiveRequestData,
    environment: process.env.NODE_ENV || 'development',
  });

  configureApp(app);

  const config = new DocumentBuilder()
    .setTitle('BeKeuangan API')
    .setDescription('This is description of the BeKeuangan API')
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, config);

  const OpenApiSpecification = apiReference({
    title: 'BeKeuangan API',
    theme: 'default',
    content: document,
  });

  app.use('/api/iqro', OpenApiSpecification);

  const env = app.get<ConfigService<EnvironmentVariables, true>>(ConfigService);
  await app.listen(env.get('PORT', { infer: true }));
}
void bootstrap();
