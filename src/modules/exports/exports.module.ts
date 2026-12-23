import { DynamicModule, Module } from '@nestjs/common';
import { ExportsController } from './exports.controller';
import { ExportsService } from './exports.service';
import {
  DEFAULT_EXPORT_LIMITS,
  EXPORT_LIMITS,
  ExportLimits,
} from './interfaces/export-limits.interface';

/**
 * Ekspor CSV transaksi (F10-6). Query lewat `DataSource` (satu `QueryRunner` per ekspor), tanpa
 * `forFeature`. Didaftarkan apa adanya di `AppModule` (batas bawaan `DEFAULT_EXPORT_LIMITS`).
 * `AuthThrottle()` di controller butuh `ThrottlerModule` global dari `AuthModule` di aplikasi.
 */
@Module({
  controllers: [ExportsController],
  providers: [ExportsService],
})
export class ExportsModule {
  /** Batas kustom (uji: ambang baris kecil dan halaman kecil tanpa menyemai 50.000 baris). */
  static withLimits(limits: Partial<ExportLimits>): DynamicModule {
    return {
      module: ExportsModule,
      providers: [
        {
          provide: EXPORT_LIMITS,
          useValue: { ...DEFAULT_EXPORT_LIMITS, ...limits },
        },
      ],
    };
  }
}
