# Dokumentasi Teknis — be-keuangan

Dokumen hidup. Perbarui setiap ada perubahan arsitektural: auth flow, worker/cron, skema/endpoint baru, pola lintas fitur.

## 1. Stack
- NestJS 11, TypeORM 0.3, PostgreSQL 17, Node 24, pnpm 12.
- Scaffold: `nest new` (CLI 11) + `lzn init` (LazyNest 1.5.0).
- Dokumentasi API: Swagger → Scalar di `GET /api/iqro`. Versi URI default `1`, prefix `api`, jadi semua rute ada di `/api/v1/*`.
- Monitoring: Sentry/GlitchTip (`DSN_SENTRY`).

## 2. Struktur
```
src/
  common/        # bawaan LazyNest: base entity/repository/service, response, exception filter, validation pipe
  config/        # ConfigModule global
  database/      # DataSource TypeORM + migrations/
  modules/       # modul fitur (pola LazyNest)
  shared/
    budget-engine/  # engine batas harian (kanonik, D-07)
scripts/
  lzn-module.exp    # driver non-interaktif `lzn module`
```

## 3. LazyNest: catatan adaptasi
Temuan saat `lzn init` di proyek Nest 11, dan perbaikannya:

| Temuan | Dampak | Perbaikan |
| --- | --- | --- |
| `lzn init` memasang versi **terbaru** (`typeorm@1`, `@nestjs/config@12`, `@nestjs/swagger@12`, `@sentry/nestjs@11`) | Tidak kompatibel dengan Nest 11 dan template LazyNest | Dipin ke versi yang dideklarasikan LazyNest: `typeorm@^0.3.28`, `@nestjs/config@^4`, `@nestjs/swagger@^11`, `@nestjs/typeorm@^11`, `@sentry/nestjs@^10`, `@scalar/nestjs-api-reference@^0.5` |
| `@sentry/nestjs` & `@scalar/nestjs-api-reference` tidak dipasang, padahal dipakai `main.ts` | Build gagal | Dipasang manual |
| `BaseEntity` memakai PK integer, padahal `PathParameterDto` memvalidasi UUID | Semua rute `/:id` menolak ID | PK diganti `uuid` (dibutuhkan juga untuk ID offline, PRD §10) |
| `app.module.ts` mengimpor `ConfigModule` dari `@nestjs/config` (tanpa `forRoot`) | `.env` tidak dimuat untuk app context | Diganti ke `./config/config.module` |
| `lzn module` ikut menyalin `templates/config-files` ke `src/modules/config-files` | File sampah | Dihapus otomatis oleh `scripts/lzn-module.exp` |
| `lzn module` tidak mendaftarkan modul ke `AppModule` | Rute tidak aktif | Langkah manual (lihat CLAUDE.md) |
| `.eslintrc.js` (format lama) tidak dibaca ESLint 9 | Konfigurasi mati | Dihapus. Aturan longgar `no-unsafe-*` hanya untuk `src/common/**` |
| pnpm 12 memblokir build script dependensi | `pnpm install` gagal | `pnpm-workspace.yaml` → `allowBuilds` |
| Tipe strict (`noImplicitAny`) | 2 error di `base.service.ts`, import dalam `@nestjs/swagger/dist/...` diblok `exports` | Diperbaiki tipe `order`, import `SchemaObject` dari root paket |
| `BaseService` tanpa filter `user_id` | Risiko IDOR | `UserOwnedEntity` + `UserScopedService` (D-15) |

## 4. Konfigurasi
Lihat `.env.example`. Port API default 3001 (FE dev memakai 3000). Postgres lokal di port 5434 (`compose.yaml`).

## 5. Autentikasi
_Diisi oleh subtask F01._ Target desain: DECISIONS D-18, D-19, D-20, D-12 (`refresh_tokens`).

## 6. Engine batas harian
_Diisi oleh subtask engine._ Spesifikasi: DECISIONS D-01 s.d. D-07.

## 7. Model data
_Diperbarui per migrasi._ Rujukan: PRD §10 + DECISIONS D-08 s.d. D-13.
