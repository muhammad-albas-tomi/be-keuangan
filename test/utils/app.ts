import { ModuleMetadata, Provider, Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { TypeOrmModule, TypeOrmModuleOptions } from '@nestjs/typeorm';
import { join } from 'path';
import { configureApp } from 'src/bootstrap/configure-app';
import { globalProviders } from 'src/bootstrap/global-providers';
import { ConfigModule } from 'src/config/config.module';
import { EnvironmentVariables } from 'src/config/env.validation';
import { AuthCoreModule } from 'src/modules/auth/auth-core.module';
import { DataSource } from 'typeorm';

export interface CreateTestAppOptions {
  /** Modul fitur yang diuji, mis. `[AuthModule]` (modul fitur tidak didaftarkan di `AppModule`). */
  imports?: NonNullable<ModuleMetadata['imports']>;
  controllers?: Type<unknown>[];
  providers?: Provider[];
}

const SRC_DIR = join(__dirname, '..', '..', 'src');

export function testTypeOrmOptions(
  config: ConfigService<EnvironmentVariables, true>,
): TypeOrmModuleOptions {
  const database = config.get<string>('DATABASE_NAME');
  // Harness meng-truncate semua tabel: tolak DB yang bukan DB uji.
  if (!database?.includes('test')) {
    throw new Error(
      `E2E menolak DATABASE_NAME="${database}": nama DB uji wajib mengandung "test".`,
    );
  }

  return {
    type: 'postgres',
    host: config.get<string>('DATABASE_HOST'),
    port: config.get('DATABASE_PORT', { infer: true }),
    username: config.get<string>('DATABASE_USERNAME'),
    password: config.get<string>('DATABASE_PASSWORD'),
    database,
    // Dari `src` (bukan `dist`): tidak perlu `pnpm build` sebelum e2e. Glob semua entitas
    // (sama seperti `database.ts`) agar relasi ke `User` tetap ter-resolve walau `UsersModule` tidak diimpor.
    entities: [join(SRC_DIR, '**', '*.entity.ts')],
    migrations: [join(SRC_DIR, 'database', 'migrations', '*.ts')],
    migrationsRun: true,
    synchronize: false,
    logging: false,
  };
}

/** Kosongkan semua tabel (kecuali riwayat migrasi). Dipanggil otomatis oleh `createTestApp`. */
export async function truncateAllTables(dataSource: DataSource): Promise<void> {
  const tables: { tablename: string }[] = await dataSource.query(
    `SELECT tablename FROM pg_tables
     WHERE schemaname = 'public' AND tablename NOT IN ('migrations', 'typeorm_metadata')`,
  );
  if (tables.length === 0) return;

  const list = tables.map(({ tablename }) => `"public"."${tablename}"`);
  await dataSource.query(
    `TRUNCATE ${list.join(', ')} RESTART IDENTITY CASCADE`,
  );
}

/**
 * Bangun app e2e dengan perilaku yang sama dengan `main.ts`: `ConfigModule` (tervalidasi),
 * TypeORM (migrasi dari `src` dijalankan), `AuthCoreModule`, filter + pipe global, dan `configureApp`.
 * Database di-truncate sekali per pemanggilan (per file tes). Tutup dengan `app.close()`.
 */
export async function createTestApp(
  options: CreateTestAppOptions = {},
): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule,
      TypeOrmModule.forRootAsync({
        inject: [ConfigService],
        useFactory: testTypeOrmOptions,
      }),
      AuthCoreModule,
      ...(options.imports ?? []),
    ],
    controllers: options.controllers ?? [],
    providers: [...globalProviders, ...(options.providers ?? [])],
  }).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: ['error', 'warn'],
  });
  configureApp(app);
  await app.init();
  await truncateAllTables(app.get(DataSource));
  return app;
}
