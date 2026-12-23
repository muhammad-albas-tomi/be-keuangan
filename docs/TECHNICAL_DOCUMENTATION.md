# Dokumentasi Teknis — be-keuangan

Dokumen hidup. Perbarui setiap ada perubahan arsitektural: auth flow, worker/cron, skema/endpoint baru, pola lintas fitur.

## 1. Stack
- NestJS 11, TypeORM 0.3, PostgreSQL 17, Node 24, pnpm 12.
- Scaffold: `nest new` (CLI 11) + `lzn init` (LazyNest 1.5.0).
- Dokumentasi API: Swagger → Scalar di `GET /api/iqro`. Versi URI default `1`, prefix `api`, jadi semua rute ada di `/api/v1/*`.
- Monitoring: Sentry/GlitchTip (`DSN_SENTRY`), tanpa PII dan kredensial (§4.5).

## 2. Struktur
```
src/
  bootstrap/     # configureApp() + provider global (filter, pipe); dipakai main.ts dan harness e2e
  common/        # bawaan LazyNest: base entity/repository/service, response, exception filter, validation pipe;
                 # tambahan S2: database/user-lock.ts (kunci tulis per pengguna, §3.4)
  config/        # ConfigModule global + validasi env saat boot (env.validation.ts)
  database/      # DataSource TypeORM + migrations/
  modules/       # modul fitur (pola LazyNest)
    auth/        # auth-core.module.ts (JWT global), guards/, decorators/ (S1-BE-3);
                 # AuthModule: register/login/refresh/logout, session/, password/, security/ (S1-BE-4, §5)
    users/       # entities/user.entity.ts, UsersModule, MeController (GET/PATCH/DELETE /me), validators/is-time-zone.validator.ts
    categories/  # F06 kategori: CRUD tanpa DELETE, arsip via PATCH, seedDefaults (S1-BE-5)
    accounts/    # F04 akun/dompet: CRUD, arsip via PATCH (S1-BE-6); saldo F04-4 dan DELETE /accounts/:id (S2-BE-6, §8.2)
    transactions/ # F05: entitas + enum (S2-BE-2, §7.7); TransactionWriter dan flexibleSpent (S2-BE-4, §8.4); tanpa controller
    sync/        # entitas SyncReceipt (S2-BE-2, §7.8); POST/GET /sync/transactions (S2-BE-5, §8.6)
    allocations/ # F06 amplop: PUT jatah dan POST pindah di budgets/current/allocations (S2-BE-9, §8.7)
    budgets/     # entitas perencanaan (S2-BE-3, §7.9 s.d. §7.10); GET/PUT /budgets/current (S2-BE-7, §8.5)
    goals/       # entitas Goal (S2-BE-3, §7.11); CRUD target, aturan utama, BR-5, kemajuan (S2-BE-8, §8.8)
    daily-limit/ # entitas DailySnapshot + enum status (S3-BE-1, §7.12); GET /daily-limit dan SnapshotService (S3-BE-2, §8.10)
    recurring/   # entitas RecurringRule + enum (S3-BE-1, §7.13); CRUD, upcoming, schedule.ts, occurrence.ts, generateDue (S3-BE-3, §8.11)
    jobs/        # JobsModule: SchedulerRunner (tick 5 menit, 5 langkah), CleanupService (03:00 UTC), advisory-lock.ts (S3-BE-1/7, S4-BE-7, §8.9)
    advice/      # entitas AdviceLog (§7.15); GET /advice, umpan balik, rules.ts (R01–R05), evaluate worker (S4-BE-4, §8.13)
    notifications/ # entitas PushSubscription, NotificationLog (§7.16–§7.17); pengaturan, langganan, push/ (S4-BE-2, §8.12);
                   # dispatch/ pengiriman terjadwal (S4-BE-6, §8.12)
    reports/     # GET /reports/periods, GET /reports/monthly (S4-BE-5, §8.14)
    exports/     # GET /exports/transactions.csv, transactions-csv.ts (S4-BE-5, §8.15)
  shared/
    budget-engine/  # engine batas harian (kanonik, D-07)
scripts/
  lzn-module.exp    # driver non-interaktif `lzn module`
test/
  setup-e2e.ts      # default env e2e (DB uji, secret uji)
  utils/            # app.ts (createTestApp), auth.ts (signAccessToken), factories.ts, planning-factories.ts,
                    # sprint3-factories.ts, sprint4-factories.ts
docker/
  postgres/initdb/  # init script Postgres (membuat DB keuangan_test pada volume baru)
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
| `BaseService` tanpa filter `userId` (`findOneByIdOrFail(id)`, `update(id)` memakai `id` saja) | Risiko IDOR (D-15) | `src/common/bases/user-owned.entity.ts` + `user-scoped.service.ts` (baru; `BaseService` tidak diubah). Lihat §3.1 |
| `number` bawaan LazyNest = `int4`, driver `pg` mengembalikan `bigint` sebagai string | Rupiah overflow / bertipe string | `src/common/transformers/bigint.transformer.ts` (D-13), lihat §3.2 |
| Dua pipe validasi global: `useGlobalPipes(new ValidationPipe())` di `main.ts` **dan** `APP_PIPE` `BaseValidationPipe` | Body divalidasi dua kali; error `ValidationPipe` (bentuk `message: string[]`) bisa lolos lebih dulu sehingga format `{code, detail, attr}` (D-14) tidak konsisten | `ValidationPipe` dihapus. Satu-satunya pipe global = `BaseValidationPipe` (`src/bootstrap/global-providers.ts`) |
| `BaseValidationPipe` tanpa `whitelist` | Properti body yang tidak dideklarasikan DTO ikut diteruskan ke service (mass assignment, mis. `userId`/`archivedAt` dari klien) | `validate(..., { whitelist: true, forbidNonWhitelisted: true })` → 400 `whitelistValidation` dengan `attr` = nama properti. Parameter dekorator kustom (`type === 'custom'`, mis. `@CurrentUser()`) tidak divalidasi karena berasal dari server |
| `IJwtPayload` bawaan `{ id, username, role }`; `BaseService` mengisi `createdBy/updatedBy/deletedBy` dari `user.username` | Tidak cocok dengan token proyek (tanpa role; username bisa diubah lewat `PATCH /me`) | `IJwtPayload = { id, email }` (isi `req.user`). Audit `createdBy/updatedBy/deletedBy` = `user.id` (stabil) |
| `@nestjs/jwt@12` ESM-only (`"type": "module"`) | Jest (CJS) gagal memuatnya | Dipin `@nestjs/jwt@^11` (lini Nest 11, CJS) |
| `PaginationDto.limit` tanpa batas atas; `page`/`limit` memakai `IsNumber` | Klien bisa meminta seluruh tabel (`limit=1000000`); pecahan lolos | `@IsInt() @Min(1)` untuk keduanya, `@Max(100)` untuk `limit` (kontrak §2.1: 1–100) |
| `BaseValidationPipe` menerima `value` `undefined` bila request tanpa body | `plainToInstance(metatype, undefined)` mengembalikan `undefined`, `validate()` melempar → 500 (login, `PATCH`/`DELETE /me`, dst. tanpa body) | `plainToInstance(metatype, value ?? {})` → 400 `validationError` per field (S1-BE-9) |
| Tulis `transactions`/`sync_receipts` oleh banyak request serentak: urutan commit bisa menyalip urutan `syncSeq`, sehingga kursor pull melewatkan baris (K-2) | Baris yang commit belakangan tidak pernah terkirim ke perangkat lain | `src/common/database/user-lock.ts`: `lockUserWrites(manager, userId)` = `pg_advisory_xact_lock(hashtextextended(userId, 0))`. Lihat §3.4 |

### 3.1 Pola entitas milik pengguna (D-15)
- **Aturan baku (D-15, D-20; berlaku untuk Sprint 2 dan seterusnya):** setiap tabel yang menyimpan data milik pengguna (transaksi, target, notifikasi, perangkat push, dst.) **wajib** `extends UserOwnedEntity`, sehingga FK `userId → users(id)` berstatus `ON DELETE CASCADE`. `DELETE /me` (§5.9) hanya menghapus baris `users` dan bergantung sepenuhnya pada cascade: tabel milik pengguna tanpa FK cascade membuat data tertinggal setelah akun dihapus (pelanggaran UU PDP) atau membuat `DELETE` gagal 23503. Konsekuensinya:
  - Jangan memakai FK `ON DELETE RESTRICT`/`NO ACTION`/`SET NULL` ke `users`, dan jangan menyimpan `userId` sebagai kolom polos tanpa FK.
  - Tabel anak dari tabel milik pengguna (mis. baris detail transaksi) boleh cascade lewat induknya, tetapi tetap harus ber-cascade sampai ke `users`.
  - Setiap migrasi tabel baru wajib memuat `FOREIGN KEY … REFERENCES "users"("id") ON DELETE CASCADE`; tambahkan tabelnya ke tes `test/account-deletion.e2e-spec.ts` (hitung 0 baris setelah hapus akun) dan ke §7.6.
  - Pengecualian hanya untuk data yang **sengaja** dipertahankan setelah akun dihapus; harus dicatat sebagai keputusan baru di `DECISIONS.md` dan di §7.6.
- **Entitas** `extends UserOwnedEntity`: kolom `userId uuid` ber-indeks + `@ManyToOne(() => User, { onDelete: 'CASCADE' })` (relasi `user`). Hard delete D-20 cukup `DELETE FROM users`; semua baris milik pengguna ikut terhapus oleh FK.
- **Service** `extends UserScopedService<T>`; constructor memanggil `super(repository)`. Antarmuka (beku, §2.6 breakdown Sprint 1):
  - `findAllForUser(userId, query: QueryParameterDto, where?)` → `[T[], number]`. `where` digabung dengan `userId` (`userId` selalu menang). Memakai `page`, `limit`, `isPaginate`, `orderBy`; `search`, `withDeleted`, `onlyDeleted` **diabaikan**.
  - `findOneForUserOrFail(userId, id)` → 404 `notFound` (`attr: 'id'`) bila baris tidak ada **atau** milik pengguna lain; body error identik untuk kedua kasus. Query memfilter `deletedAt IS NULL`, jadi baris yang di-soft-delete juga → 404 (perbaikan G1 `c4573a8`; `updateForUser` memakai filter yang sama).
  - `createForUser(userId, data, manager?)`: `userId` dari argumen; `userId` dan relasi `user` di `data` diabaikan. Memakai `INSERT` (bukan `save`), sehingga `id` yang sudah ada tidak menimpa baris lain — bentrok PK → 23505 → 409. Baris dibaca ulang setelah insert agar default DB melewati transformer. `manager` dipakai untuk transaksi (mis. `seedDefaults`).
  - `updateForUser(userId, id, data)`: `id`, `userId`, `user` di `data` diabaikan; `UPDATE … WHERE id AND userId AND deletedAt IS NULL`, 0 baris → 404 `notFound`; lalu baca ulang. `data` kosong → hanya cek kepemilikan.
- **`orderBy`**: format `field:ASC|DESC[,…]`, field harus ada di `orderableFields` (default `['createdAt', 'name']`, override di subclass). Di luar whitelist / arah bukan `ASC|DESC` → **ditolak** 400 `validationError` `{ code: 'isIn', attr: 'orderBy' }`. Default `createdAt:DESC`; `id ASC` selalu ditambahkan sebagai pemecah seri agar paginasi stabil.
- Jangan memanggil `BaseService`/`BaseRepository` dengan `id` saja untuk entitas milik pengguna.
- Metadata `User` (target relasi `user`): app memuat semua entitas lewat glob di `database.ts`, dan harness e2e lewat glob `src/**/*.entity.ts` (§4.4). Jadi modul fitur **tidak** perlu menambahkan `User` ke `TypeOrmModule.forFeature` hanya demi relasi ini; cukup entitasnya sendiri (plus `User` bila memang menyuntikkan repository `User`).

### 3.2 Transformer bigint (D-13)
`@Column({ type: 'bigint', transformer: bigintTransformer })`. `from`: string → number; `to`: number → string. Keduanya melempar `RangeError` bila nilai bukan `Number.isSafeInteger` (termasuk pecahan, `NaN`, `Infinity`). `null`/`undefined` diteruskan apa adanya.

### 3.3 Validator username (D-25)
`src/common/validators/username.validator.ts`:
- `USERNAME_PATTERN = /^[a-z0-9_.]{3,30}$/` (juga dipakai CHECK DB).
- `normalizeUsername(v)` = `trim().toLowerCase()`; dipakai login sebelum mencari username.
- `@IsUsername()` = normalisasi (`@Transform`) + `@IsString()` + `@Matches(USERNAME_PATTERN)`. Kode error: `isString` / `matches`.

### 3.4 Kunci tulis per pengguna (K-2, D-27)
`lockUserWrites(manager: EntityManager, userId: string): Promise<void>` (`src/common/database/user-lock.ts`, beku sejak G1).
- Menjalankan `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))` dengan `userId` sebagai parameter terikat. Kunci dilepas otomatis saat transaksi DB selesai (commit atau rollback); tidak ada `unlock`.
- **Wajib dipanggil di dalam transaksi DB** (`dataSource.transaction(...)`, `manager` yang sama dengan penulisan berikutnya) sebelum menulis `transactions` atau `sync_receipts`. Setiap tulis kemudian mengambil `syncSeq` (`nextval`) di bawah kunci, sehingga urutan commit per pengguna = urutan `syncSeq` dan pull `syncSeq > cursor` tidak melewatkan baris.
- Pengguna berbeda tidak saling memblokir. Dua tulis pengguna yang sama (mis. dua batch sinkron dari dua perangkat) berjalan berurutan.
- Pemanggil (writer sinkron, S2-BE-4/5) bertanggung jawab memegang kunci; `TransactionWriter.apply` menerima `manager` yang kuncinya sudah dipegang.
- Diuji: `src/common/database/user-lock.spec.ts` (parameter terikat) dan `test/transactions-schema.e2e-spec.ts` (tulis kedua menunggu pemegang kunci; pengguna lain tidak menunggu).

## 4. Konfigurasi

### 4.1 Environment
Semua variabel terdaftar di `.env.example`. `ConfigModule` memvalidasi env saat boot (`src/config/env.validation.ts`, `validate` di `ConfigModule.forRoot`). Jika ada yang salah, aplikasi **gagal start** dengan pesan berisi daftar variabel dan alasannya, tanpa menampilkan nilainya (bisa berupa secret):

```
ERROR [ExceptionHandler] Error: Konfigurasi environment tidak valid (lihat .env.example):
  - JWT_ACCESS_SECRET: wajib diisi (string acak minimal 32 karakter, mis. `openssl rand -base64 48`)
```

`KEY=` (kosong) diperlakukan sama dengan tidak diisi, jadi default berlaku. Nilai hasil validasi sudah bertipe; baca dengan `ConfigService<EnvironmentVariables, true>` + `get(key, { infer: true })`, bukan `process.env`.

| Variabel | Wajib | Default | Aturan / fungsi |
| --- | --- | --- | --- |
| `PORT` | – | `3001` | int 1–65535 |
| `CORS_ORIGINS` | – | kosong (tidak ada origin diizinkan) | daftar origin dipisah koma, tiap item `scheme://host[:port]` tanpa path/trailing slash. Dibaca sebagai `string[]`; dipakai CORS dan (S1-BE-4) pemeriksaan `Origin` |
| `TRUST_PROXY` | – | `false` | `true`/`false`, jumlah hop (int), atau daftar IP/subnet → `app.set('trust proxy')`. Menentukan `req.ip` untuk throttle; jangan `true` tanpa reverse proxy |
| `JWT_ACCESS_SECRET` | **ya** | – | string ≥ 32 karakter. Secret HS256 access token |
| `JWT_ACCESS_TTL_SECONDS` | – | `900` | int 60–86400 |
| `REFRESH_TOKEN_TTL_DAYS` | – | `30` | int 1–365 |
| `AUTH_COOKIE_SECURE` | – | `true` | `true`/`false`; atribut `Secure` cookie refresh |
| `THROTTLE_AUTH_LIMIT` | – | `10` | int ≥ 1; request per jendela per IP (register, login, `DELETE /me`) |
| `THROTTLE_AUTH_TTL_SECONDS` | – | `60` | int ≥ 1 |
| `DATABASE_HOST/PORT/USERNAME/PASSWORD/NAME` | – | lihat `.env.example` | `DATABASE_PORT` int |
| `SCHEDULER_ENABLED` | – | `true` | `true`/`false`; `false` mematikan kedua cron worker (tick 5 menit dan pembersihan 03:00 UTC, §8.9). `SchedulerRunner.run(now)`/`CleanupService.run(now)` tetap bisa dipanggil langsung (uji) |
| `VAPID_PUBLIC_KEY` | – | kosong (Web Push mati) | base64url 87 karakter (`web-push generate-vapid-keys`); dikirim ke klien lewat `GET /push/config` (S4) |
| `VAPID_PRIVATE_KEY` | – | kosong | **rahasia**; base64url 43 karakter. Tidak pernah masuk log, respons, maupun pesan validasi |
| `VAPID_SUBJECT` | – | kosong | `mailto:…` atau `https://…` (kontak pemilik server untuk layanan push, RFC 8292) |
| `NODE_ENV`, `DSN_SENTRY` | – | – | tidak divalidasi |

Catatan: `src/database/database.ts` (CLI migrasi `pnpm mg`/`pnpm mr`) memakai `ConfigModule.forRoot()` **tanpa** validasi env app, jadi migrasi cukup butuh `DATABASE_*` (tidak menuntut `JWT_ACCESS_SECRET`).

**Web Push / VAPID (S4, kontrak S4 §10, D-53).** Ketiga `VAPID_*` diisi bersama atau dikosongkan bersama: begitu salah satu terisi, ketiganya divalidasi (`@ValidateIf`), dan yang kosong dilaporkan `wajib diisi bila salah satu VAPID_* diisi`. Semua kosong = Web Push mati (`GET /push/config` → `vapidPublicKey: null`, langganan → 503 `pushNotConfigured`, langkah notifikasi worker dilewati); aplikasi lain tetap normal. Kunci dibuat sekali dengan `pnpm exec web-push generate-vapid-keys --json`: kunci dev lokal di `.env` (ter-ignore), kunci produksi milik pemilik proyek di env deploy (T-5). Mengganti pasangan kunci membuat semua langganan lama tidak valid (klien harus berlangganan ulang).

### 4.2 Bootstrap HTTP
`configureApp(app)` (`src/bootstrap/configure-app.ts`) dipanggil `main.ts` **dan** harness e2e agar perilakunya sama:
- prefix `api` + versioning URI default `1` → `/api/v1/*`;
- CORS allowlist dari `CORS_ORIGINS` dengan `credentials: true` (D-18). Origin lain tidak mendapat `Access-Control-Allow-Origin`;
- `cookie-parser` (`req.cookies`, untuk refresh token cookie HttpOnly);
- `trust proxy` dari `TRUST_PROXY`.

Filter (`AllExceptionFilter`) dan pipe (`BaseValidationPipe`) global didaftarkan lewat `globalProviders` (`src/bootstrap/global-providers.ts`) di `AppModule` dan harness.

### 4.3 Database lokal dan e2e
- Postgres lokal: `docker compose up -d --wait` (port 5434). DB dev = `DATABASE_NAME` di `.env`.
- DB e2e terpisah: `keuangan_test`, dibuat oleh `docker/postgres/initdb/01-create-test-db.sql`. **Init script hanya dijalankan pada volume baru**; untuk volume yang sudah ada jalankan sekali `docker compose exec postgres createdb -U keuangan keuangan_test`.
- `test/setup-e2e.ts` men-set default `DATABASE_NAME=keuangan_test`, `JWT_ACCESS_SECRET` uji, dan `CORS_ORIGINS=http://localhost:3000` **sebelum** `ConfigModule` membaca `.env` (env shell menang atas `.env`), sehingga e2e tidak pernah memakai DB dev. Override lewat shell, mis. worktree paralel: `DATABASE_NAME=keuangan_test_be3 pnpm test:e2e`.
- CI (`.github/workflows/pr-check.yml`) memakai service Postgres dengan `POSTGRES_DB=keuangan_test` dan `JWT_ACCESS_SECRET` khusus CI.

### 4.4 Harness e2e
- `createTestApp({ imports, controllers?, providers? })` (`test/utils/app.ts`) membangun app dari `ConfigModule`, TypeORM, `AuthCoreModule`, modul yang diminta, `globalProviders`, lalu `configureApp` + `app.init()`. Modul fitur diimpor langsung lewat `imports` (tidak perlu lewat `AppModule`). Smoke test `AppModule` sungguhan ada di `test/app.e2e-spec.ts` (§5.8).
- TypeORM di harness memuat **semua** entitas lewat glob (`src/**/*.entity.ts`, sama seperti `database.ts`; **bukan** `autoLoadEntities`) dan migrasi (`src/database/migrations/*.ts`) langsung dari `src`, lalu `migrationsRun: true`. **Tidak butuh `pnpm build`.** Skema e2e = hasil migrasi, bukan `synchronize`. Karena `User` selalu termuat, relasi `user` di `UserOwnedEntity` ter-resolve walau `UsersModule` tidak diimpor (§3.1).
- Setelah init, semua tabel `public` (kecuali `migrations`) di-`TRUNCATE ... RESTART IDENTITY CASCADE`, sekali per file tes (`truncateAllTables(dataSource)` juga diekspor untuk reset per tes). Harness menolak jalan bila nama DB tidak mengandung `test`.
- File e2e dijalankan serial (`maxWorkers: 1` di `test/jest-e2e.json`) karena berbagi satu DB.
- `signAccessToken(user, { expiresIn?, secret? })` (`test/utils/auth.ts`) menandatangani token dengan klaim produksi `{ sub, email }`. Token tidak butuh baris `users` (guard tidak membaca DB).
- `test/setup-e2e.ts` juga mengunci `AUTH_COOKIE_SECURE=true` (env shell menang atas `.env`): tes mengasersi atribut `Secure` pada cookie refresh, sedangkan `.env` dev lokal boleh `false` untuk HTTP.
- `test/setup-e2e.ts` memaksa `SCHEDULER_ENABLED=false` (penugasan, bukan `??=`, sehingga shell/`.env` tidak bisa menyalakannya): cron `JobsModule` tidak pernah jalan di e2e, termasuk smoke `AppModule`. Uji worker memanggil `run(now)` langsung (§8.9).
- `testTypeOrmOptions(config)` diekspor agar tes yang memuat `AppModule` bisa mengganti koneksi DB (lihat §5.8).
- Tutup app di `afterAll` dengan `await app.close()`.

### 4.5 Pelaporan error (Sentry/GlitchTip) dan data sensitif (D-21)
`main.ts` memanggil `Sentry.init` dengan `sendDefaultPii: false` dan `beforeSend: scrubSensitiveRequestData` (`src/bootstrap/sentry.ts`). Event error tidak boleh membawa kredensial pengguna:
- `sendDefaultPii: false`: SDK tidak melampirkan IP, cookie, dan header default.
- `beforeSend` (lapisan kedua, bila SDK tetap melampirkan data request) memakai pendekatan **allowlist**: dari `request` hanya `method`, `url` **tanpa query string/fragment**, dan header selain `cookie`/`set-cookie`/`authorization` (nama header tidak peka kapitalisasi) yang lolos. `request.data` **dibuang seluruhnya** (bukan hanya `password`), begitu juga `request.query_string`, `request.cookies`, dan `event.extra`. Alasan (S2): body S2 memuat data keuangan (`note`, `amount`, `income`, `targetAmount`, `savedAmount`, bersarang di `operations[].data`), dan error non-`HttpException` (`EntityNotFoundError`, `RangeError` bigint) tetap dikirim ke Sentry bersama body; daftar field (blacklist) pasti ketinggalan field baru.
- Sisa yang diketahui: pesan exception tidak disaring. `RangeError` `bigintTransformer` memuat nilai yang ditolak (hanya angka di luar safe integer) dan `EntityNotFoundError` memuat kriteria pencarian (id UUID). Jangan menaruh data pengguna di pesan error baru.
- Alasan: sebelumnya `sendDefaultPii: true` mengirim cookie (`refresh_token`) dan IP ke server pelaporan; ini data pribadi dan kredensial yang tidak boleh keluar dari sistem (UU PDP; selaras D-21 yang mengandalkan kontrol infrastruktur untuk data tersimpan, jadi data jangan bocor lewat jalur telemetri).
- Konsekuensi: event tidak lagi memuat IP klien; korelasi insiden memakai `path`/`timestamp` di log. Header sensitif **baru** (mis. token reset sandi) wajib ditambahkan ke `FILTERED_HEADERS` di `sentry.ts`; body tidak perlu daftar karena dibuang seluruhnya.
- Uji: `src/bootstrap/sentry.spec.ts` (termasuk body sinkron bersarang `operations[].data.note/amount`, `income`, `targetAmount`, body non-JSON, query string, `extra`).

## 5. Autentikasi
Target desain: DECISIONS D-18, D-19, D-20, D-12 (`refresh_tokens`), D-25. Fondasi guard (§5.1) dari S1-BE-3; alur register/login/refresh/logout (§5.2–§5.7) dari S1-BE-4.

### 5.1 Fondasi guard (S1-BE-3)
- **`AuthCoreModule`** (`src/modules/auth/auth-core.module.ts`, `@Global`, diimpor `AppModule` dan harness) mendaftarkan `JwtModule.registerAsync`: HS256, secret `JWT_ACCESS_SECRET`, `expiresIn` `JWT_ACCESS_TTL_SECONDS`, verifikasi hanya menerima `algorithms: ['HS256']` (token `alg: none`/algoritma lain ditolak). Mengekspor `JwtService` dan `JwtAuthGuard` ke semua modul.
- **Klaim access token** (`IAccessTokenClaims`): `{ sub, email, iat, exp }`, `sub` = id pengguna. FE tidak men-decode JWT.
- **`JwtAuthGuard`** (`src/modules/auth/guards/jwt-auth.guard.ts`), dipasang per controller/rute dengan `@UseGuards(JwtAuthGuard)`:

  | Kondisi | Respons |
  | --- | --- |
  | Header `Authorization` tidak ada, skema bukan `Bearer`, atau token kosong | 401 `notAuthenticated` |
  | Token bukan JWT, tanda tangan salah, kedaluwarsa, `alg` bukan HS256, atau klaim `sub`/`email` tidak ada | 401 `tokenInvalid` |
  | Valid | `req.user = { id: sub, email }` (`IJwtPayload`) |

  Skema `Bearer` tidak peka huruf besar/kecil. Guard **tidak** membaca DB (stateless); token tetap berlaku sampai `exp` walau user sudah dihapus. Rute yang butuh user ada harus memuatnya lewat service (404/401 sesuai kontrak). Perilaku nyata untuk access token milik akun yang sudah dihapus: §5.9.
  Bentuk error: `{ type: "clientError", errors: [{ code, detail, attr: null }], path, timestamp }`.
- **`@CurrentUser()`** (`src/modules/auth/decorators/current-user.decorator.ts`): `@CurrentUser() user: IJwtPayload` atau `@CurrentUser('id') userId: string`. **Fail-closed:** dipakai tanpa `JwtAuthGuard` → 500, bukan `undefined` (mencegah query tanpa filter `userId`, D-15). Ambil `userId` hanya dari sini, jangan dari body.
- **Validasi body:** properti yang tidak dideklarasikan DTO → 400 `{ type: "validationError", errors: [{ code: "whitelistValidation", detail, attr: "<properti>" }] }` (lihat §3).
- **Item error (`BaseExceptionResponse`, `src/common/bases/base.response.ts`):** `{ code, detail, attr, meta? }`. `meta: Record<string, number | string>` opsional dan aditif (kontrak selisih S2): key hanya ada bila error membawanya (argumen ke-4 konstruktor), bukan `null`; field dideklarasikan `declare` supaya instans tanpa meta tidak punya key `meta: undefined`. `AllExceptionFilter` meneruskannya apa adanya; `sync_receipts.errors` menyimpannya bila ada. Pemakai saat ini hanya `goalUnrealistic` (`{ maxRealistic }`, §8.8). Klien membaca `meta`, tidak mem-parse `detail`.
- Dependensi Sprint 1 sudah dipasang di G1 (dibekukan setelahnya): `@nestjs/jwt`, `cookie-parser`, `@node-rs/argon2` (prebuilt, tanpa build script), `@nestjs/throttler`.

### 5.2 `AuthModule` (S1-BE-4)
`src/modules/auth/auth.module.ts`. Terdaftar di `AppModule` bersama `UsersModule`, `AccountsModule`, `CategoriesModule` (S1-BE-8). Mengimpor `CategoriesModule` untuk provisioning (§5.8). e2e: `createTestApp({ imports: [AuthModule, CategoriesModule] })`.

| Berkas | Isi |
| --- | --- |
| `auth.controller.ts` | `POST /auth/{register,login,refresh,logout}` |
| `auth.service.ts` | `register` (cek bentrok, hash, lalu `UserProvisioningService.provision`), `login` (identifier → user, verifikasi sandi) |
| `provisioning/user-provisioning.service.ts` | `provision()`: insert user + seed kategori bawaan dalam satu transaksi (§5.8) |
| `session/session.service.ts` | `issue`, `clear`, `refresh` (rotasi + reuse), `revoke` (logout) |
| `session/refresh-token.ts` | buat token (32 byte CSPRNG, base64url), `hashRefreshToken` (sha256 hex), cek format |
| `password/password.service.ts` | argon2id `hash` / `verify` |
| `security/origin-allowlist.guard.ts` | `OriginAllowlistGuard` (§5.5) |
| `security/auth-throttle.ts` | `AuthThrottlerGuard` + dekorator `AuthThrottle()` (§5.6) |
| `auth.exceptions.ts` | pabrik error auth (kode katalog §2.5 breakdown) |
| `identifier.ts` | `normalizeEmail`, `resolveIdentifier` |

`guards/`, `decorators/`, `auth-core.module.ts` tetap milik fondasi (§5.1); guard/dekorator baru AuthModule ada di `security/`.

**Ekspor untuk modul lain** (§2.6 breakdown):
- `SessionService.issue(user: User, res) → ResponseAuthSessionDto`: membuat sesi (family baru), menyetel cookie. Dipakai `AuthController` untuk register dan login.
- `UserProvisioningService.provision(input) → User`: user + kategori bawaan atomik (§5.8).
- `SessionService.clear(res)`: menghapus cookie refresh (mis. `DELETE /me`).
- `PasswordService.verify(hash, password)`: reauth `DELETE /me` (D-20). Tidak pernah melempar; hash rusak → `false`.
- `OriginAllowlistGuard` dan `AuthThrottle()`: di-import langsung (`@UseGuards(OriginAllowlistGuard)`, `@AuthThrottle()`). `AuthThrottle()` butuh `AuthModule` terimpor di aplikasi/harness karena opsi throttler didaftarkan di sana.

### 5.3 Register dan login (D-25)
- **Sandi:** argon2id `m=19456 KiB, t=2, p=1` (minimum OWASP). Hash disimpan di `users.passwordHash`, tidak pernah keluar di respons.
- **Register** `{ email, username, password, name }` → **201** `{ data: AuthSessionDto }` + cookie refresh.
  - DTO menormalisasi: `email` trim+lowercase, `username` `normalizeUsername`, `name` trim. Validasi §2.4 (password 8–128).
  - Bentrok dicek **sebelum** insert (`email` atau `username`, termasuk baris soft-deleted karena constraint unik mencakupnya). Hasil: 409 `conflictError` berisi `emailTaken` (`attr: 'email'`) dan/atau `usernameTaken` (`attr: 'username'`); bila keduanya bentrok, keduanya dikirim dalam `errors`.
  - Race (dua register serentak): insert gagal 23505 → dipetakan oleh `UserProvisioningService` (§5.8) ke `emailTaken` / `usernameTaken`.
  - `timezone` / `periodStartDay` memakai default DB. Pengguna baru langsung punya 11 kategori bawaan (§5.8).
- **Login** `{ identifier, password }` → **200** `{ data: AuthSessionDto }` + cookie refresh.
  - `identifier` di-trim; berisi `@` → cari `email = lower(identifier)`, selain itu → `username = normalizeUsername(identifier)`.
  - Identifier tak dikenal, sandi salah, atau hash rusak → **401 `invalidCredentials`** dengan body identik (kecuali `timestamp`). Untuk identifier tak dikenal tetap dijalankan satu verifikasi argon2 terhadap hash tiruan (dibuat sekali per proses) supaya waktu respons tidak membocorkan keberadaan akun.
- **Respons** `AuthSessionDto = { accessToken, expiresIn, user: UserDto }`. `accessToken` JWT HS256 `{ sub, email, iat, exp }` (TTL `JWT_ACCESS_TTL_SECONDS`); `expiresIn` = TTL itu dalam detik. Refresh token **tidak pernah** ada di body.

### 5.4 Refresh token: cookie, rotasi, deteksi reuse (D-12, D-18)
- **Cookie:** `refresh_token=<opak>; Max-Age=<REFRESH_TOKEN_TTL_DAYS·86400>; Path=/api/v1/auth; Expires=…; HttpOnly; Secure; SameSite=Strict`. `Secure` mengikuti `AUTH_COOKIE_SECURE`. Dihapus dengan atribut yang sama + `Max-Age=0` (nilai kosong). Path di-hardcode (`REFRESH_TOKEN_COOKIE_PATH`); wajib diubah bila prefix/versi global berubah.
- **Token:** 32 byte CSPRNG base64url (43 karakter). DB hanya menyimpan sha256 hex (`refresh_tokens.tokenHash`, unik); token 256-bit acak tidak butuh salt/KDF lambat. Cookie yang tidak berformat 43 karakter base64url ditolak tanpa query DB.
- **Family:** setiap `issue` (register/login) membuat `familyId` baru = satu sesi perangkat. Rotasi mempertahankan `familyId`. Kedaluwarsa geser: token hasil rotasi berumur `REFRESH_TOKEN_TTL_DAYS` sejak rotasi.
- **`POST /auth/refresh`** (tanpa body, butuh Origin §5.5), dalam satu transaksi:

  | Kondisi token cookie | Hasil |
  | --- | --- |
  | Tidak ada / format salah / hash tidak dikenal | 401 `refreshTokenInvalid` + cookie dihapus |
  | Sudah dicabut (`revokedAt` terisi: hasil rotasi, logout, atau family dicabut) | **Seluruh family dicabut**, 401 `refreshTokenReused` + cookie dihapus |
  | Belum dicabut tapi `expiresAt ≤ now` | 401 `refreshTokenInvalid` + cookie dihapus |
  | Valid | `UPDATE … SET revokedAt = now WHERE id AND revokedAt IS NULL`, insert token baru di family yang sama, 200 `AuthSessionDto` + cookie baru |

  Hasil gagal dikembalikan dari transaksi (bukan dilempar) supaya pencabutan family tetap ter-commit; error dilempar setelahnya.
- **Refresh serentak dengan token yang sama:** `UPDATE` bersyarat `revokedAt IS NULL` membuat permintaan kedua menunggu kunci baris lalu memperbarui 0 baris → diperlakukan sebagai **reuse** (family dicabut, termasuk token yang baru saja diterbitkan permintaan pertama). Tidak ada masa tenggang. Konsekuensi untuk FE: refresh wajib *single-flight* lintas tab (satu refresh berjalan; tab lain menunggu hasilnya), kalau tidak pengguna ter-logout.
- Sesi family lain (login di perangkat lain) tidak terpengaruh reuse.
- Baris kedaluwarsa/dicabut belum dibersihkan otomatis (belum ada cron; kandidat job pembersihan di sprint cron). Semua baris ikut terhapus saat akun dihapus (`ON DELETE CASCADE`).

### 5.5 Logout dan pemeriksaan Origin
- **`POST /auth/logout`** (tanpa body, butuh Origin): cari token cookie; bila ada, cabut seluruh family-nya (`revokedAt = now` untuk baris yang belum dicabut). Selalu **204** + cookie dihapus, termasuk tanpa cookie, cookie rusak, atau token yang sudah dicabut (idempoten). Token yang di-logout lalu dipakai refresh → 401 `refreshTokenReused`.
- **`OriginAllowlistGuard`** dipasang pada `refresh` dan `logout` (rute yang diautentikasi cookie): header `Origin` wajib ada dan **sama persis** dengan salah satu `CORS_ORIGINS` (skema, host, port; tanpa trailing slash). Tidak ada, `null`, atau berbeda → **403 `originNotAllowed`** (`type: clientError`) sebelum handler berjalan, jadi token tidak dirotasi/dicabut. Ini lapisan CSRF di atas `SameSite=Strict`.

### 5.6 Throttle
- `ThrottlerModule.forRootAsync` (modul global dari `@nestjs/throttler`) diimpor **di dalam `AuthModule`**; tidak ada `APP_GUARD`, jadi hanya rute ber-`@AuthThrottle()` yang dibatasi: register, login (per IP), `DELETE /me`, `POST /me/notifications/test` (§8.12), dan `GET /exports/transactions.csv` (§8.15) (tiga terakhir per IP **dan** per akun, §5.9, D-67). `refresh`/`logout` tidak dibatasi. Modul yang memakai `AuthThrottle()` butuh `AuthModule` di aplikasi (di e2e: `createTestApp({ imports: [AuthModule, …] })`).
- Batas: `THROTTLE_AUTH_LIMIT` request per `THROTTLE_AUTH_TTL_SECONDS` per IP (`req.ip`, mengikuti `TRUST_PROXY`), dihitung **terpisah per rute**. Penghitungan terjadi di guard, sebelum validasi body.
- Lewat batas → **429 `tooManyRequests`** (`type: clientError`) + header `Retry-After` (detik). `AuthThrottlerGuard` meng-override `throwThrottlingException` karena `ThrottlerException` bawaan (string) akan diformat filter global sebagai `internalServerError`.
- **Per akun (`DELETE /me`, notifikasi uji, ekspor CSV):** `AuthThrottle({ perAccount: true })` memasang dua guard dalam satu `UseGuards` (urutan pasti: IP, lalu akun). `AccountThrottlerGuard` memakai tracker `user:<req.user.id>` (dari `JwtAuthGuard`, yang wajib berjalan lebih dulu; tanpa `req.user` guard melempar error, bukan memakai kunci umum) dengan limit/ttl yang sama (`THROTTLE_AUTH_*`). Tanpa ini, token curian yang dipakai dari banyak IP bisa menebak sandi tanpa batas karena hitungan per-IP tidak pernah penuh. Request ditolak 429 bila **salah satu** batas terlewati; hitungan akun terpisah antar akun dan tidak memengaruhi register/login (yang tetap per-IP). Hit dihitung pada setiap request ber-Bearer yang lolos batas IP, termasuk sandi benar.
- Throttler memakai nama `default` supaya header standar (`Retry-After`, `X-RateLimit-*`) tanpa sufiks.
- Penyimpanan in-memory per proses: dengan beberapa instance API, batas efektif = limit × jumlah instance (butuh storage bersama, mis. Redis, bila diskalakan).

### 5.7 Uji
- Unit (`pnpm test -- src/modules/auth`): argon2id + hash rusak, format/hash refresh token, `resolveIdentifier`, `OriginAllowlistGuard`, pemetaan 23505 → `emailTaken`/`usernameTaken` dan urutan insert user → seed di `UserProvisioningService`, jalur verifikasi tiruan untuk identifier tak dikenal.
- E2E (`test/auth.e2e-spec.ts`): register (normalisasi, atribut cookie, hash tersimpan), `emailTaken`/`usernameTaken`/keduanya, validasi; login email dan username beda kapitalisasi; `invalidCredentials` identik untuk 5 variasi gagal; rotasi; reuse → family dicabut dan family lain utuh; token kedaluwarsa; Origin hilang/asing → 403 tanpa efek; logout idempoten; throttle → 429 + `Retry-After`; provisioning (§5.8). Penyimpanan throttle dikosongkan per tes (`ThrottlerStorageService.onApplicationShutdown()`), karena semua request supertest berasal dari IP yang sama.

### 5.8 Provisioning pengguna dan seed kategori (D-23, S1-BE-8)
`UserProvisioningService.provision({ email, username, name, passwordHash }) → User` (`src/modules/auth/provisioning/`), diekspor `AuthModule`. Dipanggil `AuthService.register` setelah cek bentrok dan hash sandi.

- **Satu transaksi** (`DataSource.transaction`): `INSERT users` (`timezone`/`periodStartDay` default DB), lalu `CategoriesService.seedDefaults(user.id, manager)` dengan `manager` transaksi yang sama (satu `INSERT` multi-baris, 11 kategori `DEFAULT_CATEGORIES`, `monthlyLimit` null; lihat §8.3). Salah satu langkah gagal → rollback keduanya: tidak pernah ada pengguna tanpa kategori bawaan, atau kategori tanpa pengguna.
- **Token sesi dikeluarkan setelah commit** (`SessionService.issue` di controller). Register yang gagal tidak meninggalkan baris `refresh_tokens` maupun cookie.
- **Pemetaan bentrok unik:** di Postgres, 23505 membatalkan transaksi, jadi `QueryFailedError` ditangkap **di luar** transaksi lalu dipetakan lewat `driverError.constraint`: `UQ_users_email` → 409 `emailTaken`, `UQ_users_username` → 409 `usernameTaken`. Constraint lain (mis. bentrok nama kategori saat seed) diteruskan apa adanya sebagai 500, tidak disamarkan sebagai bentrok email/username.
- **Dua lapis pertahanan:** `AuthService.register` mengecek bentrok lebih dulu (supaya email **dan** username yang sama-sama bentrok dilaporkan bersamaan); pelanggaran unik dari race lolos ke constraint DB dan dipetakan di atas. Dua register serentak dengan email sama → tepat satu 201 dan satu 409 `emailTaken`; transaksi yang kalah rollback, sehingga kategorinya tidak ada.
- **Kontrak untuk pemanggil lain:** `provision` tidak menormalisasi dan tidak me-hash; pemanggil wajib mengirim `email`/`username` ternormalisasi (CHECK DB menolak yang tidak) dan `passwordHash` argon2id.
- **Registrasi modul:** `AppModule` mengimpor `AuthCoreModule`, `AuthModule`, `UsersModule`, `AccountsModule`, `CategoriesModule`. Ini registrasi modul terakhir Sprint 1. Sprint 2 G2 (S2-BE-4) menambah `TransactionsModule` dan `BudgetsModule`; G3 (S2-BE-5) menambah `SyncModule`, `GoalsModule`, dan `AllocationsModule`. Sprint 3 (S3-BE-7) menambah `DailyLimitModule`, `RecurringModule`, dan `JobsModule` (cron mati di semua e2e, §4.4).
- **Uji:** unit `user-provisioning.service.spec.ts`; e2e `test/auth.e2e-spec.ts` (register → 11 kategori milik pengguna itu saja; username bentrok tidak menambah baris user/kategori/token; `seedDefaults` dipaksa gagal → rollback penuh dan 500; dua register serentak) dan `test/app.e2e-spec.ts` (smoke lewat `AppModule` asli).
- **Smoke `AppModule`:** `typeOrmConfig()` asli memuat entitas/migrasi dari `dist` dan DB dev, sehingga `jest.mock('src/database/database')` menggantinya dengan `testTypeOrmOptions` (DB uji, entitas/migrasi dari `src`). Selebihnya `AppModule`, provider global, dan `configureApp` asli. Tes memeriksa 28 rute terlindungi (Sprint 1 + seluruh rute S2: `budgets/current` dan `allocations`, `goals`, `sync/transactions`, `DELETE /accounts/:id`; S3 #23–#28: `daily-limit`, `recurring`, `recurring/upcoming`, `recurring/:id`) → 401 `notAuthenticated` (bukan 404 bila modul tidak terdaftar); dokumen OpenAPI yang dibangun dari `AppModule` yang sama harus memuat tepat 28 operasi bertanda `bearer` itu (rute baru yang lupa didaftarkan, atau tanpa `@ApiBearerAuth`, membuat tes gagal), dan selain itu hanya `/auth/*`, rute `/auth/*` aktif, rute tak dikenal 404, dan alur register → `/me` → 11 kategori → akun → anggaran (`GET` null, `PUT` mengisi P) → `GET /daily-limit` (`live`) dan `GET /recurring/upcoming` (kosong); bentuk OpenAPI S3 diperiksa terpisah (§9.2).

### 5.9 Hapus akun `DELETE /me` (F01-5, D-20, D-25, S1-BE-9)
`MeController.deleteMe` → `UsersService.deleteAccount(userId, password)`. `UsersModule` mengimpor `AuthModule` untuk `PasswordService`, `SessionService.clear`, dan opsi throttler `AuthThrottle()`.

- **Request:** `DELETE /api/v1/me`, `Authorization: Bearer`, body JSON `{ "password": string }` (`DeleteAccountDto`: `isString`, `isNotEmpty`, `maxLength` 128; tanpa trim dan tanpa panjang minimum, sama seperti login). Properti lain → 400 `whitelistValidation`; body kosong/tanpa body → 400 pada `password`.
- **Respons:** **204** tanpa body + `Set-Cookie: refresh_token=; Max-Age=0; …` (atribut sama dengan §5.4). Error: 400 validasi; 401 `notAuthenticated` / `tokenInvalid` (token rusak, kedaluwarsa, atau akun sudah tidak ada); 401 **`reauthFailed`** (sandi salah; kode ini berbeda dari `tokenInvalid` supaya FE tidak menjalankan alur refresh/logout padahal sesi sah); 429 `tooManyRequests`.
- **Urutan guard:** `JwtAuthGuard` (level controller) → throttle per IP → throttle per akun (`AuthThrottle({ perAccount: true })`, §5.6) → validasi body → handler. Jadi request tanpa/dengan token rusak tidak menambah hitungan throttle, dan request ber-token dihitung **sebelum** validasi body maupun argon2. Hitungan per rute (`THROTTLE_AUTH_LIMIT`/`THROTTLE_AUTH_TTL_SECONDS`), terpisah dari login/register: satu kunci per IP dan satu kunci per `userId` token. Percobaan sandi melewati salah satu batas → 429 walau sandi benar; menebak sandi dengan token curian dari banyak IP tetap berhenti di batas akun, dan batas satu akun tidak memengaruhi akun lain.
- **Alur service:**
  1. Muat user dari `userId` token (`findProfileOrFail`; tidak ada → 401 `tokenInvalid` tanpa argon2).
  2. `PasswordService.verify(user.passwordHash, password)`; salah → 401 `reauthFailed`, tidak ada yang berubah dan cookie tidak disentuh.
  3. `DELETE FROM users WHERE id = $userId` (`Repository.delete`, hard delete; **bukan** `softDelete`, UU PDP). Satu statement `DELETE` bersifat atomik di Postgres: baris `users` dan semua baris cascade-nya (`refresh_tokens`, `accounts`, `categories`, dan tabel S2+ lewat aturan §3.1) hilang bersama atau sama sekali tidak, sehingga tidak dibungkus transaksi eksplisit. Menghapus 0 baris (dua `DELETE /me` serentak yang sama-sama lolos verifikasi) tetap berhasil.
  4. Controller memanggil `SessionService.clear(res)` hanya setelah penghapusan sukses, lalu 204.
- **`userId` hanya dari token:** tidak ada `userId` di body/path; sandi pengguna lain tidak bisa dipakai menghapus akun sendiri, dan token tidak bisa menghapus akun lain.
- **Email/username langsung bebas** dipakai register ulang (tidak ada sisa soft delete).
- **Perilaku access token akun yang sudah dihapus** (guard stateless, token hidup sampai `exp` ≤ 15 menit; refresh token ikut terhapus sehingga sesi tidak bisa diperpanjang):

  | Rute | Hasil |
  | --- | --- |
  | `GET/PATCH/DELETE /me` | 401 `tokenInvalid` (`findProfileOrFail`) |
  | `POST /auth/refresh` dengan cookie lama | 401 `refreshTokenInvalid` (baris token sudah terhapus) |
  | `POST /auth/login` | 401 `invalidCredentials` |
  | `GET /accounts`, `GET /categories` | 200 daftar kosong |
  | `POST /accounts`, `POST /categories` | 401 `tokenInvalid`: INSERT melanggar FK `userId` (23503) dan `AllExceptionFilter` memetakannya (lihat di bawah) |

- **Pemetaan FK 23503 → 401 `tokenInvalid`:** `AllExceptionFilter` (`isMissingUserForeignKey`) hanya memetakan `QueryFailedError` dengan `code 23503` dan `detail` Postgres `Key (userId)=(…) is not present in table "users".` (tanda kutip pada nama kolom opsional) (dikenali dari `detail`, bukan nama constraint ber-hash; bergantung pada `lc_messages` Postgres berbahasa Inggris/`C`, default image resmi, dan bila dilokalkan pemetaan berhenti bekerja secara aman: kembali ke 500). FK lain (tabel/kolom lain, `updatedBy`, delete induk yang masih direferensi) dan error DB lain tetap 500. Konsekuensi untuk S2+: tabel milik pengguna baru mendapat perilaku ini otomatis selama FK `userId` mengikuti §3.1. Peringatan: error asli tetap ditangkap `@SentryExceptionCaptured` (raw exception), jadi kejadian ini muncul sebagai event di GlitchTip.
- **Uji:** unit `users.service.spec.ts` (`deleteAccount`) dan `base.exception.spec.ts` (pemetaan FK); e2e `test/account-deletion.e2e-spec.ts`: 0 baris milik pengguna di semua tabel §7.6 (termasuk dua family refresh dan baris S2–S4) dan data pengguna lain utuh, hard delete (tanpa `deletedAt`), cookie dihapus, sesi lama tak berguna (me/refresh/login/ulang DELETE, POST /accounts dan /categories → 401), email dan username bisa didaftarkan ulang, sandi salah (tanpa trim, peka kapitalisasi) tidak menghapus apa pun, sandi pengguna lain ditolak, tanpa token 401, token tanpa user 401, validasi body, throttle 429 per IP dan per akun (IP berbeda via `X-Forwarded-For`; akun lain tak terpengaruh; batas IP lintas akun) dan hitungan terpisah dari login.

## 6. Engine batas harian

Spesifikasi: DECISIONS D-01 s.d. D-07. Sumber kanonik: `src/shared/budget-engine/` di be-keuangan; disalin byte-identik ke fe-keuangan.

### 6.1 Berkas

| Berkas | Isi |
| --- | --- |
| `budget-engine.ts` | Implementasi. Fungsi murni, tanpa import, tanpa `Date.now()` / `new Date()` / `Math.random()` (dipaksa ESLint `no-restricted-syntax` di `eslint.config.mjs`). |
| `fixtures.json` | Golden cases `{ version: 1, cases: [{ id, description, fn, input, expected \| expectedError }] }`. Nilai `expected` dihitung tangan dari D-01..D-06. `expectedError` berisi nama kelas error (saat ini selalu `"RangeError"`). |
| `ENGINE_SHA256` | Format `sha256sum`: `<hex>  budget-engine.ts` dan `<hex>  fixtures.json`, diakhiri newline. |
| `budget-engine.spec.ts` | (BE saja) menjalankan semua fixture lewat `engine[fn](input)` dan mencocokkan hash; ditambah dua uji properti konsistensi periode eksplisit vs `periodFor` (S2-BE-1). |

`.gitattributes`: `src/shared/budget-engine/** -text` agar byte tidak diubah konversi akhir baris.

### 6.2 API

Semua fungsi menerima **satu objek input**. Nominal = integer rupiah (safe integer). Tanggal = `LocalDate` (`'YYYY-MM-DD'`). Input tidak valid (bukan safe integer, di luar rentang, tanggal/instan/zona tidak valid, tipe target tidak dikenal, hasil aritmetika keluar dari safe integer) → `RangeError`.

| Fungsi | Input | Output | Aturan |
| --- | --- | --- | --- |
| `toLocalDate` | `{ instant, timeZone }` — `instant` ISO 8601 **wajib ber-offset** (`Z` atau `±HH:MM`); `timeZone` IANA | `LocalDate` | D-06, BR-7. `Intl.DateTimeFormat('en-US', { calendar: 'gregory', numberingSystem: 'latn' })`. Instan tanpa offset ditolak karena hasilnya bergantung zona mesin. |
| `periodFor` | `{ today, periodStartDay (1–31) }` | `{ start, end, totalDays, daysLeft }` | D-06. Awal periode = tanggal `periodStartDay`, di-clamp ke hari terakhir bulan. `end` = sehari sebelum awal periode berikutnya. `daysLeft` = N (inklusif hari ini). |
| `periodAfter` | `{ previousEnd, periodStartDay (1–31) }` | `{ start, end, totalDays }` | K-5, D-32. `start = previousEnd + 1 hari`; `end` = akhir periode alami yang memuat `start` menurut `periodStartDay` (`periodFor({ today: start, periodStartDay }).end`). Bila `periodStartDay` berubah, hasilnya periode transisi 1–31 hari yang berakhir tepat sebelum batas periode alami baru. Tanggal tidak valid, hari mulai di luar 1–31, atau `start` jatuh di tahun > 9999 → `RangeError`. |
| `periodProgress` | `{ today, start, end }` | `{ totalDays, daysLeft }` | K-5, D-32. Untuk periode eksplisit apa pun (termasuk transisi): `totalDays = end − start + 1`, `daysLeft` = N = `end − today + 1` (inklusif). `start > end` atau `today ∉ [start, end]` → `RangeError`. Untuk periode alami hasilnya identik dengan `periodFor` (diuji untuk setiap hari 2027–2028 × 31 hari mulai). |
| `savingsNeed` | `{ targetAmount, savedAmount, deadline, today, periodStartDay }` | `{ monthsLeft, amount }` | D-04. `monthsLeft` = jumlah periode dari periode berjalan s.d. periode yang memuat `deadline`, inklusif, min 1. `amount = saved ≥ target ? 0 : ceil((target − saved) / monthsLeft)`. |
| `flexibleFund` | `{ income: P, fixedTotal: T, primaryGoal }`; `primaryGoal = null \| { type: 'savings', monthlyNeed } \| { type: 'spending_cap', cap }` | `{ S, F, rejected, maxRealistic }` | D-03, BR-5. Tabungan: `S = monthlyNeed`, `F = P − T − S`, `rejected = S > P − T`. Batas belanja: `S = 0`, `F = min(C, P − T)`. Tanpa target: `S = 0`, `F = P − T`. `maxRealistic = max(0, P − T)` selalu diisi. |
| `dailyLimit` | `{ F, spentBeforeToday: U_prev, spentToday: s, daysLeft: N, totalDays }` | `{ limit: B_h, remainingToday, remainingPeriod, status, initialPlan }` | D-01, D-02, D-05. `B_h = F − U_prev ≤ 0 ? 0 : floor((F − U_prev) / N)`; `remainingToday = B_h − s`; `remainingPeriod = F − U_prev − s`; status berurutan sesuai D-02 (perbandingan `5·s < 4·B_h` dengan BigInt); `initialPlan = F ≤ 0 ? 0 : floor(F / totalDays)`. Syarat `1 ≤ N ≤ totalDays`. |
| `dailySnapshot` | `{ limit, spentToday, status }` | `{ plannedLimit, spent, carryOver, status }` | D-05. `carryOver = limit − spentToday` (boleh negatif). |

`fixtures.json` memuat 90 kasus sejak S2-BE-1 (fungsi tambahan `periodAfter`, `periodProgress`). Salinan FE wajib mendaftarkan kedua fungsi itu pada peta fungsi yang menjalankan fixture, atau tes paritas FE gagal "fn tidak dikenal".

Pembagian memakai BigInt sehingga `floor`/`ceil` eksak untuk seluruh rentang safe integer.

**Keputusan engine (S1-BE-1) yang wajib diikuti pemakai:**
- **`initialPlan = 0` saat `F ≤ 0`** (bukan pembagian negatif). Rencana awal harian tidak pernah negatif; kondisi minus terlihat dari `remainingPeriod`/`status`.
- **BR-5 ditolak tetap mengembalikan `F`.** Bila `rejected: true` (kebutuhan tabungan `S > P − T`), `flexibleFund` tetap mengembalikan `F = P − T − S` apa adanya (bisa negatif), bukan melempar atau meng-clamp. Service memakai `rejected` untuk menolak pembuatan/perubahan target (BR-5); untuk target yang sudah ada, `F` dipakai apa adanya (negatif → BR-3 merah). `maxRealistic` memberi saran nilai maksimum.

Pemakaian di service (Sprint 2+): `toLocalDate` → `periodFor` (periode pertama) atau `periodAfter` (periode berikutnya saat `today` melewati `periodEnd` baris `budgets`, lalu `periodFor` bila pengguna absen lebih dari satu periode) → `periodProgress` (N dan `totalDays` periode eksplisit) → `savingsNeed` (target tabungan utama) → `flexibleFund` → `dailyLimit` → `dailySnapshot` (cron 00:05).

### 6.3 Alur perubahan engine

1. Ubah `budget-engine.ts` dan tambah/perbarui kasus di `fixtures.json` (nilai dihitung tangan, bukan disalin dari output engine).
2. `scripts/update-engine-hash.sh` — menjalankan `prettier --write` pada `budget-engine.ts`, lalu menulis ulang `ENGINE_SHA256` dengan `node:crypto` (portabel macOS/Linux).
3. `pnpm test -- src/shared/budget-engine`.
4. `scripts/sync-engine.sh [FE_DIR]` (default `../fe-keuangan` relatif ke root repo BE): memverifikasi hash sumber, memvalidasi `FE_DIR/package.json` bernama `fe-keuangan`, menyalin ketiga berkas ke `FE_DIR/src/shared/budget-engine/`, memverifikasi ulang hash di tujuan, lalu mencetak perintah tes paritas FE.
5. Commit di kedua repo. Di FE, berkas engine **tidak boleh diedit manual**.

Kompatibilitas: `budget-engine.ts` wajib lolos
`tsc --noEmit --strict --noUnusedLocals --noUnusedParameters --verbatimModuleSyntax --target ES2022 --module esnext --moduleResolution bundler`.

## 7. Model data
_Diperbarui per migrasi._ Rujukan: PRD §10 + DECISIONS D-08 s.d. D-13. Kolom camelCase mengikuti `BaseEntity` (asumsi A-1).

### 7.1 `users`
Migrasi `src/database/migrations/1797834267529-CreateUsers.ts`.

| Kolom | Tipe | Aturan |
| --- | --- | --- |
| `id` | uuid PK | `uuid_generate_v4()` (ekstensi `uuid-ossp`, dibuat oleh migrasi bila belum ada) |
| `createdAt`, `updatedAt` | timestamptz | default `now()` |
| `deletedAt` | timestamptz null | warisan `BaseEntity`; tidak dipakai (hapus akun = `DELETE` sungguhan, D-20, §5.9) |
| `createdBy`, `updatedBy`, `deletedBy` | varchar null | warisan `BaseEntity` (berisi `user.id`, §3) |
| `email` | varchar(254) | unik `UQ_users_email`; `CHECK CHK_users_email_lowercase` (`email = lower(email)`) → unik case-insensitive |
| `username` | varchar(30) | unik `UQ_users_username`; `CHECK CHK_users_username_pattern` (`~ '^[a-z0-9_.]{3,30}$'`) → hanya lowercase, sehingga unik case-insensitive (D-25) |
| `passwordHash` | varchar(255) | wajib (D-25: semua akun bersandi); `@Exclude()` dan tidak pernah ada di `ResponseUserDto` |
| `name` | varchar(100) | |
| `timezone` | varchar(64) | default `'Asia/Jakarta'` (IANA, D-06) |
| `periodStartDay` | smallint | default 1, `CHECK CHK_users_period_start_day` (1..31, D-06) |
| `pendingTimezone` | varchar(64) null | zona IANA yang menunggu diterapkan worker (D-40, S3) |
| `pendingTimezoneEffectiveOn` | date null | tanggal lokal mulai berlaku. `CHECK CHK_users_pending_timezone`: keduanya null atau keduanya terisi |
| `notificationSettings` | jsonb | NOT NULL, DEFAULT `{"limit80":true,"limit100":true,"dailySummary":true,"summaryHour":20,"billReminder":true}` (S4, kontrak S4 §2). Tanpa CHECK bentuk: divalidasi aplikasi (`PUT /me/notification-settings`) |
| `trackingStartOn` | date null | tanggal lokal `income` pertama kali terisi (K-S4-6, D-56); sekali terisi tidak berubah |

- **Keunikan username/email** memakai unique constraint biasa (`UQ_users_username`, `UQ_users_email`), **bukan** indeks unik `lower(...)` seperti rencana awal. Setara karena CHECK memaksa nilai tersimpan lowercase; aplikasi wajib menormalisasi (`normalizeUsername`, email `trim().toLowerCase()`) sebelum menyimpan/mencari.
- Nama constraint unik diekspor dari `user.entity.ts` (`USERS_EMAIL_UNIQUE`, `USERS_USERNAME_UNIQUE`) untuk memetakan 23505 (`error.constraint`) ke `emailTaken` / `usernameTaken`.
- Tabel milik pengguna lain mengacu `users(id)` lewat `UserOwnedEntity` dengan `ON DELETE CASCADE` (aturan baku S2+: §3.1; peta lengkap: §7.6).
- Respons: `ResponseUserDto` (`src/modules/users/dto/response-user.dto.ts`) = `UserDto` kontrak: `id, email, username, name, timezone, periodStartDay, createdAt`. Pakai `plainToInstance(..., { excludeExtraneousValues: true })`.
- Pengaturan notifikasi (S4): tipe `NotificationSettings` + `DEFAULT_NOTIFICATION_SETTINGS` di `src/modules/notifications/interfaces/notification-settings.interface.ts`. Default kolom di entitas ditulis dalam bentuk teks `jsonb` kanonik Postgres (`pgJsonbText`) agar `pnpm mg` tidak menghasilkan `SET DEFAULT` palsu; isinya sama dengan literal migrasi.
- `trackingStartOn` = batas bawah semua pembaca dan pembuat snapshot (kontrak S4 §7). `null` = tidak ada snapshot yang dibaca maupun dibuat. Diisi `PUT /budgets/current` dan salinan periode ber-`income` (S4-BE-3, §8.5).

### 7.2 `refresh_tokens` (D-12, S1-BE-4)
Migrasi `src/database/migrations/1797835471277-CreateRefreshTokens.ts`. Entitas `RefreshToken` (`src/modules/auth/entities/refresh-token.entity.ts`) `extends UserOwnedEntity`. Alur: §5.4.

| Kolom | Tipe | Aturan |
| --- | --- | --- |
| `id`, `createdAt`, `updatedAt`, `deletedAt`, `createdBy`, `updatedBy`, `deletedBy` | | warisan `BaseEntity` (`deletedAt`/`*By` tidak dipakai) |
| `userId` | uuid | FK `users(id)` `ON DELETE CASCADE`, indeks (warisan `UserOwnedEntity`) |
| `tokenHash` | char(64) | sha256 hex token opak; unik `UQ_refresh_tokens_tokenHash` (`REFRESH_TOKENS_TOKEN_HASH_UNIQUE`) |
| `familyId` | uuid | satu sesi login; indeks `IDX_refresh_tokens_familyId` (pencabutan family) |
| `expiresAt` | timestamptz | `now + REFRESH_TOKEN_TTL_DAYS` saat diterbitkan/dirotasi |
| `revokedAt` | timestamptz null | terisi saat dirotasi, logout, atau family dicabut |
| `userAgent` | varchar(255) null | header `User-Agent` (dipotong 255) untuk audit sesi |

- **Pengecualian D-15:** `refresh_tokens` tidak memakai `UserScopedService`. Pencarian saat refresh/logout berdasarkan `tokenHash` dari cookie (pengguna belum diketahui); kepemilikan berasal dari baris token itu sendiri. Tabel ini tidak diekspos lewat endpoint CRUD.
- **Pembersihan (S3-BE-7, D-46):** baris dengan `expiresAt < now − 7 hari` dihapus harian oleh `CleanupService` (§8.9); token dicabut yang belum kedaluwarsa tetap disimpan untuk deteksi reuse.

### 7.3 `categories` (F06, D-11, D-13, D-15, D-23, S1-BE-5)
Modul `src/modules/categories/` (generator `pnpm lzn:module`, lalu langkah manual CLAUDE.md). Endpoint: §8.3.

| Kolom | Tipe | Catatan |
| --- | --- | --- |
| `userId` | uuid, indeks, FK `users` `ON DELETE CASCADE` | dari `UserOwnedEntity` (D-15) |
| `name` | varchar(50) | di-trim di DTO; unik per pengguna, case-insensitive |
| `kind` | enum `categories_kind` (`flexible`/`fixed`) | F06-2 |
| `monthlyLimit` | bigint nullable + `bigintTransformer` | jatah default (D-11); CHECK `CHK_categories_monthly_limit`: `NULL` atau ≥ 1 |
| `archivedAt` | timestamptz nullable | arsip F06-1; `null` = aktif. Bukan soft delete (`deletedAt` tidak dipakai) |

- **Nama unik (A-2):** indeks unik ekspresi `UQ_categories_user_name` = `("userId", lower("name"))`, termasuk kategori yang diarsip. Ditulis manual di migrasi `CreateCategories` karena TypeORM tidak bisa memodelkan indeks ekspresi; di entity dideklarasikan `@Index(CATEGORIES_USER_NAME_UNIQUE, { synchronize: false })` sehingga `pnpm mg` tidak mencoba menghapusnya. 23505 dengan `constraint` itu dipetakan service ke **409 `categoryNameTaken`** (`attr: 'name'`); 23505 lain diteruskan ke filter global.

### 7.4 `accounts` (F04, D-13, D-15, S1-BE-6)
Migrasi `src/database/migrations/1797835323549-CreateAccounts.ts`. Entitas `Account` (`src/modules/accounts/entities/account.entity.ts`) `extends UserOwnedEntity` (§3.1). Endpoint: §8.2.

| Kolom | Tipe | Aturan |
| --- | --- | --- |
| `id`, `createdAt`, `updatedAt`, `deletedAt`, `createdBy`, `updatedBy`, `deletedBy` | | warisan `BaseEntity` (`deletedAt` tidak dipakai; `DELETE /accounts/:id` adalah hard delete, §8.2) |
| `userId` | uuid | FK `users(id)` `ON DELETE CASCADE`, indeks `IDX_…` (warisan `UserOwnedEntity`) |
| `name` | varchar(50) | di-trim oleh DTO; unik per pengguna case-insensitive (lihat di bawah) |
| `type` | varchar(16) | `CHECK CHK_accounts_type`: `cash`/`bank`/`ewallet` (`AccountType`) |
| `icon` | varchar(32) | `CHECK CHK_accounts_icon_pattern` (`~ '^[a-z0-9-]{1,32}$'`, `ACCOUNT_ICON_PATTERN`) |
| `openingBalance` | bigint | `bigintTransformer` (D-13), `CHECK CHK_accounts_opening_balance` (`>= 0`) |
| `archivedAt` | timestamptz null | `null` = aktif |

- **Nama unik (A-2):** `CREATE UNIQUE INDEX "UQ_accounts_userId_lower_name" ON accounts ("userId", lower("name"))`. Indeks ini mencakup akun yang diarsip. Karena berupa indeks ekspresi, indeks ditulis manual di migrasi, dan entitas memakai `@Index(ACCOUNTS_USER_NAME_UNIQUE, { synchronize: false })` supaya `pnpm mg` tidak men-drop-nya. `AccountsService` memetakan 23505 dengan `constraint === ACCOUNTS_USER_NAME_UNIQUE` (`QueryFailedError.constraint`) ke **409 `accountNameTaken`** (`attr: 'name'`). 23505 lain diteruskan apa adanya. Pemetaan berbasis constraint ini bebas race; tidak ada pre-check.
- **`balance`** di `ResponseAccountDto` dihitung service dengan rumus F04-4 (saldo awal + pemasukan − pengeluaran ± transfer); lihat §8.2 "Saldo". (Sprint 1: sama dengan `openingBalance`.)
- `openingBalance` boleh di-PATCH walau akun sudah bertransaksi (A-5, K-9 a, D-34): saldo bergeser sebesar selisihnya dan transaksi lama tidak disentuh.

### 7.5 Utilitas uji
`test/utils/factories.ts` (beku sejak G1 S2):
- `createUser(ds, overrides?)` menyimpan `User` dengan email/username acak unik. Default `passwordHash` = `UNUSABLE_PASSWORD_HASH` (bukan hash argon2, login selalu gagal); uji login wajib mengisi `passwordHash` hasil hash sendiri. Dipakai bersama `createTestApp` (§4.4): `createUser(app.get(DataSource), …)`.
- `createAccount(ds, userId, overrides?)`: dompet tunai, nama unik acak, saldo awal 0.
- `createCategory(ds, userId, overrides?)`: kategori fleksibel, nama unik acak, tanpa jatah.
- `createTransaction(ds, userId, overrides?)`: pengeluaran manual Rp 10.000 pada akun dan kategori baru. Relasi yang dibutuhkan bentuk transaksinya dibuat otomatis (akun selalu; kategori untuk pengeluaran manual; akun tujuan untuk transfer). Nilai eksplisit, termasuk `null`, tidak pernah ditimpa, sehingga uji constraint bisa membangun baris yang sengaja tidak valid dan menunggu DB menolaknya. `deletedAt` bisa diisi untuk membuat tombstone.
- Perencanaan: `test/utils/planning-factories.ts` (`createBudget`, `createGoal`, S2-BE-3).
- Sprint 3: `test/utils/sprint3-factories.ts`. `createRecurringRule(ds, { userId, … })`: pengeluaran harian aktif Rp 50.000 mulai 2027-01-01; akun dibuat bila `accountId` tidak diisi, kategori dibuat untuk pengeluaran bila `categoryId` tidak diisi; nilai eksplisit (termasuk `null`) tidak ditimpa. `createDailySnapshot(ds, { userId, … })`: snapshot hijau 2027-01-01 periode 31 hari.
- Sprint 4: `test/utils/sprint4-factories.ts`. `createAdviceLog(ds, { userId, … })`: saran R02 Rp 50.000 tanpa umpan balik pada 2027-01-01. `createPushSubscription(ds, { userId, … })`: langganan FCM dengan endpoint acak (unik global). `createNotificationLog(ds, { userId, … })`: `limit80` dengan `refKey`/`sentOn` 2027-01-01. Nilai eksplisit (termasuk `null`) tidak ditimpa.

### 7.6 Peta kepemilikan data dan cascade hapus akun (D-15, D-20)
Seluruh FK `userId → users(id)` di bawah ini `ON DELETE CASCADE` (diverifikasi oleh `test/account-deletion.e2e-spec.ts`). Tambahkan baris di sini dan di tes itu untuk setiap tabel milik pengguna baru (aturan §3.1).

| Tabel | Sprint | Kolom pemilik | Cascade | Dihapus saat `DELETE /me` |
| --- | --- | --- | --- | --- |
| `users` | 1 | `id` | – (baris yang dihapus) | ya |
| `refresh_tokens` | 1 | `userId` | `ON DELETE CASCADE` | ya (semua family) |
| `accounts` | 1 | `userId` | `ON DELETE CASCADE` | ya |
| `categories` | 1 | `userId` | `ON DELETE CASCADE` | ya |
| `transactions` | 2 | `userId` | `ON DELETE CASCADE` (FK ke `accounts`/`categories` = `NO ACTION`, D-30) | ya, termasuk tombstone |
| `sync_receipts` | 2 | `userId` (+ `transactionId` → `transactions` `CASCADE`) | `ON DELETE CASCADE` | ya |
| `budgets` | 2 | `userId` | `ON DELETE CASCADE` | ya |
| `budget_fixed_items`, `category_allocations` | 2 | `userId` (+ `(budgetId, userId)` → `budgets(id, userId)` `CASCADE`; `categoryId` → `categories` `NO ACTION`) | `ON DELETE CASCADE` | ya |
| `goals` | 2 | `userId` | `ON DELETE CASCADE` | ya |
| `daily_snapshots` | 3 | `userId` | `ON DELETE CASCADE` | ya |
| `recurring_rules` | 3 | `userId` (`accountId` → `accounts`, `categoryId` → `categories` = `NO ACTION`, D-41) | `ON DELETE CASCADE` | ya |
| `advice_log` | 4 | `userId` | `ON DELETE CASCADE` | ya |
| `push_subscriptions` | 4 | `userId` | `ON DELETE CASCADE` | ya (perangkat berhenti menerima push akun itu) |
| `notification_log` | 4 | `userId` | `ON DELETE CASCADE` | ya |

`users.notificationSettings` dan `users.trackingStartOn` adalah kolom `users` (hilang bersama barisnya). Penghapusan akun tidak memicu notifikasi.

**Sprint 3.** `daily_snapshots` dan `recurring_rules` terdaftar di `OWNED_TABLES` (`test/account-deletion.e2e-spec.ts`, tes katalog FK cascade). Sejak S3-BE-8 setiap pengguna di tes itu juga disemai dua snapshot, dua aturan berulang (pengeluaran aktif yang merujuk akun dan kategori pengguna, pemasukan dijeda) dan satu transaksi `source = 'recurring'` (`SEEDED`: `transactions` 6, `daily_snapshots` 2, `recurring_rules` 2); `DELETE /me` menghapus semuanya dalam satu `DELETE FROM users` walau FK aturan ke akun/kategori `NO ACTION`, dan baris pengguna lain tidak berubah. Cascade di tingkat skema juga dibuktikan `test/sprint3-schema.e2e-spec.ts`.

**Sprint 4.** `advice_log`, `push_subscriptions`, `notification_log` terdaftar di `OWNED_TABLES` (S4-BE-1). Sejak S4-BE-8 setiap pengguna di tes itu juga disemai lewat `sprint4-factories`: dua saran (R02 tanpa umpan balik, R05 dengan umpan balik), dua langganan push (FCM dan Mozilla), dua log notifikasi (`limit80` dan `billReminder` ber-`refKey` `ruleId:dueOn`) (`SEEDED` 2/2/2). `DELETE /me` menghapus semuanya, dan id baris S4 pengguna lain tidak berubah. Cascade di tingkat skema dibuktikan `test/sprint4-schema.e2e-spec.ts`.

**Bukti cascade tabel transaksi (B5, D-30).** FK `transactions → accounts/categories` sengaja `NO ACTION`: akun/kategori yang masih dirujuk tidak bisa dihapus (23503, dasar 409 `accountHasTransactions`), tetapi `DELETE FROM users` meng-cascade ke akun, kategori, transaksi, dan receipt sekaligus tanpa gagal. `test/account-deletion.e2e-spec.ts` menyemai setiap pengguna dengan dua akun, pengeluaran, pemasukan, transfer, penyesuaian, tombstone, dan tiga receipt; menegaskan hapus akun langsung gagal 23503, lalu `DELETE /me` menghasilkan 0 baris di semua tabel (termasuk `transactions` dan `sync_receipts`) dan baris pengguna lain tidak berubah. Tabel perencanaan (`budgets`, `budget_fixed_items`, `category_allocations`, `goals`) ikut dibuktikan di tes yang sama (S2-BE-10; cek cascade yang semula di `test/planning-schema.e2e-spec.ts` dipindahkan ke sini): setiap pengguna disemai satu anggaran dengan satu tagihan tetap (kategori `fixed`) dan satu jatah (kategori `flexible`) serta dua target (utama dan batas belanja yang diarsip), semuanya merujuk kategori bawaan dengan FK `NO ACTION`. Tes memeriksa hitungan **per tabel** (`OWNED_TABLES`: 15 tabel sejak S4) sebelum dan sesudah `DELETE /me`, termasuk pengguna lain yang utuh, serta satu tes katalog: setiap tabel `public` (selain `migrations`) harus terdaftar di `OWNED_TABLES`, dan tiap tabel selain `users` harus punya tepat satu FK `userId → users` berstatus `ON DELETE CASCADE` (`pg_constraint.confdeltype = c`). Tabel baru yang lupa didaftarkan atau ber-FK non-cascade membuat tes gagal

Tabel tanpa `userId` yang berisi data pengguna tidak boleh ada; tabel referensi global (tanpa data pribadi) dikecualikan.

### 7.7 `transactions` (F05, D-09, D-10, D-13, D-15, D-27..D-30, S2-BE-2)
Migrasi `src/database/migrations/1797843576326-CreateTransactions.ts` (juga membuat `sync_receipts` dan sequence). Entitas `Transaction` (`src/modules/transactions/entities/transaction.entity.ts`) `extends UserOwnedEntity`; enum di `src/modules/transactions/enums/`. Penulis: `TransactionWriter` (§8.4, S2-BE-4); endpoint sinkron: S2-BE-5.

| Kolom | Tipe | Aturan |
| --- | --- | --- |
| `id`, `createdAt`, `updatedAt`, `deletedAt`, `createdBy`, `updatedBy`, `deletedBy` | | warisan `BaseEntity`. `deletedAt` terisi = **tombstone** sinkron (D-17); tidak pernah dihapus selama MVP (A-23) |
| `userId` | uuid | FK `users(id)` `ON DELETE CASCADE`, indeks (warisan `UserOwnedEntity`) |
| `accountId` | uuid | FK `FK_transactions_accountId` → `accounts(id)` **`NO ACTION`** (D-30) |
| `toAccountId` | uuid null | FK `FK_transactions_toAccountId` → `accounts(id)` `NO ACTION`; hanya untuk transfer |
| `categoryId` | uuid null | FK `FK_transactions_categoryId` → `categories(id)` `NO ACTION` |
| `type` | varchar(16) | `expense`/`income`/`transfer` (`TransactionType`), CHECK `CHK_transactions_type` |
| `source` | varchar(16) | `manual`/`adjustment`/`recurring` (`TransactionSource`), CHECK `CHK_transactions_source`. `recurring` (S3, D-41) hanya ditulis worker transaksi berulang |
| `amount` | bigint | `bigintTransformer` (D-13), CHECK `CHK_transactions_amount` (`> 0`) |
| `occurredOn` | date | tanggal anggaran lokal `YYYY-MM-DD` (string di entitas; D-28) |
| `occurredAt` | timestamptz | waktu dicatat di perangkat; hanya untuk urutan dalam hari. Offset perangkat asli tidak disimpan; respons menulis ulang instan dengan offset `users.timezone` (§8.6) |
| `note` | varchar(200) null | |
| `clientId` | uuid | `clientId` operasi create; unik per pengguna |
| `version` | int default 1 | dinaikkan **eksplisit** oleh writer (`version = version + 1`); `@VersionColumn` tidak dipakai karena `repository.update()` tidak menaikkannya |
| `syncSeq` | bigint | default `nextval('transactions_sync_seq')`, `bigintTransformer`. Writer **wajib** mengisi ulang `nextval` di setiap update dan hapus, di bawah `lockUserWrites` (§3.4) |

CHECK bentuk transaksi (D-09 yang diubah D-29, D-10). Postgres melaporkan CHECK yang pertama gagal menurut urutan nama, jadi baris yang melanggar beberapa aturan menyebut satu constraint saja.

| Constraint | Aturan |
| --- | --- |
| `CHK_transactions_transfer_target` | `(type = 'transfer') = (toAccountId IS NOT NULL)` |
| `CHK_transactions_transfer_distinct` | `toAccountId IS NULL OR toAccountId <> accountId` |
| `CHK_transactions_transfer_shape` | transfer ⇒ `categoryId IS NULL` dan `source = 'manual'` |
| `CHK_transactions_expense_category` | expense dengan source selain `adjustment` (manual maupun recurring) ⇒ `categoryId` wajib (S3; sebelumnya hanya manual) |
| `CHK_transactions_income_category` | income ⇒ `categoryId IS NULL` (K-8, D-29) |
| `CHK_transactions_adjustment_shape` | `source = 'adjustment'` ⇒ type income/expense, `categoryId` dan `toAccountId` null |

Indeks:
- `UQ_transactions_userId_clientId` (unik) untuk anti duplikat sinkron.
- `UQ_transactions_userId_syncSeq` (unik) untuk kursor pull.
- `IDX_transactions_userId_occurredOn`, `IDX_transactions_userId_categoryId_occurredOn` (PRD §10, dengan `occurredOn`, D-28).
- `IDX_transactions_accountId`, `IDX_transactions_toAccountId` (pemeriksaan FK dan saldo).
- `IDX_transactions_userId_updatedAt` (S4): kandidat pemicu notifikasi 80%/100% dan saran transaksi besar = pengguna dengan transaksi berubah ≤ 10 menit (kontrak S4 §3, §4.1). `updatedAt` ikut berubah pada create/update/soft delete (writer).

Sequence `transactions_sync_seq` (`bigint`) dibuat manual di migrasi sebelum tabel dan `OWNED BY "transactions"."syncSeq"` (ikut terhapus bersama kolom). Karena sequence tidak transaksional, `syncSeq` boleh berlubang; yang dijamin hanyalah urutan naik dan keunikan.

### 7.8 `sync_receipts` (K-3, D-27, S2-BE-2)
Entitas `SyncReceipt` (`src/modules/sync/entities/sync-receipt.entity.ts`) `extends UserOwnedEntity`. Satu baris per `clientId` operasi sinkron, menyimpan hasil **awal**.

| Kolom | Tipe | Aturan |
| --- | --- | --- |
| `userId` | uuid | FK `users(id)` `ON DELETE CASCADE`, indeks |
| `clientId` | uuid | unik per pengguna: `UQ_sync_receipts_userId_clientId` |
| `transactionId` | uuid null | FK → `transactions(id)` `ON DELETE CASCADE`, indeks `IDX_sync_receipts_transactionId`; null bila operasi ditolak tanpa baris |
| `status` | varchar(16) | CHECK `CHK_sync_receipts_status`: `created`/`updated`/`deleted`/`duplicate`/`conflict`/`rejected` (`SYNC_STATUSES`) |
| `errors` | jsonb null | `{ code, detail, attr, meta? }[]` untuk operasi `rejected` |

Pembersihan: baris dengan `createdAt < now − 90 hari` dihapus harian oleh `CleanupService` (S3-BE-7, D-46, §8.9). Operasi yang dikirim ulang setelah receipt-nya terhapus diproses ulang oleh writer (create → `conflict` + baris server), bukan `duplicate`.

### 7.9 `budgets` (D-08, D-12, K-5, K-6, S2-BE-3)
Migrasi `src/database/migrations/1797843548122-CreatePlanning.ts` (bergantung hanya pada `users` dan `categories`). Semua tabel perencanaan menurunkan `UserOwnedEntity` (`userId` NOT NULL, indeks, FK `ON DELETE CASCADE` ke `users`, D-15/D-20), sehingga `DELETE FROM users` menghapus semuanya.

| Kolom | Tipe | Aturan |
| --- | --- | --- |
| `periodStart`, `periodEnd` | `date` | CHECK `periodEnd >= periodStart`. Dibaca sebagai string `YYYY-MM-DD` |
| `income` | `bigint` null | P rencana. CHECK `income IS NULL OR income >= 0` |
| `fixedTotal` | `bigint` default 0 | T = Σ `budget_fixed_items.amount` (disimpan ulang oleh service). CHECK `>= 0` |
| `savingsTarget` | `bigint` default 0 | S terkunci per periode (K-6, D-31). CHECK `>= 0` |

Unik `UQ_budgets_user_period (userId, periodStart)`, dipakai `ON CONFLICT DO NOTHING` saat salin periode, dan `UQ_budgets_id_user (id, userId)`, target FK komposit anak (§7.10).

### 7.10 `budget_fixed_items` dan `category_allocations` (D-08, D-11, S2-BE-3)
- `budget_fixed_items`: `(budgetId, userId)` FK komposit `CASCADE` ke `budgets(id, userId)`; `name varchar(50)`; `amount bigint` CHECK `>= 1`; `categoryId` FK **NO ACTION** (null); `dueDay smallint` null CHECK `BETWEEN 1 AND 31`. Kategori `fixed` ditegakkan service (A-26), bukan DB.
- `category_allocations`: `(budgetId, userId)` FK komposit `CASCADE` ke `budgets(id, userId)` (menggantikan `period_start` pada D-11); `categoryId` FK **NO ACTION**; `amount bigint` CHECK `>= 1`. Unik `UQ_category_allocations_budget_category (budgetId, categoryId)`. Tidak ada baris untuk "tanpa jatah". Kategori `flexible` dan Σ jatah ≤ F ditegakkan service (BE-9).
- **FK komposit isolasi pengguna** (defense-in-depth D-15): DB menolak (23503) anak yang `userId`-nya berbeda dari pemilik anggaran, juga lewat `UPDATE`. FK `userId → users` tetap ada, jadi `DELETE users` tetap menghapus semuanya. Service tetap mengisi `userId` anak dari anggaran yang sudah diverifikasi milik pengguna (lapisan pertama).
- `categoryId` tetap FK tunggal `NO ACTION`: DB **tidak** memastikan kategori itu milik pengguna yang sama; service wajib memeriksa `id + userId` (BE-7, BE-9).
- `NO ACTION` pada `categoryId` diperiksa di akhir statement, jadi `DELETE users` yang menghapus kategori dan jatahnya sekaligus tetap lolos; menghapus kategori sendirian yang masih dirujuk → 23503.

### 7.11 `goals` (D-03, D-12, S2-BE-3)
`type varchar(16)` CHECK `IN ('savings','spending_cap')`; `name varchar(50)`; `targetAmount bigint` CHECK `>= 1`; `savedAmount bigint` default 0 CHECK `>= 0`; `startSavedAmount bigint` default 0 CHECK `>= 0` (A-19); `deadline date` null; `isPrimary boolean` default false; `archivedAt timestamptz` null (arsip, bukan soft delete).
- `startSavedAmount` = `savedAmount` saat target dibuat; setoran = `savedAmount − startSavedAmount` (dasar laju `estimatedDate`, A-19). Sengaja **tanpa** CHECK `<= savedAmount`: pengguna boleh mengoreksi `savedAmount` turun, dan CHECK itu akan menggagalkan PATCH yang sah (23514). Service BE-8 mengisinya saat target dibuat dan memutuskan perlakuan saat `savedAmount` dikoreksi turun di bawahnya (mis. jepit `startSavedAmount`).
- `CHK_goals_savings_deadline`: savings ⇒ `deadline` wajib.
- `CHK_goals_cap_shape`: spending_cap ⇒ `deadline IS NULL`, `savedAmount = 0`, dan `startSavedAmount = 0`.
- Indeks unik parsial `UQ_goals_user_primary ON goals (userId) WHERE "isPrimary" AND "archivedAt" IS NULL` (dibuat manual di migrasi; entitas memakai `synchronize: false`) menjamin paling banyak satu target utama aktif. Mengganti utama = turunkan yang lama lalu naikkan yang baru dalam satu transaksi (urutan itu, kalau tidak 23505).
- Maks 3 target aktif dan "tepat satu utama bila ada target aktif" ditegakkan service BE-8, bukan DB.

### 7.12 `daily_snapshots` (F07-3, F07-5, D-39, S3-BE-1)
Migrasi `src/database/migrations/1797912088221-CreateSprint3.ts` (satu migrasi untuk seluruh skema S3, §7.13 dan perubahan `users`/`transactions`). Entitas `DailySnapshot` (`src/modules/daily-limit/entities/daily-snapshot.entity.ts`) `extends UserOwnedEntity`; enum `DailyLimitStatus` (`src/modules/daily-limit/enums/`).

| Kolom | Tipe | Aturan |
| --- | --- | --- |
| `date` | date | tanggal lokal pengguna `YYYY-MM-DD` |
| `daysLeft`, `totalDays` | smallint | N pada `date` (inklusif) dan hari periode |
| `flexibleFund`, `spentBeforeToday`, `spent`, `plannedLimit`, `carryOver`, `initialPlan` | bigint + `bigintTransformer` | F, U_prev, s, B_h, B_h − s, floor(F / totalDays). Tanpa CHECK tanda (`carryOver` dan F boleh negatif) |
| `status` | varchar(6) | CHECK `CHK_daily_snapshots_status`: `green`/`yellow`/`red` (D-02) |

- Unik `UQ_daily_snapshots_userId_date (userId, date)` (`DAILY_SNAPSHOTS_USER_DATE_UNIQUE`): target `INSERT … ON CONFLICT ("userId", "date") DO NOTHING`, sehingga snapshot tidak pernah ditulis ulang (K-S3-2a). Id uuid, bukan PK gabungan PRD (A-S3-6).
- Isi dan kapan ditulis: kontrak S3 §7 poin 3 (S3-BE-2/BE-7).

### 7.13 `recurring_rules` (F08, D-41, D-42, S3-BE-1)
Entitas `RecurringRule` (`src/modules/recurring/entities/recurring-rule.entity.ts`) `extends UserOwnedEntity`; enum `RecurringFrequency`, `RecurringRuleType` (`src/modules/recurring/enums/`). Aturan dihapus permanen; transaksi hasil worker tidak merujuk aturan.

| Kolom | Tipe | Aturan |
| --- | --- | --- |
| `name` | varchar(50) | |
| `type` | varchar(7) | CHECK `CHK_recurring_rules_type`: `expense`/`income` (K-S3-4a) |
| `accountId` | uuid | FK `FK_recurring_rules_accountId` (`RECURRING_RULES_ACCOUNT_FK`) → `accounts` **`NO ACTION`**; indeks `IDX_recurring_rules_accountId` |
| `categoryId` | uuid null | FK `FK_recurring_rules_categoryId` (`RECURRING_RULES_CATEGORY_FK`) → `categories` **`NO ACTION`** |
| `amount` | bigint | `bigintTransformer`, CHECK `CHK_recurring_rules_amount` (≥ 1) |
| `note` | varchar(200) null | |
| `frequency` | varchar(7) | CHECK `CHK_recurring_rules_frequency`: `daily`/`weekly`/`monthly` |
| `dayOfWeek` | smallint null | CHECK `CHK_recurring_rules_day_of_week` (1..7, 1 = Senin) |
| `dayOfMonth` | smallint null | CHECK `CHK_recurring_rules_day_of_month` (1..31) |
| `startOn`, `nextRunOn`, `lastRunOn` | date (dua terakhir null) | `nextRunOn = null` saat dijeda |
| `pausedAt` | timestamptz null | |
| `lastError` | varchar(64) null | kode error occurrence terakhir yang ditolak writer |

- `CHK_recurring_rules_schedule`: `(frequency = 'weekly') = (dayOfWeek IS NOT NULL) AND (frequency = 'monthly') = (dayOfMonth IS NOT NULL)` (daily ⇒ keduanya null).
- `CHK_recurring_rules_category`: `(type = 'expense') = (categoryId IS NOT NULL)` (expense wajib kategori, income tanpa kategori, D-29).
- Indeks parsial `IDX_recurring_rules_nextRunOn_active ON (nextRunOn) WHERE pausedAt IS NULL` (`RECURRING_RULES_DUE_INDEX`) untuk pencarian jatuh tempo worker. Ditulis manual di migrasi; entitas `@Index(..., { synchronize: false })` (pola `UQ_goals_user_primary`).
- FK `NO ACTION` (pola D-30): hapus akun/kategori yang dirujuk aturan → 23503 (`constraint` = nama FK di atas; dasar 409 `accountHasRecurringRules`, S3-BE-6). `DELETE FROM users` tetap meng-cascade semuanya.

### 7.14 Migrasi `CreateSprint3`
Di-generate `pnpm mg`, lalu dirapikan. Tambahan manual: indeks parsial §7.13 dan perubahan CHECK `transactions` (TypeORM tidak mendeteksi perubahan ekspresi CHECK bernama sama). Aman untuk data lama: CHECK `source` hanya melebar, dan CHECK kategori baru setara dengan yang lama untuk `manual`/`adjustment`. `down` dimulai dari mengembalikan CHECK `transactions`, sehingga bila sudah ada transaksi `recurring`, `down` gagal 23514 dan seluruhnya dibatalkan (migrasi tidak menghapus data keuangan; transaksi itu dihapus/diubah manual dulu). Diuji naik → turun → naik pada DB berisi transaksi manual/penyesuaian/transfer/pemasukan (isi baris identik).

### 7.15 `advice_log` (F09, K-S4-4, K-S4-8, S4-BE-1)
Migrasi `src/database/migrations/1797919598669-CreateSprint4.ts` (satu migrasi untuk seluruh skema S4, §7.15–§7.18). Entitas `AdviceLog` (`src/modules/advice/entities/advice-log.entity.ts`) `extends UserOwnedEntity`; enum `AdviceRuleCode`, `AdviceFeedback` (`src/modules/advice/enums/`). Dihapus permanen oleh pembersihan harian (`shownOn` > 180 hari, A-S4-6).

| Kolom | Tipe | Aturan |
| --- | --- | --- |
| `ruleCode` | varchar(3) | CHECK `CHK_advice_log_rule_code`: `R01`..`R05` |
| `message` | varchar(300) | Bahasa Indonesia, berisi angka rupiah (`ADVICE_MESSAGE_MAX_LENGTH`) |
| `amount` | bigint null | `bigintTransformer`; CHECK `CHK_advice_log_amount` (`null` atau ≥ 0) |
| `shownOn` | date | tanggal lokal pengguna |
| `feedback` | varchar(12) null | CHECK `CHK_advice_log_feedback`: `helpful`/`not_helpful` |
| `feedbackAt` | timestamptz null | waktu umpan balik terakhir |

- Unik `UQ_advice_log_userId_ruleCode_shownOn` (`ADVICE_LOG_USER_RULE_DAY_UNIQUE`): target `ON CONFLICT ("userId", "ruleCode", "shownOn") DO NOTHING` evaluasi worker (idempoten).
- Indeks `IDX_advice_log_userId_shownOn`: saran hari ini, batas 2/hari, jeda 3 hari per aturan.

### 7.16 `push_subscriptions` (F10-2, A-S4-1, A-S4-2, S4-BE-1)
Entitas `PushSubscription` (`src/modules/notifications/entities/push-subscription.entity.ts`) `extends UserOwnedEntity`. Dihapus permanen (pencabutan, 404/410 layanan push, batas 10 per pengguna).

| Kolom | Tipe | Aturan |
| --- | --- | --- |
| `endpoint` | varchar(2048) | unik GLOBAL `UQ_push_subscriptions_endpoint` (`PUSH_SUBSCRIPTIONS_ENDPOINT_UNIQUE`) |
| `p256dh` | varchar(255) | kunci publik ECDH klien (base64url) |
| `auth` | varchar(64) | rahasia autentikasi klien (base64url) |
| `userAgent` | varchar(255) null | tampilan/debug saja |

- Indeks `(userId)` dari `UserOwnedEntity`. Endpoint unik lintas pengguna: pendaftaran ulang memakai `ON CONFLICT ("endpoint") DO UPDATE SET "userId" = …` sehingga langganan berpindah ke pengguna terakhir (satu peramban = satu akun aktif).
- **SSRF (kontrak S4 §2, T4).** Server mengirim HTTP ke `endpoint` dari klien, jadi DB tidak cukup: aplikasi (S4-BE-2) hanya menerima `https`, port 443, tanpa kredensial URL, host berakhiran daftar layanan push di kode (`fcm.googleapis.com`, `.push.services.mozilla.com`, `.notify.windows.com`, `web.push.apple.com`, `.push.apple.com`). Rincian dan uji di §8 modul notifikasi (S4-BE-2).

### 7.17 `notification_log` (F10-2, K-S4-3, K-S4-8, S4-BE-1)
Entitas `NotificationLog` (`src/modules/notifications/entities/notification-log.entity.ts`) `extends UserOwnedEntity`; enum `NotificationKind` (`src/modules/notifications/enums/`). Dihapus permanen oleh pembersihan harian (`sentOn` > 60 hari, A-S4-6).

| Kolom | Tipe | Aturan |
| --- | --- | --- |
| `kind` | varchar(16) | CHECK `CHK_notification_log_kind`: `limit80`/`limit100`/`dailySummary`/`billReminder` (notifikasi uji tidak dicatat) |
| `refKey` | varchar(100) | tanggal lokal `YYYY-MM-DD`, atau `ruleId:dueOn` untuk `billReminder` |
| `sentOn` | date | tanggal lokal saat diklaim |

- Unik `UQ_notification_log_userId_kind_refKey` (`NOTIFICATION_LOG_USER_KIND_REF_UNIQUE`): baris diklaim dengan `ON CONFLICT … DO NOTHING` SEBELUM dikirim (at-most-once, K-S4-8, D-59).
- Indeks `IDX_notification_log_sentOn` untuk pembersihan.

### 7.18 Migrasi `CreateSprint4`
Di-generate `pnpm mg`, lalu dirapikan; isinya hanya objek S4 (tanpa DROP tabel/kolom lain). Urutan `up`: tiga tabel + indeks/unik/CHECK, `users.notificationSettings` (jsonb NOT NULL DEFAULT literal kontrak; pengguna lama ikut terisi), `users.trackingStartOn`, **pengisian data manual** `trackingStartOn = min(periodStart)` anggaran pengguna yang `income IS NOT NULL` (pengguna tanpa anggaran ber-income tetap `null`), indeks `IDX_transactions_userId_updatedAt`, FK `userId` CASCADE. Migrasi tidak menghapus baris apa pun; snapshot lama sebelum `trackingStartOn` (D-47) tetap di tabel dan diabaikan pembaca (D-56). `down` membalik semuanya (FK, indeks, dua kolom `users`, tiga tabel) tanpa menyentuh data S1–S3. Diuji naik → turun → naik pada DB berisi data S3 (pengguna dengan anggaran ber-income/tanpa income/tanpa anggaran, snapshot, transaksi termasuk tombstone, juga dengan baris di tabel S4 saat `down`): isi `transactions`, `daily_snapshots`, `budgets`, `accounts`, `categories`, `users` (kolom S1–S3) identik, `trackingStartOn` benar. `pnpm mg` setelahnya: "No changes".

## 8. Modul fitur
Semua modul fitur G2 terdaftar di `AppModule` (§5.8); e2e masing-masing memakai `createTestApp({ imports: [XModule] })` (`UsersModule` sudah membawa `AuthModule` dan `CategoriesModule`). Semua rute memakai `@UseGuards(JwtAuthGuard)` dan `@CurrentUser('id')`; `userId` tidak pernah diambil dari body.

### 8.1 Profil dan akun `GET/PATCH/DELETE /me` (F01-4, F01-5, D-06, D-25, D-40, S1-BE-7, S1-BE-9, S3-BE-5)
Modul `src/modules/users/` (`UsersModule`; mengekspor `UsersService` dan `UsersRepository`; mengimpor `AuthModule`).

- **`MeController`** (`@Controller('me')`, `JwtAuthGuard` di level controller): tanpa `:id`, `userId` hanya dari `@CurrentUser('id')`.
  - `GET /me` → 200 `{ data: MeDto }` (`ResponseMeDto` = `ResponseUserDto` + `pendingTimezone`, `excludeExtraneousValues`; `passwordHash` tidak pernah keluar).
  - `PATCH /me` body `UpdateUserDto` `{ name?, username?, timezone?, periodStartDay? }` → 200 `{ data: MeDto }`.
  - `pendingTimezone: { timezone, effectiveOn } | null` (`PendingTimezoneDto`) dirakit `@Transform` dari `users.pendingTimezone` + `pendingTimezoneEffectiveOn`. Sesi auth (`AuthSessionDto.user`: login/register/refresh) tetap `ResponseUserDto` **tanpa** `pendingTimezone` (D-49); FE membacanya dari `GET /me`.
  - `DELETE /me` body `{ password }` → 204, hapus akun permanen (konfirmasi sandi, throttle): lihat §5.9.
- **Validasi `UpdateUserDto`** (kode error = constraint pertama per field):

  | Field | Aturan | Kode |
  | --- | --- | --- |
  | `name` | trim, string 1–100 | `isString`, `minLength`, `maxLength` |
  | `username` | `@IsUsername()` (trim + lowercase, `^[a-z0-9_.]{3,30}$`) | `isString`, `matches` |
  | `timezone` | `@IsTimeZone()` | `isTimeZone` (juga untuk non-string) |
  | `periodStartDay` | int 1–31 | `isInt`, `min`, `max` |

  Semua field opsional, tetapi `null` **ditolak** (pakai `@ValidateIf(v !== undefined)`, bukan `@IsOptional()`, karena kolom profil NOT NULL). Properti lain (`email`, `id`, `passwordHash`, …) → 400 `whitelistValidation`; email tidak bisa diubah di Sprint 1.
- **`@IsTimeZone()`** (`src/modules/users/validators/is-time-zone.validator.ts`): valid bila `new Intl.DateTimeFormat('en', { timeZone })` tidak melempar (sama dengan engine `toLocalDate`). Offset tetap (`+07:00`, `-05:00`) **ditolak** walau diterima `Intl`, karena bukan nama IANA (D-06). Nilai disimpan apa adanya (tidak dikanonikkan).
- **`UsersService`**:
  - `findProfileOrFail(userId)`: user tidak ada (token masih berlaku setelah akun dihapus, D-20) → **401 `tokenInvalid`**, bukan 404, supaya klien jatuh ke alur refresh → keluar.
  - `updateProfile(userId, dto)`: hanya field yang nilainya **berbeda** dari DB yang ditulis (`UPDATE … SET <changes>, updatedBy = userId`), lalu dibaca ulang. Tidak ada perubahan (termasuk mengirim username sendiri dalam kapitalisasi apa pun) → tanpa `UPDATE`, `updatedAt` tetap, 200.
  - Username bentrok dengan pengguna lain → 409 `{ code: 'usernameTaken', attr: 'username' }`. Ditegakkan oleh `UQ_users_username` (23505 + `constraint`), bukan cek awal, jadi aman terhadap race; case-insensitive karena username tersimpan lowercase.
- **Ganti zona waktu berlaku besok (D-06, D-40, kontrak S3 §5).** `PATCH /me { timezone }` tidak lagi menulis `users.timezone`. `updateProfile(userId, dto, now = new Date())`:

  | `timezone` yang dikirim | Efek |
  | --- | --- |
  | sama dengan `timezone` efektif | pending dihapus (kedua kolom `NULL`); tanpa pending → tanpa `UPDATE` |
  | sama dengan `pendingTimezone` yang ada | tidak berubah, `effectiveOn` awal dipertahankan (tanpa `UPDATE`) |
  | zona lain | pending baru menimpa yang lama; `pendingTimezoneEffectiveOn` = besok menurut zona **efektif** pada `now` |
  | bukan IANA | 400 `isTimeZone` seperti sebelumnya |

  "Besok" = `toLocalDate(now, zona efektif)` + 1 hari kalender (aritmetika UTC atas label tanggal, bebas DST). `timezone` di respons tetap zona efektif; field lain di body yang sama langsung ditulis (A-6 S2). Pembaca `users.timezone` lain (serialisasi `occurredAt`, validasi `occurredOn` writer, periode anggaran, batas harian) tetap memakai zona efektif selama pending.
- **Penerapan oleh worker: `UsersService.applyPendingTimezones(now) → { applied, failed }`** (langkah 1 tick, §8.9).
  - Syarat: tanggal lokal `now` di zona lama **dan** zona baru sama-sama ≥ `effectiveOn`, sehingga tanggal lokal pengguna tidak pernah mundur. Contoh `effectiveOn` 2027-01-02: Jakarta → New York dan New York → Jakarta sama-sama berlaku pada 2027-01-02T05:00Z.
  - Kandidat: `pendingTimezone IS NOT NULL AND pendingTimezoneEffectiveOn <= tanggal UTC now + 1`, keyset per `id` (`PENDING_TIMEZONE_PAGE_SIZE` = 100). Saringan aman karena tanggal lokal zona mana pun ≤ tanggal UTC + 1. Kandidat yang belum memenuhi syarat dilewati tanpa transaksi.
  - Per pengguna satu transaksi: `lockUserWrites` (berurutan dengan writer yang membaca `users.timezone`), lalu `UPDATE … SET timezone = "pendingTimezone", pending = NULL` bersyarat pada nilai yang dievaluasi. `PATCH /me` serentak yang mengganti/menghapus pending → 0 baris (dievaluasi ulang tick berikutnya).
  - Kegagalan satu pengguna → `Logger.error` dengan id, `failed += 1`, pengguna lain tetap diproses. Idempoten; tidak menyentuh `daily_snapshots` (F07-5). Selisih zona > 24 jam boleh melewati satu label tanggal tanpa snapshot (kontrak §5).
- Perubahan `periodStartDay` di tengah periode: A-6 (S2).
- **Uji (S3):** `test/pending-timezone.e2e-spec.ts` (set/ganti/kirim ulang/hapus pending, 400, gabungan field, `occurredAt` sinkron sebelum dan sesudah diterapkan, dua arah Jakarta ↔ New York dengan `now` disuntik, idempoten, kegagalan per pengguna, > 100 kandidat, snapshot tidak tersentuh), `test/me.e2e-spec.ts`, `users.service.spec.ts` (`effectiveOn` per zona, pergantian tahun, kabisat).

### 8.2 Akun / dompet (F04, S1-BE-6, S2-BE-6, S3-BE-6)
`AccountsModule` (`src/modules/accounts/`) mengekspor `AccountsService`. Model data: §7.4.

| Rute | Catatan |
| --- | --- |
| `GET /accounts` | `FilteringAccountDto` = `QueryParameterDto` tanpa `search`/`withDeleted`/`onlyDeleted` (dikirim → 400 `whitelistValidation`) + `status=active\|archived\|all` (default `active`, di luar itu 400 `isIn`). `active` → `archivedAt IS NULL`, `archived` → `IS NOT NULL`. `orderBy`: `createdAt`, `name`. |
| `POST /accounts` | `{ name, type, icon, openingBalance }`, semuanya wajib → 201 |
| `GET /accounts/:id` | 404 `notFound` bila tidak ada atau milik pengguna lain (D-15). `balance` = rumus F04-4 (lihat "Saldo"). |
| `PATCH /accounts/:id` | Semua field opsional + `archived?: boolean`. `archived: true` → `archivedAt = COALESCE("archivedAt", now())` (waktu arsip pertama dipertahankan, idempoten); `false` → `null`. Body kosong → 200 tanpa perubahan. `openingBalance` tetap boleh diubah walau akun sudah bertransaksi (K-9 a): saldo bergeser sebesar selisihnya, transaksi lama tidak disentuh. Respons memuat `balance` terbaru. |
| `DELETE /accounts/:id` | **204** tanpa body (hard delete). 404 `notFound` (tidak ada / milik pengguna lain / sudah dihapus). **409 `accountHasTransactions`** (`attr: id`) bila ada baris `transactions` milik pengguna dengan `accountId` **atau** `toAccountId` = akun ini, **termasuk tombstone** (`deletedAt` terisi, D-30). Jalan keluar bagi pengguna: arsipkan lewat `PATCH { archived: true }`. |

Validasi (`dto/account-field.decorators.ts`, dipakai create dan update; error pertama yang dikirim mengikuti urutan berikut):
- `name`: trim → `isNotEmpty` → `isString` → `maxLength` (50).
- `type`: `isNotEmpty` → `isIn`.
- `icon`: `isNotEmpty` → `isString` → `matches`.
- `openingBalance`: `isNotEmpty` → `isInt` → `min` (0) → `max` (`MAX_SAFE_INTEGER`). String angka (`"100"`) ditolak `isInt`.
- PATCH memakai `IsOmittable()` (`ValidateIf(v !== undefined)`), bukan `PartialType`/`@IsOptional()`, karena `@IsOptional()` meloloskan `null` sampai ke kolom NOT NULL (500). Pada PATCH, `null` → 400 (`isNotEmpty`, atau `isBoolean` untuk `archived`).

**Saldo (F04-4, S2-BE-6).** `ResponseAccountDto.balance` bukan lagi `@Transform(openingBalance)`. `AccountsService` menghitungnya dan memasangnya ke entitas (`AccountWithBalance`) sebelum `plainToInstance`:

```
balance = openingBalance + Σ income − Σ expense − Σ transfer(asal) + Σ transfer(tujuan)
```

- Hanya transaksi `deletedAt IS NULL`; tombstone tidak dihitung. Penyesuaian saldo (`source = adjustment`, D-10) bertipe income/expense sehingga ikut terhitung tanpa cabang khusus.
- Satu query agregat untuk seluruh ID akun pada halaman (list, detail, create, update), tanpa N+1: `AccountsRepository.sumMovements(userId, accountIds)` = dua `SELECT ... GROUP BY` di-`UNION ALL` (cabang `accountId` dan cabang transfer `toAccountId`, masing-masing memakai indeks `IDX_transactions_accountId` / `IDX_transactions_toAccountId`) lalu dijumlahkan per akun. Query difilter `userId` (D-15). Akun tanpa transaksi → `balance = openingBalance`.
- Penjumlahan memakai `bigint` JS, lalu diperiksa `Number.isSafeInteger` (D-13). Di luar rentang → `RangeError` (500), bukan pembulatan diam-diam. Saldo boleh negatif (pengeluaran melebihi saldo awal).
- `orderBy=balance` tetap ditolak (400 `isIn`): saldo bukan kolom.
- Tabel kasus untuk spec paritas FE (FE-2): awal 100.000; income 50.000; expense 20.000; transfer keluar 10.000; transfer masuk 5.000; penyesuaian income 3.000; penyesuaian expense 1.000; tombstone (expense/income/transfer masuk/transfer keluar) diabaikan → **127.000**; akun lawan transfer (awal 0): +10.000 − 5.000 = **5.000**.

**Hapus akun (F04-5, D-16, B4).** `AccountsService.remove(userId, id)`, dalam satu transaksi DB:
1. `lockUserWrites(manager, userId)` (advisory lock per pengguna, sama dengan penulis transaksi/sinkron) supaya DELETE tidak menyalip batch sinkron pengguna yang sama.
2. Akun harus ada, milik `userId`, `deletedAt IS NULL`; selain itu 404.
3. `EXISTS` pada `transactions` (`accountId = id OR toAccountId = id`, semua baris termasuk tombstone) → 409 `accountHasTransactions`.
4. `EXISTS` pada `recurring_rules` (`userId`, `accountId = id`; aktif maupun dijeda) → 409 `accountHasRecurringRules` (`attr: id`, S3-BE-6). Jalan keluar: hapus aturannya (`DELETE /recurring/:id`) atau arsipkan akun.
5. `DELETE FROM accounts WHERE id AND userId`.

Urutan cek: transaksi dulu. Akun bertransaksi tidak bisa dihapus sama sekali (jalan keluarnya arsip), jadi kode itu yang paling berguna bila keduanya berlaku; aturan berulang masih bisa dihapus pengguna.

Penulis yang tidak mengambil kunci (atau transaksi yang belum commit) tetap tertahan FK `NO ACTION`: `QueryFailedError` 23503 dipetakan **per nama constraint** (`CONFLICT_BY_FOREIGN_KEY`): `FK_transactions_accountId`, `FK_transactions_toAccountId` → 409 `accountHasTransactions`; `FK_recurring_rules_accountId` (`RECURRING_RULES_ACCOUNT_FK`) → 409 `accountHasRecurringRules`. 23503 dengan constraint lain (mis. `FK_transactions_categoryId`) diteruskan apa adanya (filter global hanya memetakan FK `userId`). Dibuktikan e2e untuk kedua tabel: insert yang belum commit menahan DELETE; setelah commit hasilnya 409.

Kontrak (§3.3 #20, S3 §3): bentuk `AccountDto` tidak berubah; `balance` kini mengikuti F04-4. `DELETE /accounts/:id`: 204 / 404 `notFound` / 409 `accountHasTransactions` atau `accountHasRecurringRules` (`attr: "id"`, `type: "conflictError"`); `@ApiConflictResponse` memuat kedua kode.

E2E: `test/accounts.e2e-spec.ts` (saldo, DELETE, IDOR, balapan FK; S3 "aturan berulang": aktif, dijeda, pemasukan → 409, akun lain → 204, setelah aturan dihapus → 204, transaksi + aturan → `accountHasTransactions`, balapan insert aturan vs DELETE → 409). Unit: `accounts.service.spec.ts` (agregat satu kali per halaman, rentang safe integer, urutan kunci → cek → hapus, pemetaan 23503 per constraint).

### 8.3 Kategori (F06, S1-BE-5)
`CategoriesModule` (`src/modules/categories/`). Model data: §7.3.

- **Endpoint** (§2.3 #11–#12 breakdown):
  - `GET /categories`: `status=active|archived|all` (default `active`, berdasarkan `archivedAt`), `kind=flexible|fixed` (opsional), `page/limit/isPaginate/orderBy` (`createdAt`, `name`). Nilai di luar daftar → 400 `isIn`. `FilteringCategoriesDto` = `QueryParameterDto` tanpa `search`/`withDeleted`/`onlyDeleted` (`OmitType`, seperti accounts §8.2): dikirim → 400 `whitelistValidation`.
  - `POST /categories` `{ name, kind, monthlyLimit? }` → 201. `monthlyLimit` tidak dikirim/`null` → `null`.
  - `GET /categories/:id`, `PATCH /categories/:id` `{ name?, kind?, monthlyLimit?: number|null, archived?: boolean }`. Hanya field yang dikirim yang diubah. `name`/`kind`/`archived` bernilai `null` ditolak (400), `monthlyLimit: null` menghapus jatah. Milik pengguna lain / tidak ada → 404 `notFound`.
  - **Tidak ada `DELETE`** (PRD hanya mengatur arsip); rute DELETE hasil generator dihapus.
- **Arsip idempoten:** `archived: true` → `archivedAt = COALESCE("archivedAt", now())` dalam satu `UPDATE` (arsip ulang mempertahankan waktu arsip pertama); `archived: false` → `null`.
- **Validasi:** `name` string 1–50 setelah trim (`isString`/`minLength`/`maxLength`), `kind` `isIn`, `monthlyLimit` `isInt`, `min` 1, `max` `Number.MAX_SAFE_INTEGER` (mencegah `RangeError` transformer → 500). Properti lain (`userId`, `archivedAt`, `id`) → 400 `whitelistValidation`.
- **`CategoriesService.seedDefaults(userId, manager: EntityManager)`** (diekspor `CategoriesModule`, dipakai provisioning S1-BE-8): satu `INSERT` multi-baris di transaksi pemanggil, `monthlyLimit` null. Daftar `DEFAULT_CATEGORIES` (D-23):
  - Fleksibel: Makan, Transport, Belanja harian, Hiburan, Kesehatan, Lainnya.
  - Tetap: Sewa, Listrik, Internet, Cicilan, Langganan.
  Tidak idempoten: dipanggil sekali per pengguna; panggilan ulang gagal 23505 (bentrok nama).
- Validasi Σ jatah ≤ F belum ada (S2).
- **Uji:** `src/modules/categories/categories.service.spec.ts` (seed D-23, pemetaan 409), `test/categories.e2e-spec.ts` (IDOR GET/PATCH → 404, `userId` di body → 400, arsip/buka arsip idempoten, filter `status`/`kind`, 409 beda kapitalisasi, validasi, paginasi).

### 8.4 Transaksi inti: `TransactionWriter` dan `flexibleSpent` (F05-5, F05-6, F04-3, F06-2, F08-2, D-09, D-10, D-15, D-17, D-27, D-48, S2-BE-4, S3-BE-4)
`TransactionsModule` (`src/modules/transactions/`) **tanpa controller**: semua tulis transaksi lewat `POST /sync/transactions` (K-11, D-36; dipasang S2-BE-5). Mengekspor `TransactionWriter` dan `TransactionsService`. Model data: §7.7.

**`TransactionWriter.apply(manager, userId, operation, options?) → { status, transaction, errors }`** (`transaction-writer.service.ts`)

| Pemanggil | Tanda tangan | `status` |
| --- | --- | --- |
| Sinkron (`SyncService`) | `apply(manager, userId, operation)` → `TransactionWriteResult` | `created`/`updated`/`deleted`/`conflict`/`rejected` |
| Worker transaksi berulang (§8.11) | `apply(manager, userId, operation, { origin: 'system' })` → `SystemWriteResult` | sama, ditambah `duplicate` |

- `origin` (`WriteOrigin = 'sync' | 'system'`, default `'sync'`) adalah argumen kode, **tidak pernah dibaca dari payload**: `SyncService` tidak meneruskannya; `origin` di amplop operasi diabaikan, di `data` → `whitelistValidation`. Semua aturan lain (amplop, DTO, kombinasi tipe, `occurredOn` ≤ hari ini + 1, kepemilikan akun/kategori) identik di kedua jalur (D-48).
- **Kontrak pemanggil (kedua jalur):** sudah di dalam transaksi DB dan memegang `lockUserWrites(manager, userId)` (§3.4). Kunci itu yang membuat cek-lalu-tulis bebas balapan per pengguna dan urutan commit = urutan `syncSeq`. Writer tidak mengurus `sync_receipts`; `duplicate` sinkron tetap dari receipt (S2-BE-5), `duplicate` writer hanya untuk `origin: 'system'` (tabel di bawah).
- `operation` bertipe `unknown` (JSON mentah dari body sinkron; tipe kontrak: `SyncOperation` di `interfaces/sync-operation.interface.ts`). Operasi yang salah **tidak pernah melempar**, hasilnya `rejected` + `errors[{code, detail, attr}]` (bukan 400). Pengecualian satu-satunya: pengguna sudah tidak ada (token akun terhapus, D-20) → 401 `tokenInvalid`; galat DB tak terduga diteruskan.
- `status` ∈ `created`, `updated`, `deleted`, `conflict`, `rejected`. `transaction` = baris server terkini termasuk tombstone, atau `null` bila tidak ada baris milik pengguna ini. `rejected` karena `data` tidak valid pada update mengembalikan baris server yang ada; `idConflict`, `notFound`, dan penolakan create tidak mengembalikan baris.

| Operasi | Kondisi | Hasil |
| --- | --- | --- |
| Create (`baseVersion: null`) | `id` belum ada | `INSERT` dengan `version = 1`, `syncSeq = nextval(...)`, `clientId` = clientId operasi → `created` |
| | `id` milik pengguna ini, `origin: 'system'` dan `clientId` sama | `duplicate` + baris server tanpa tulis (proses ulang kemunculan yang sama, kontrak S3 §3.1), juga untuk tombstone: transaksi berulang yang sudah dihapus pengguna **tidak dibuat ulang** |
| | `id` milik pengguna ini, selain itu | `conflict` + baris server (tidak menimpa), sebelum `data` divalidasi |
| | `id` milik pengguna lain | `rejected` `idConflict` (`attr: id`), tanpa baris |
| | `clientId` sudah dipakai transaksi lain | `rejected` `idConflict` (`attr: clientId`) |
| Update (`baseVersion` int ≥ 1) | baris tidak ada **atau milik pengguna lain** | `rejected` `notFound` (keduanya identik, tanpa bocor) |
| | sudah dihapus | `conflict` + tombstone (hapus menang) |
| | `baseVersion ≠ version` | `conflict` + baris server (server menang) |
| | lainnya | `data` = keadaan penuh, divalidasi, lalu `UPDATE … version = version + 1, syncSeq = nextval(...)` → `updated` |
| Delete (`deleted: true`) | `baseVersion` diabaikan | baris milik pengguna, hidup → `deletedAt = now()`, `version + 1`, `syncSeq` baru → `deleted` |
| | sudah tombstone | `deleted` idempoten (tanpa menaikkan `version`/`syncSeq`) |
| | tidak ada / milik pengguna lain | `rejected` `notFound` |

Urutan pemeriksaan (`validation.ts`, `transaction-rules.ts`): (1) amplop operasi (`clientId`/`id` UUID, `baseVersion` int ≥ 1 atau null, tepat satu dari `data` atau `deleted: true`; kode `isUuid`, `isInt`, `min`, `equals`, `isObject`, dan `operationInvalid`); (2) keberadaan/kepemilikan baris dan versi (tabel di atas); (3) `data` lewat `TransactionInputDto` dengan `validate()` per operasi (`whitelist` + `forbidNonWhitelisted`, satu error per field = constraint pertama), field wajib hadir (`toAccountId`, `categoryId`, `note` boleh `null`), `note` di-trim dan `''` → `null`; (4) aturan sumber, kombinasi tipe, dan `occurredOn`; (5) kepemilikan akun/kategori. Tahap 4 mengumpulkan semua error sebelum menolak.

Aturan sumber (`validateSource`, kontrak S3 §4): create `source: 'recurring'` dengan `origin` ≠ `system` → `sourceNotAllowed`; update dengan `data.source` ≠ `source` baris server → `sourceImmutable` (kedua jalur; baris `recurring` boleh diubah selama `source` tetap `recurring`); hapus tidak memeriksa sumber.

| Kode | Kapan |
| --- | --- |
| `sourceNotAllowed` (`attr: source`) | create `source = recurring` dari sinkron (S3) |
| `sourceImmutable` (`attr: source`) | update yang mengganti `source` (mis. manual ↔ recurring, adjustment → recurring, manual → adjustment) (S3) |
| `categoryRequired` | pengeluaran `manual` atau `recurring` tanpa kategori |
| `categoryNotAllowed` | pemasukan (termasuk `recurring`) atau transfer dengan kategori |
| `transferInvalid` | transfer tanpa `toAccountId` atau `toAccountId = accountId`; `toAccountId` pada non-transfer; `source = recurring` bertipe transfer (S3, K-S3-4a; analog `adjustmentInvalid` `attr: type`) |
| `adjustmentInvalid` | `source = adjustment` bertipe transfer, atau dengan kategori/`toAccountId` |
| `occurredOnInFuture` | `occurredOn` > hari ini pengguna + 1. "Hari ini" = `toLocalDate({ instant: now, timeZone: users.timezone })` (engine, D-06), jadi satu query `users` per create/update |
| `accountNotFound` / `categoryNotFound` | `accountId`/`toAccountId`/`categoryId` bukan milik pengguna (query `id + userId`, sama untuk "tidak ada" dan "milik orang lain"). Akun/kategori yang diarsip **diterima** (A-16) |
| `minDate`, `isDateString`, `matches`, `isInt`, `min`, `max`, `maxLength`, `isIn`, `whitelistValidation`, … | constraint DTO; `occurredOn` ≥ `2000-01-01` dan kalender valid, `occurredAt` ISO 8601 **ber-offset** (pola yang sama dengan engine), `amount` int 1..`MAX_SAFE_INTEGER` |

Validasi kombinasi mencerminkan CHECK di §7.7, jadi pelanggaran selalu menjadi `rejected` yang jelas, bukan 23514/500.

**Tulis.** Query builder, bukan `repository.update()` (tidak menaikkan versi; default `syncSeq` tidak berlaku pada `UPDATE`). Baca memakai `withDeleted`. Kolom sistem (`userId`, `version`, `syncSeq`, `clientId`, `id`) tidak pernah berasal dari `data`. INSERT dan UPDATE dibungkus `manager.transaction(...)` (savepoint) supaya galat DB yang ditangkap tidak membatalkan transaksi DB pemanggil:
- 23503 pada `FK_transactions_accountId` / `FK_transactions_toAccountId` / `FK_transactions_categoryId` (akun/kategori hilang di antara pemeriksaan dan tulis, B4) → `rejected` `accountNotFound`/`categoryNotFound` (dipetakan per nama constraint; FK `userId` dibiarkan ke filter global → 401).
- 23505 pada create (balapan `id` antarpengguna, yang tidak berbagi kunci, atau `clientId` ganda) → baris dibaca ulang: milik pengguna lain/tidak ada → `idConflict`, milik sendiri → `conflict`.

**`TransactionsService.flexibleSpent(userId, { periodStart, today }, manager?) → { spentBeforeToday, spentToday }`** (`transactions.service.ts`, F06-2, BR-2)
- Satu query `SUM … FILTER` atas `transactions JOIN categories`. Dihitung: `type = 'expense' AND source <> 'adjustment' AND deletedAt IS NULL AND categories.kind = 'flexible'`. `kind` yang **berlaku sekarang** dipakai untuk seluruh periode (A-17). Pemasukan, transfer, penyesuaian, kategori tetap, tombstone, dan pengguna lain tidak masuk. `source <> 'adjustment'` berarti `manual` **dan `recurring`** ikut (BR-2, kontrak S3 §4): pengeluaran berulang berkategori fleksibel menambah U, yang berkategori tetap (tagihan) tidak.
- `spentBeforeToday` (U_prev) = `occurredOn ∈ [periodStart, today − 1]`; `spentToday` (s) = `occurredOn = today`. Transaksi bertanggal setelah `today` (toleransi `+1`, A-22) belum dihitung; `today < periodStart` → keduanya 0. Hasil `SUM(bigint)` (numeric) dikonversi lewat `bigintTransformer.from` (menolak non-safe integer).
- `manager` opsional supaya pemanggil di dalam transaksi DB membaca keadaan yang sama.

**`ResponseTransactionDto`** (`dto/response-transaction.dto.ts`, `plainToInstance(..., { excludeExtraneousValues: true })`) = `TransactionDto` kontrak §3.2. Berbeda dengan entitas (`deletedAt` `@Exclude`), DTO ini menyertakan `deletedAt` karena tombstone harus sampai ke klien.

**Uji:** unit `transaction-rules.spec.ts` (batas `occurredOn`, pemetaan 23503/23505 per constraint; S3: `validateSource` per origin dan pasangan sumber, `validateShape` untuk `recurring`) dan `validation.spec.ts` (amplop, `note`, `occurredAt` ber-offset); e2e `test/transactions-writer.e2e-spec.ts` (setiap status, `version`/`syncSeq` naik, hapus menang, IDOR akun/kategori/`toAccountId`/`id`, `occurredOn` hari ini + 1 vs + 2 per zona waktu, kombinasi tipe, savepoint 23505/23503 dengan transaksi pemanggil tetap berjalan, `flexibleSpent` untuk kategori fleksibel/tetap/penyesuaian/transfer/income/tombstone/pengguna lain dan SUM di atas int32; S3: `sourceNotAllowed`, `sourceImmutable` dengan baris/`version`/`syncSeq` tetap, update/hapus baris `recurring`, jalur internal `created`/`duplicate` termasuk setelah dihapus, `clientId` beda → `conflict`, penolakan bentuk/`occurredOnInFuture`/IDOR di jalur internal, `flexibleSpent` dengan `recurring`). `test/sync.e2e-spec.ts` (S3): create `recurring` ditolak juga bila `origin` diselundupkan, transaksi jalur internal muncul di pull dengan `source: 'recurring'`, update/hapus baris `recurring` lewat HTTP.

### 8.5 Anggaran `GET/PUT /budgets/current` (F02, D-03, D-04, D-08, D-11, D-31, D-32, S2-BE-7)
`BudgetsModule` (`src/modules/budgets/`, didaftarkan di `AppModule` oleh S2-BE-4). Modul tidak mengimpor `GoalsModule`: target utama dibaca langsung dari entitas `Goal`. Query berjalan lewat `EntityManager` (bukan repository modul), supaya BE-8/BE-9 memakai transaksi yang sama. Model data: §7.9, §7.10.

| Rute | Perilaku |
| --- | --- |
| `GET /budgets/current` | `200 {data: BudgetDto \| null}`. `null` hanya bila pengguna belum pernah punya anggaran (tidak ada baris yang dibuat). Bila periode berjalan belum ada tetapi pernah ada anggaran, periode itu dibuat lazy dengan menyalin periode terakhir. |
| `PUT /budgets/current` | Body `{ income?: number \| null, fixedItems?: FixedItemInput[] }`. Field yang tidak dikirim tidak berubah; `income: null` mengosongkan P; `fixedItems` mengganti **semua** butir. Membuat periode (anggaran pertama kosong, atau salinan) bila belum ada. `200 {data: BudgetDto}`. |

**Periode berjalan dan salin lazy (K-5, D-32).**
- "Hari ini" = `toLocalDate(now, users.timezone)`; hari mulai = `users.periodStartDay`. Anggaran berjalan = baris `periodStart <= hari ini <= periodEnd`.
- Tidak ada: ambil anggaran terakhir dengan `periodEnd < hari ini`. Tidak ada juga → `GET` mengembalikan `null`, `PUT` membuat anggaran pertama dengan `periodFor({today, periodStartDay})`.
- Ada: periode baru = `periodAfter({previousEnd, periodStartDay})`; bila `end` periode itu sudah lewat (pengguna absen) → `periodFor({today, periodStartDay})`. Ganti `periodStartDay` tidak menggeser periode berjalan; berlaku di periode berikutnya (periode transisi 1–31 hari). Tanggal tidak dihitung di service: semuanya engine (`periodFor`, `periodAfter`, `periodProgress`).
- Isi salinan: `income`, `fixedTotal`, dan butir tagihan (id baru) disalin; **jatah** dibuat dari `categories.monthlyLimit` kategori fleksibel aktif (D-11), bukan dari jatah periode lalu; `savingsTarget` dihitung ulang dari target utama saat ini (`savedAmount` terkini).
- Anggaran pertama (lewat `PUT`) juga membuat jatah dari default dan mengunci S dari target utama yang sudah ada.
- Balapan: `INSERT ... ON CONFLICT (userId, periodStart) DO NOTHING RETURNING id`; hanya pembuat yang menerima baris yang mengisi butir dan jatah, yang kalah membaca baris pemenang (setelah commit pemenang). `PUT` mengunci baris anggaran (`FOR UPDATE`) sebelum hapus + insert butir, sehingga dua `PUT` serentak tidak menggandakan butir.

**S dan F.**
- `budgets.savingsTarget` (S) diisi saat periode dibuat: `savingsNeed(...)` target tabungan utama aktif (`isPrimary AND archivedAt IS NULL`), 0 selain itu (termasuk target batas belanja). **Tidak** dihitung ulang saat `savedAmount` berubah (D-31). `BudgetsService.recomputeSavingsTarget(userId, manager)` dipanggil BE-8 hanya saat definisi target berubah (buat, hapus, arsip, ganti utama, `targetAmount`, `deadline`), di transaksi yang sama; tanpa anggaran periode berjalan tidak berbuat apa-apa.
- `BudgetDto.flexibleFund` = `flexibleFund({income, fixedTotal, primaryGoal}).F` dengan tabungan → `{monthlyNeed: savingsTarget}` dan batas belanja → `{cap: targetAmount}`. `income = null` → `flexibleFund`, `maxRealistic` = `null`, `savingsRejected = false`. `savingsRejected` = `rejected` engine (S > P − T). `totalDays` dari `periodProgress` (dihitung dengan `today = periodStart` agar tak bergantung jam).
- `overAllocated` = `allocationTotal > max(F, 0)`; `F = null` → `false`. Σ jatah = 0 tidak pernah dianggap melebihi dana, walau F negatif (selisih kecil dari kontrak §3.2: `allocationTotal > F`).

**Butir tagihan tetap (D-08, A-26).**
- Divalidasi per butir oleh `parseFixedItems` (`dto/parse-fixed-items.ts`), bukan lewat `BaseValidationPipe`: pipe hanya melaporkan constraint tingkat atas (error nested menjadi `unknown_error`). Error berbentuk `{code, detail, attr}` dengan `attr` berindeks (`fixedItems[2].amount`); semua butir dilaporkan sekaligus. Kode: `isNotEmpty`, `isString`, `maxLength`, `isInt`, `min`, `max`, `isUuid`, `isObject`, `whitelistValidation`. `fixedItems` di amplop: `isArray`, `arrayMaxSize` (50). Σ amount di atas safe integer → `max` dengan `attr: fixedItems`.
- `categoryId` butir harus milik pengguna dan `kind = fixed` (arsip diterima); selain itu 400 `fixedItemCategoryInvalid` dengan `attr: fixedItems[i].categoryId`. Seluruh PUT dibatalkan (termasuk periode yang baru dibuat).
- `userId` anak diisi dari anggaran yang sudah diverifikasi milik pengguna (FK komposit `(budgetId, userId)` menjadi lapisan kedua).
- Urutan `fixedItems` di respons: `dueDay` ascending (tanpa jatuh tempo terakhir), lalu `name`, lalu `id`. Tabel tidak punya kolom urutan, jadi urutan input tidak dipertahankan.

**Hari dilacak `users.trackingStartOn` (kontrak S4 §7, D-56, S4-BE-3).** Privat `markTrackingStart`: `UPDATE users SET "trackingStartOn" = <hari ini lokal> WHERE id = $user AND "trackingStartOn" IS NULL`, di transaksi yang sama dengan perubahan anggaran. "Hari ini lokal" = jam yang sama dengan penentuan periode berjalan.
- `PUT /budgets/current`: hanya bila `income` dikirim dan bukan `null` (`0` dihitung terisi). PUT yang ditolak (mis. `fixedItemCategoryInvalid`) di-rollback dan tidak mengisi.
- Salin periode lazy (`createMissingPeriod`, dipakai `GET/PUT /budgets/current`, `GET /daily-limit`, `ensureCurrent` worker snapshot): bila salinannya ber-`income`.
- Sekali terisi tidak berubah (mengosongkan lalu mengisi `income` lagi, atau ganti zona, tidak menggeser kolom). Dua PUT serentak aman: yang kedua menunggu kunci baris `users`, lalu `IS NULL` tidak lagi cocok. Urutan kunci di semua jalur: baris `budgets` dulu, lalu `users`.

**Antarmuka internal (dibekukan, §3.8).** `findCurrent(userId, manager?) → Budget | null` (lazy), `ensureCurrent(userId, manager) → Budget` (membuat anggaran pertama bila belum ada), `toDto(userId, budget, manager?) → BudgetDto` (parameter `manager` opsional ditambahkan di akhir), `recomputeSavingsTarget(userId, manager) → void`. Tanpa `manager`, `findCurrent` membaca dengan koneksi biasa dan hanya membuka transaksi bila harus menyalin periode.

**Uji.** `test/budgets.e2e-spec.ts` memalsukan hanya `Date` (`jest.useFakeTimers({ now, doNotFake: [...] })`: 2027-03-15 12:00 WIB) dan menggeser periode lewat `UPDATE budgets` untuk skenario salin, absen, dan periode transisi.

### 8.6 Sinkron `POST/GET /sync/transactions` (F05-6, NFR-REL, D-14, D-16, D-17, D-27, D-36, S2-BE-5)
`SyncModule` (`src/modules/sync/`, mengimpor `TransactionsModule`) adalah **satu-satunya jalur tulis transaksi** (K-11, D-36). Penulisan dan validasi per operasi tetap di `TransactionWriter` (§8.4); modul ini menambah tiga hal: kunci per pengguna, idempotensi (`sync_receipts`, §7.8), dan kursor pull. Model data: §7.7, §7.8.

| Rute | Perilaku |
| --- | --- |
| `POST /sync/transactions` | Body `{ operations: SyncOperation[] }` (1–100). `200 {data: SyncResultDto[]}`: satu hasil per operasi, **urutan = urutan permintaan**. Bukan 201. |
| `GET /sync/transactions?cursor=&limit=` | `200 {data: TransactionDto[], meta: {nextCursor, hasMore}}`, baris diurutkan `syncSeq` ASC **termasuk tombstone** (`deletedAt` terisi). Hanya baris milik pemanggil. |

**Validasi amplop (push).** `PushSyncDto` hanya memeriksa `operations`: `isArray`, `arrayMinSize` (1), `arrayMaxSize` (100) → 400 dengan `attr: operations`; properti lain di body → 400 `whitelistValidation`. Isi tiap operasi **sengaja tanpa `ValidateNested`/whitelist bersarang**: operasi yang rusak harus menjadi `rejected` miliknya sendiri (D-27), bukan 400 yang menolak seluruh batch lalu membuat antrean klien macet selamanya. Validasi per operasi dikerjakan `parseSyncOperation`/`TransactionWriter`. Elemen yang bukan objek (`null`, string, `{}`) → `rejected`.

**Pemrosesan push (`SyncService.push`).** Operasi diproses **berurutan** (bukan paralel), masing-masing dalam `dataSource.transaction` sendiri; batch **tidak atomik** dan galat tak terduga (500) di tengah batch tidak membatalkan operasi sebelumnya (klien mengirim ulang, sisanya dibalas `duplicate`). Per operasi, dalam transaksi itu:
1. `lockUserWrites(manager, userId)` (§3.4). Kunci dipegang **sebelum** cek receipt.
2. Cek `sync_receipts(userId, clientId)`. Ada → `replay` (di bawah), writer tidak dipanggil.
3. `TransactionWriter.apply` → status + baris + errors.
4. Simpan receipt `{userId, clientId, transactionId, status, errors}` (hasil **awal**). Hanya bila `clientId` berupa UUID; operasi tanpa `clientId` valid tetap `rejected` tanpa receipt.

Writer dipanggil tanpa opsi (`origin: 'sync'`), sehingga create `recurring` ditolak `sourceNotAllowed` dan receipt menyimpan penolakan itu seperti `rejected` lain (S3-BE-4).

Mengapa kunci sebelum cek receipt: dua push serentak yang membawa `clientId` sama (klien mencoba ulang saat balasan pertama belum sampai) tidak bisa sama-sama lolos cek; yang kedua menunggu, lalu melihat receipt → `duplicate`. Tanpa itu keduanya jalan ke writer dan yang kalah mendapat `conflict` palsu. Tidak ada `INSERT … ON CONFLICT` untuk receipt: unik `(userId, clientId)` hanya jaring pengaman, kunci yang menjamin.

**Replay (K-3).** Receipt ada → hasil awal `created`/`updated`/`deleted` dibalas `duplicate`; `conflict` dan `rejected` **diulang apa adanya** (`rejected` beserta `errors` tersimpan). Baris `transaction` selalu **keadaan server terkini** milik pengguna (dibaca ulang lewat `receipt.transactionId` + `userId`, termasuk tombstone), bukan salinan saat itu; receipt tanpa baris → `null`. Konsekuensi: operasi yang pernah `rejected`/`conflict` tidak pernah diterapkan belakangan walau keadaan server sudah berubah (klien membuat operasi baru), dan update yang sudah `updated` tidak diterapkan dua kali walau versi sudah maju. `clientId` ganda dalam satu batch diperlakukan sama (yang kedua `duplicate`; `id`-nya tidak dibuat). `clientId` yang sama milik pengguna lain tidak berhubungan (receipt per pengguna), tidak membocorkan hasil.

**Hasil per operasi (`ResponseSyncResultDto`).** `{clientId, id, status, transaction, errors}`. `clientId`/`id` adalah nilai dari operasi apa adanya; bila bukan string (operasi sangat rusak) → `''`. `errors` hanya terisi untuk `rejected`. Operasi atas `id` milik pengguna lain → `rejected` (`idConflict` untuk create, `notFound` untuk update/hapus) dengan `transaction: null`, tanpa mengungkap bahwa baris itu ada.

**`occurredAt` respons (kontrak selisih S2 §2).** `TransactionDto.occurredAt` di push (`SyncResultDto.transaction`, termasuk replay) dan pull adalah instan yang sama dengan yang tersimpan, ditulis ISO 8601 dengan offset zona `users.timezone` **pada instan itu**, mis. masukan `2026-12-21T00:30:00-05:00` untuk pengguna `Asia/Jakarta` → `2026-12-21T12:30:00.000+07:00` (milidetik selalu ditulis; offset nol → `+00:00`, bukan `Z`). `SyncService.timeZoneOf` membaca zona **sekali per request** sebelum push/pull; `zonedIsoFormatter` (`src/modules/transactions/zoned-iso.ts`) membuat satu `Intl.DateTimeFormat` lalu dipakai untuk setiap baris; offset dihitung dari waktu dinding zona vs instan, jadi DST (mis. `America/New_York` −05:00/−04:00, `Australia/Lord_Howe` +10:30/+11:00) dan zona tanpa DST benar. Jatuh ke UTC `Z` hanya bila `Intl` menolak zona (tidak seharusnya: `users.timezone` divalidasi `isTimeZone` saat ditulis) atau instan bersejarah ber-offset detik (LMT, mis. `Asia/Jakarta` sebelum 1924) yang tidak bisa ditulis `±HH:MM` tanpa menggeser instan. Mengganti zona profil hanya mengganti offset respons, bukan nilai tersimpan. Tanpa dependensi baru; engine tidak diubah.

**Pengguna terhapus (D-20).** Access token masih berlaku sesudah akun dihapus. `SyncService.timeZoneOf` (dibaca sebelum push dan pull) melempar 401 `tokenInvalid` bila pengguna tidak ada, jadi push dan pull pengguna terhapus berhenti di sini; pull yang dulu membalas 200 kosong kini juga 401. Di bawah ini tetap berlaku sebagai jaring pengaman (mis. akun dihapus di tengah batch). Writer melempar 401 `tokenInvalid` bila operasi lolos validasi struktur. Operasi rusak yang akan menyimpan receipt ditolak FK `userId` (23503); `SyncService` tidak menangkapnya, `AllExceptionFilter` (`isMissingUserForeignKey`, §5.9) yang memetakannya ke 401 `tokenInvalid` (bukan 500). FK lain pada receipt (`transactionId`) tetap 500. Transaksi DB operasi itu dibatalkan, tanpa receipt tersangkut.

**Pull (`SyncService.pull`).**
- `syncSeq > cursor` untuk `userId`, `withDeleted`, `ORDER BY syncSeq ASC LIMIT limit`. `limit` 1–500 (default 200; di luar itu 400 pada `limit`).
- `cursor` opsional; kosong (`?cursor=`) = dari awal. Pola `^(0|[1-9]\d{0,17})$` (keluaran server, muat di `bigint`), selain itu 400 `cursorInvalid` (`attr: cursor`; kode dari `ValidateBy` bernama `cursorInvalid`, bukan `matches`). FE membuang kursor dan menarik ulang dari awal pada kode ini.
- `nextCursor` = `syncSeq` baris terakhir sebagai string; halaman kosong → kursor masukan, atau `'0'` bila tanpa kursor. `hasMore` = jumlah baris = `limit` (bisa menghasilkan satu halaman kosong terakhir; klien berhenti pada halaman kosong).
- Pull **tanpa kunci**. Aman karena commit per pengguna berurutan sama dengan `syncSeq` (kunci di push): baris dengan `syncSeq` n hanya terlihat setelah semua baris `syncSeq` < n milik pengguna itu commit, jadi kursor yang sudah melewati n tidak pernah mendahului baris yang belum commit. Baris yang diubah/dihapus muncul sekali, di posisi `syncSeq` terbarunya. Celah `syncSeq` (nextval yang dibatalkan) tidak memengaruhi apa pun.

**Uji (`test/sync.e2e-spec.ts`, 57 tes).** `occurredAt` ber-offset zona pengguna (Asia/Jakarta untuk masukan `+07:00`, `-05:00`, `Z`; Asia/Makassar, Asia/Kolkata, America/New_York musim dingin dan panas) di push, replay, dan pull dengan instan sama; ganti zona profil hanya mengganti offset; pull pengguna terhapus → 401. Unit `src/modules/transactions/zoned-iso.spec.ts`: batas DST, zona setengah/tiga perempat jam, instan sebelum epoch, zona tak valid dan LMT → `Z`. Setiap status; urutan hasil dengan operasi rusak di tengah (string, `null`, `{}`, id bukan UUID); batch dikirim ulang → semua `duplicate` tanpa pergeseran `version`/`syncSeq` dan jumlah baris/receipt tetap; update dikirim ulang setelah perubahan lain; receipt `rejected` dan `conflict` tidak diterapkan belakangan; `clientId` ganda di satu batch; `baseVersion` basi dan di depan; hapus menang (termasuk `baseVersion` cocok); edit vs hapus; hapus idempoten; batas 100/101/0 dan amplop; **dua push serentak** dengan batch sama (tiap operasi `created` tepat sekali) dan berbeda (`syncSeq` unik, pull berhalaman lengkap dan berurutan); create `id` sama serentak dari dua perangkat; **pull tidak melihat baris sebelum commit yang di depannya** (satu transaksi menahan kunci setelah mengambil `syncSeq`, push kedua antre di kunci dibuktikan lewat `pg_locks`, pull di antaranya kosong, setelah commit urutan benar); pengguna berbeda tidak saling memblokir; tombstone di pull; `cursorInvalid` dan `limit`; isolasi pengguna (pull, `id`, `clientId`, akun milik orang lain); 401 tanpa token dan token pengguna terhapus, FK `transactionId` pada receipt tetap 500. Mutasi yang dicoba untuk memastikan tes menangkap bug: menghapus `lockUserWrites` dari push (2 tes gagal) dan membalas semua receipt sebagai `duplicate` (4 tes gagal).

### 8.7 Amplop `PUT /budgets/current/allocations/:categoryId` dan `POST .../move` (F06-3, F06-5, D-11, S2-BE-9)

`AllocationsModule` (`src/modules/allocations/`) mengimpor `BudgetsModule` (periode berjalan dan `BudgetsService.toDto`) dan didaftarkan di `AppModule` oleh S2-BE-5. Controller-nya di `budgets/current/allocations`, terpisah dari `BudgetsController` (`budgets/current`), jadi tidak ada tabrakan rute. Query lewat `EntityManager`, tanpa `TypeOrmModule.forFeature`.

| Rute | Perilaku |
| --- | --- |
| `PUT /budgets/current/allocations/:categoryId` | Body `{ amount: number \| null }` (`amount` wajib dikirim; int 1..MAX_SAFE, atau `null` = hapus jatah). `200 {data: BudgetDto}`. |
| `POST /budgets/current/allocations/move` | Body `{ fromCategoryId, toCategoryId, amount }` (UUID, UUID, int 1..MAX_SAFE). `200` (bukan 201) `{data: BudgetDto}`. |

### Transaksi dan penguncian
Setiap tulis berjalan dalam satu `dataSource.transaction`: (1) `lockUserWrites(manager, userId)`, (2) `BudgetsService.findCurrent(userId, manager)` (menyalin periode lazy bila hari ini sudah melewati periode terakhir; `null` → 404 `budgetNotFound`), (3) `SELECT ... FOR UPDATE` baris anggaran (sama seperti `PUT /budgets/current`). Cek Σ ≤ F dan penulisannya tidak bisa disalip tulis jatah lain. Pindah memakai dua update (asal, tujuan) di transaksi yang sama. Respons memakai `toDto` di transaksi yang sama.

### Aturan tulis jatah
- Kategori harus milik pengguna; kategori pengguna lain atau tidak ada sama-sama `404 notFound` (`attr: categoryId`, `fromCategoryId`, atau `toCategoryId`).
- `amount: null` menghapus baris (idempoten; boleh juga untuk kategori yang kini bukan fleksibel, sebagai pembersih sisa jatah lama, dan tanpa `income`).
- `amount` non-null: kategori harus `kind = flexible` (`400 categoryNotFlexible`, `attr: categoryId`), `income` terisi (`400 incomeRequired`), dan Σ setelah perubahan ≤ `max(F, 0)` (`400 allocationExceedsFund`, `attr: amount`). Batas `max(F, 0)` identik dengan `overAllocated` di `toDto`: F negatif berarti jatah apa pun ditolak.
- Cek Σ ≤ F hanya berlaku bila jatah kategori itu **naik**. Menurunkan jatah selalu diterima, supaya pengguna yang `overAllocated` (F turun sesudah jatah ditulis) bisa membereskan jatah satu per satu tanpa harus langsung lolos di bawah F (D-11: peringatan, tidak memblokir). Selisih kecil dari kalimat kontrak §3.5.
- Kategori yang diarsip diterima (A-16).

### Aturan pindah
- `fromCategoryId = toCategoryId` → `400 allocationSameCategory` (`attr: toCategoryId`; dicek sebelum akses DB).
- Kedua kategori milik pengguna (404 `notFound`) dan fleksibel (`400 categoryNotFlexible`, `attr` = sisi yang salah).
- `amount ≤ jatah asal` (asal tanpa jatah dihitung 0), selain itu `400 allocationInsufficient` (`attr: amount`). Σ tidak berubah, jadi tidak dicek terhadap F dan tidak butuh `income`.
- Jatah asal yang habis dihapus (tidak ada baris `amount = 0`; CHECK `amount >= 1`); jatah tujuan dibuat bila belum ada.

### Uji
`test/allocations.e2e-spec.ts` (jam dibekukan seperti `budgets.e2e-spec.ts`): Σ = F tepat vs +1, F negatif, income null, kategori tetap, IDOR (PUT dan move, kedua sisi), validasi body/param, `overAllocated` setelah `PUT /budgets/current` menurunkan income, salin periode lazy sebelum tulis, serta balapan dua PUT / dua pindah serentak (tepat satu lolos).

### 8.8 Target `GET/POST /goals`, `PATCH/DELETE /goals/:id` (F03, D-03, D-04, D-12, D-31, S2-BE-8)

`GoalsModule` (`src/modules/goals/`) didaftarkan di `AppModule` oleh S2-BE-5. Modul mengimpor `BudgetsModule` (`recomputeSavingsTarget`, `findCurrent`) dan `TransactionsModule` (`flexibleSpent`). Entitas: §7.11. `GoalsService extends UserScopedService<Goal>`; penulisan lewat `EntityManager` dalam satu transaksi.

| Rute | Perilaku |
| --- | --- |
| `GET /goals` | `status=active\|archived\|all` (default `active`), `page`/`limit`/`isPaginate`/`orderBy` (`createdAt`, `name`; default `createdAt:DESC`). `200 {data: GoalDto[], meta}`. `search`/`withDeleted`/`onlyDeleted` → 400 `whitelistValidation`. |
| `POST /goals` | Body `{ type, name, targetAmount, savedAmount?, deadline?, isPrimary? }`. `201 {data: GoalDto}`. |
| `PATCH /goals/:id` | Body `{ name?, targetAmount?, savedAmount?, deadline?, isPrimary?: true, archived?: boolean }` (`type` tidak bisa diubah). `200 {data: GoalDto}`. |
| `DELETE /goals/:id` | Hapus permanen (bukan arsip). `204`. |

### Aturan
- **Maks 3 aktif** (`archivedAt IS NULL`): POST dan buka arsip (`archived: false`) di atas batas → 409 `goalLimitReached` (`attr: goals`). Arsip tidak dihitung.
- **Tepat satu utama** di antara yang aktif (D-12):
  - target aktif pertama otomatis utama (walau `isPrimary: false`);
  - `isPrimary: true` (POST atau PATCH) **menurunkan yang lama dulu, baru menaikkan yang baru**, dalam satu transaksi (kalau tidak `UQ_goals_user_primary` → 23505); `isPrimary: false` pada PATCH → 400 `isIn`;
  - utama diarsip atau dihapus → target aktif tertua (`createdAt ASC, id ASC`) dinaikkan; tidak ada lagi → tanpa utama;
  - arsip menurunkan `isPrimary` target itu; membuka arsip tanpa target aktif lain menjadikannya utama, selain itu non-utama (kecuali `isPrimary: true` bersamaan); `archived: true` + `isPrimary: true` → 400 `goalArchived` (`attr: isPrimary`).
- **Serialisasi:** semua penulisan memegang `lockUserWrites(manager, userId)`, sehingga POST serentak tidak melewati batas 3 dan penggantian utama serentak tidak bertabrakan.
- **`goalPrimaryConflict` (kode di luar §3.7):** bila `UQ_goals_user_primary` tetap bentrok (23505) walau tulis memegang kunci (penulis yang melewati kunci, atau urutan turunkan → naikkan yang salah), `withPrimaryConflict` (`goal-errors.ts`) memetakannya ke 409 `goalPrimaryConflict` (`attr: isPrimary`, `detail` "Target utama berubah bersamaan. Muat ulang lalu coba lagi.") alih-alih 500; error 23505 lain diteruskan. Kode lain di luar §3.7: `deadlineNotAllowed` (batas belanja bertenggat) dan `goalArchived` (`archived: true` + `isPrimary: true`). FE menampilkan `detail` server untuk ketiganya.
- **S (D-31, K-6):** `BudgetsService.recomputeSavingsTarget(userId, manager)` dipanggil di transaksi yang sama hanya saat **definisi target utama** berubah: buat target yang menjadi utama, ganti utama, arsip/buka arsip/hapus yang mengubah utama, atau `targetAmount`/`deadline` target utama **berubah nilainya**. Mengirim ulang formulir utuh dengan nilai sama, `savedAmount` saja, atau mengubah target non-utama **tidak** menghitung ulang S.
- **BR-5 (A-20):** untuk target tabungan, `savingsNeed` (engine) dibandingkan dengan P − T lewat `flexibleFund` (`rejected`, `maxRealistic`) dari anggaran berjalan. Dicek saat: buat, `targetAmount`/`deadline` berubah, dan buka arsip. Tidak dicek saat `savedAmount` saja yang berubah, untuk batas belanja, atau bila `income` null/anggaran belum ada. Gagal → 400 `goalUnrealistic`, `attr: targetAmount`, `meta: { maxRealistic }` (= `flexibleFund(...).maxRealistic` = `max(0, P − T)`, sama dengan `BudgetDto.maxRealistic`). Teks `detail` masih menyebut angkanya, tetapi hanya untuk dibaca; klien memakai `meta`. Error 400 lain tidak membawa key `meta`.
- **Validasi lintas field (§3.6):**
  - `deadline`: `YYYY-MM-DD` valid ≥ 2000-01-01 (`isDateString`/`matches`/`minDate`). Tabungan wajib (`isNotEmpty`, `attr: deadline`; PATCH `null` juga ditolak). Batas belanja tidak boleh punya (`deadlineNotAllowed`, kode baru, di luar §3.7).
  - `deadline` < hari ini (zona waktu pengguna) → 400 `deadlineInPast`. Pada PATCH hanya bila nilai `deadline` berubah, jadi target yang tenggatnya sudah lewat tetap bisa diganti namanya (D-04: `monthsLeft = 1`).
  - batas belanja: `savedAmount` ≠ 0 → 400 `savedAmountNotAllowed`.
- `startSavedAmount` = `savedAmount` saat dibuat. `savedAmount` dikoreksi turun di bawahnya → `startSavedAmount` dijepit ke nilai baru (setoran tidak negatif).

### Nilai turunan `GoalDto` (F03-2, F03-4)
- `monthlyNeed` (tabungan): `savingsNeed(...)` hari ini dengan `savedAmount` terkini (**bukan** S terkunci); batas belanja `null`.
- `progressPercent`: tabungan `min(100, floor(saved·100/target))`; batas belanja `floor(U periode·100/C)` (A-27, boleh > 100). Hitung dengan `bigint` (aman sampai MAX_SAFE_INTEGER). U periode = `flexibleSpent` (U_prev + s) untuk periode anggaran berjalan (`BudgetsService.findCurrent`, atau `periodFor` bila belum ada anggaran). Hanya dihitung bila ada target batas belanja di hasil.
- `estimatedDate` (A-19, `goal-progress.ts`, hanya target tabungan aktif):
  - laju = `(saved − startSavedAmount)` / jumlah periode **penuh** yang sudah berakhir sejak dibuat (periode tempat dibuat tidak penuh kecuali dibuat di hari pertamanya; periode berjalan belum penuh);
  - perkiraan = akhir periode ke-`ceil(sisa / laju)` (ke-1 = periode berjalan) lewat `periodAfter`;
  - `null` bila belum ada periode penuh, belum ada setoran, atau > 1200 periode; sudah tercapai (`saved ≥ target`) → hari ini; target diarsip → `null`.
  - Periode dihitung dengan `periodStartDay` pengguna saat ini (riwayat perubahan hari mulai tidak dilacak).

### Uji
`test/goals.e2e-spec.ts` (69 kasus; `goalUnrealistic` `meta.maxRealistic` = `BudgetDto.maxRealistic` termasuk P − T negatif → 0, error lain tanpa `meta`; jam `Date` dibekukan 2027-03-15 12:00 WIB, anggaran lewat rute `/budgets/current` dari `BudgetsModule` yang ikut ter-impor) dan `src/modules/goals/goal-progress.spec.ts` (kemajuan, `estimateSavingsDate`).

### 8.9 Worker terjadwal `JobsModule` (F07-3, F08-2, F09, F10, D-06, K-S3-1a, D-38, D-45, D-46, D-55, D-58, D-59, S3-BE-1, S3-BE-7, S4-BE-7)
Modul `src/modules/jobs/` (`JobsModule`: `ScheduleModule.forRoot()`, mengimpor `UsersModule`, `RecurringModule`, `DailyLimitModule`, dan sejak S4-BE-7 `AdviceModule`, `NotificationsModule`), didaftarkan di `AppModule` oleh S3-BE-7. Dua pekerjaan cron di dalam proses API, keduanya mematuhi `SCHEDULER_ENABLED`:

| Pekerjaan | Cron (UTC) | Kunci advisory | Isi |
| --- | --- | --- | --- |
| `SchedulerRunner.tick` | `*/5 * * * *` (`SCHEDULER_TICK_CRON`) | `batas-harian:scheduler` (`SCHEDULER_LOCK_KEY`) | lima langkah `SCHEDULER_STEPS` |
| `CleanupService.tick` | `0 3 * * *` (`CLEANUP_CRON`) | `batas-harian:cleanup` (`CLEANUP_LOCK_KEY`) | pembersihan `sync_receipts`, `refresh_tokens`, `notification_log`, `advice_log` |

**Kunci (`advisory-lock.ts`).** `withAdvisoryLock(dataSource, key, work)`: koneksi khusus (`createQueryRunner`), `pg_try_advisory_lock(hashtextextended(key, 0))`. Tidak dapat → `{ acquired: false }` tanpa menjalankan apa pun (instance/tick lain sedang jalan). Dapat → `work()`, lalu `pg_advisory_unlock` di `finally` pada koneksi yang sama, koneksi dilepas. Kunci sesi (bukan `xact`) karena putaran tidak dibungkus satu transaksi DB; tiap langkah memakai transaksinya sendiri per pengguna/aturan (`lockUserWrites`, §3.4). Kunci sesi lepas otomatis bila koneksi putus. Kunci tick dan pembersihan berbeda, jadi keduanya tidak saling menunggu.

**Tick (`SchedulerRunner`).** `tick()`: `SCHEDULER_ENABLED=false` → selesai tanpa koneksi DB; selain itu `run(new Date())`. `run(now): Promise<boolean>` (`false` = kunci dipegang pelari lain; tes memanggilnya langsung) menjalankan langkah `SCHEDULER_STEPS` (`scheduler-steps.ts`, `SchedulerStep { name, run(now) → { done, failed, counts } }`) berurutan dengan `now` yang sama:

| # | Nama di log | Pemanggilan | `done` | Rincian |
| --- | --- | --- | --- | --- |
| 1 | `pending-timezones` | `UsersService.applyPendingTimezones(now)` → `{applied, failed}` | `applied` | §8.1 |
| 2 | `recurring-transactions` | `RecurringService.generateDue(now)` → `{rules, created, skipped, failed, unsupportedTimezone}` | `created + skipped` | §8.11 |
| 3 | `daily-snapshots` | `SnapshotService.generateMissing(now)` → `{users, created, failed}` | `created` | §8.10 |
| 4 | `advice` | `AdviceService.evaluate(now)` → `{users, created, failed}` | `created` | §8.13 |
| 5 | `notifications` | `NotificationDispatchService.dispatch(now)` → `{users, notifications, sent, removed, failed, failedUsers}` | `notifications` (`failed` langkah = `failedUsers`; angka per langganan hanya di `counts`) | §8.12 |

Urutan: zona tertunda dulu supaya langkah berikutnya memakai zona efektif yang baru; transaksi berulang sebelum snapshot supaya kemunculan kemarin (termasuk penyusulan) sudah terhitung di snapshot kemarin. `skipped` ikut `done` karena aturan dimajukan dan `lastError` terisi. Saran setelah snapshot (R01 membaca snapshot kemarin; R04 membaca `lastRunOn`/`lastError` hasil langkah 2). Notifikasi terakhir (status hari ini sudah memuat transaksi berulang hari ini). Langkah 5 tanpa VAPID dilewati seluruhnya (`warn` sekali per proses).

**Isolasi langkah (D-45).** Tiap langkah dibungkus `try/catch`: langkah yang melempar dicatat dan langkah berikutnya **tetap jalan**; `run` tidak melempar karena langkah, dan kunci dilepas di `finally`. Kegagalan per unit (pengguna/aturan) sudah diisolasi di dalam langkah (transaksi sendiri, dihitung `failed`). Zona yang dikenal ICU Node (`@IsTimeZone()`) tetapi tidak oleh tzdata PostgreSQL tidak lagi menggagalkan langkah transaksi berulang: pengguna itu dilewati dan dihitung (`unsupportedTimezone`, D-51); zona tertunda dan snapshot memakai konversi JS, bukan `AT TIME ZONE`.

**Log (konteks `SchedulerRunner`).**

| Level | Pesan | Kapan |
| --- | --- | --- |
| `error` | `Langkah worker "<nama>" gagal; langkah berikutnya tetap jalan` + stack | langkah melempar |
| `warn` | `Langkah worker "<nama>": <n> gagal (<angka>); rincian di log error sebelumnya` | `failed` > 0; rincian per id dicatat `error` oleh `UsersService`/`RecurringService`/`SnapshotService`/`AdviceService`/`NotificationDispatchService` |
| `log` | `Tick worker <now ISO>: pending-timezones(applied=1 failed=0); recurring-transactions(rules=2 created=2 skipped=0 failed=0 unsupportedTimezone=0); daily-snapshots(users=1 created=1 failed=0)` | hanya bila Σ `done` > 0; langkah yang melempar ditulis `<nama>(ERROR)` |
| `error` | `Tick worker gagal` + stack | koneksi/kunci gagal (di luar langkah); tidak dilempar dari cron |

Sejak S4 ringkasan memuat juga `advice(users= created= failed=)` dan `notifications(users= notifications= sent= removed= failed= failedUsers=)`. Tick tanpa pekerjaan dan tanpa kegagalan tidak menulis apa pun (288 tick per hari).

**Pembersihan harian (`CleanupService`, D-46, A-S4-6).** `run(now): Promise<CleanupResult | null>` dengan `CleanupResult = { syncReceipts, refreshTokens, notificationLogs, adviceLogs }` (`null` = kunci dipegang pelari lain):
- `sync_receipts` dengan `createdAt < now − 90 hari` (`SYNC_RECEIPT_RETENTION_DAYS`) dan `refresh_tokens` dengan `expiresAt < now − 7 hari` (`REFRESH_TOKEN_RETENTION_DAYS`); tepat di batas tetap disimpan. Token dicabut yang belum kedaluwarsa tidak tersentuh.
- `notification_log` dengan `sentOn` < tanggal UTC `now` − 60 hari (`NOTIFICATION_LOG_RETENTION_DAYS`) dan `advice_log` dengan `shownOn` < tanggal UTC `now` − 180 hari (`ADVICE_LOG_RETENTION_DAYS`): hari ke-60/180 tetap, ke-61/181 dihapus. Kolom `date` berisi tanggal lokal pengguna; batas memakai tanggal UTC (selisih ≤ 1 hari, D-61 A-S4-6).
- Per batch `CLEANUP_BATCH_SIZE` (1000): `DELETE … WHERE "id" IN (SELECT "id" … WHERE <kolom> < cutoff LIMIT 1000)`, tiap batch commit sendiri (tanpa transaksi pembungkus) sampai batch < 1000, supaya tidak menahan kunci baris lama. `createdAt`/`expiresAt` tidak berindeks: tiap batch memindai tabel; diterima untuk skala MVP (indeks butuh migrasi baru bila tabel membesar).
- Log `Pembersihan <now ISO>: syncReceipts=<n> refreshTokens=<n> notificationLogs=<n> adviceLogs=<n>` hanya bila ada yang dihapus; error → `Pembersihan harian gagal` (tidak dilempar dari cron).
- Dampak: operasi sinkron yang dikirim ulang setelah receipt-nya terhapus diproses ulang writer (create → `conflict` + baris server, bukan `duplicate`); token rotasi lama yang sudah terhapus lalu dipakai lagi → `refreshTokenInvalid` tanpa mencabut family (deteksi reuse hanya berlaku sampai 7 hari setelah token itu kedaluwarsa).

**Menjalankan, mematikan, mengamati.**
- Default menyala. Beberapa instance boleh menyala bersamaan (kunci advisory memilih satu pelari per putaran). `SCHEDULER_ENABLED=false` mematikan kedua cron di instance itu tanpa memengaruhi API (darurat, mis. langkah yang merusak data; aktifkan lagi → penyusulan otomatis: snapshot maks 62 tanggal per pengguna per tick, kemunculan ≥ hari ini − 31 hari maks 31 per aturan per tick). Tidak ada endpoint/CLI untuk menjalankan manual.
- Amati log konteks `SchedulerRunner` dan `CleanupService`; `warn`/`error` = perlu tindakan. Per aturan, `recurring_rules.lastError` menyimpan kode kemunculan terakhir yang ditolak writer (tampil di FE).
- Jam: langkah memakai `now` yang disuntik, kecuali `BudgetsService.ensureCurrent` (pergantian periode di langkah snapshot) dan batas `occurredOn` writer, yang membaca jam proses. Di produksi sama (`tick` memakai `new Date()`); uji memalsukan `Date` ke `now`.

**Uji.** Unit `scheduler-runner.service.spec.ts`: urutan dan `now`, langkah melempar tidak menghentikan langkah lain (juga semuanya melempar), `warn` untuk `failed`, ringkasan hanya bila ada pekerjaan, kunci tidak didapat → tanpa langkah dan tanpa unlock, flag mati → tanpa koneksi, error koneksi tidak lolos dari cron. E2E `test/jobs.e2e-spec.ts` (`JobsModule` utuh, `now` disuntik, `Date` dipalsukan): satu tick menerapkan zona tertunda (Jakarta → Tokyo), lalu membuat transaksi berulang ber-offset +09:00, lalu snapshot kemarin yang memuat transaksi itu; tick diulang tidak mengubah baris apa pun; tiap langkah dipaksa melempar → dua lainnya tetap menghasilkan data dan error menyebut nama langkah; dua `run` serentak → `true`/`false` tanpa duplikat, pembersihan tetap jalan selama tick memegang kuncinya; `SCHEDULER_ENABLED=false` → `tick()` keduanya tanpa efek; pembersihan dengan batas tepat 90/7 hari, token dicabut belum kedaluwarsa, dan > 2 batch. S4: lima langkah berurutan dan satu tick menghasilkan saran dan notifikasi dari data nyata; `notification_log`/`advice_log` dengan batas hari ke-60/180 per batch.

### 8.10 Batas harian `GET /daily-limit` dan snapshot harian (F07, D-01, D-02, D-05, D-39, D-47, D-56, A-S3-1, A-S3-3, A-S3-8, S3-BE-2, S4-BE-3)
`DailyLimitModule` (`src/modules/daily-limit/`, mengimpor `BudgetsModule` dan `TransactionsModule`; didaftarkan di `AppModule` oleh S3-BE-7). Mengekspor `SnapshotService` untuk langkah 3 tick (§8.9). Query lewat `DataSource`/`EntityManager`, tanpa `forFeature`. Model data: §7.12.

| Rute | Perilaku |
| --- | --- |
| `GET /daily-limit?date=` | `200 {data: DailyLimitDto}` (kontrak S3 §2). `date` opsional, default hari ini; hari ini → `source: 'live'`; lampau → `source: 'snapshot'`. |

**Hari ini** = `toLocalDate(now, users.timezone)` (zona efektif; zona tertunda baru berlaku setelah langkah worker menerapkannya, D-40).

**Live (hari ini).**
- Anggaran = `BudgetsService.findCurrent` (membuat periode berjalan secara lazy seperti `GET /budgets/current`, A-25). `null` → 404 `budgetNotFound` (tanpa membuat anggaran pertama).
- F = `BudgetsService.toDto(...).flexibleFund` (sama dengan `BudgetDto.flexibleFund`); `null` → 400 `incomeRequired`.
- U_prev dan s = `TransactionsService.flexibleSpent(userId, {periodStart, today})` (BR-2, §8.4), hanya transaksi yang sudah tersinkron (A-S3-3).
- `totalDays`/`daysLeft` = `periodProgress`; `limit`, `remainingToday`, `remainingPeriod`, `status`, `initialPlan` = `dailyLimit`; `carryOver` = `dailySnapshot`. Tidak ada rumus di service.
- `findCurrent` membaca jamnya sendiri: bila batas periode lewat di antara kedua pembacaan jam, tanggal hari ini dibaca ulang supaya berada di periode yang didapat.

**Snapshot (tanggal lampau).** Nilai persis baris `daily_snapshots (userId, date)`, tidak dihitung ulang (A-S3-1, F07-5): `spentToday = spent`, `limit = plannedLimit`, `remainingToday = plannedLimit − spent`, `remainingPeriod = flexibleFund − spentBeforeToday − spent`, `periodEnd = date + daysLeft − 1`, `periodStart = periodEnd − totalDays + 1` (dari snapshot sendiri, bukan anggaran sekarang). Tidak ada baris → 404 `snapshotNotFound` (`attr: date`), termasuk pengguna tanpa anggaran.

**Error.** 400 `dateInFuture` (`attr: date`); validasi `date`: `isDateString`/`matches` (bukan `YYYY-MM-DD` kalender valid), `minDate` (< `2000-01-01`), `whitelistValidation` (query lain); 400 `incomeRequired`; 404 `budgetNotFound` (dipakai ulang dari `allocations.exceptions.ts`); 404 `snapshotNotFound`. Kode baru di `daily-limit.exceptions.ts`.

**`SnapshotService`.**
- `compute(userId, budget, date, manager?) → {values, result} | null`: jalur hitung bersama live dan snapshot; `null` = `income` null.
- `computeFor(manager, userId, date) → SnapshotValues | null`: anggaran = baris yang memuat `date` (`periodStart DESC` bila tumpang tindih); `null` bila tidak ada baris anggaran atau tanpa `income`.
- `generateMissing(now) → {users, created, failed}` (kontrak S3 §7.3, D-39):
  - Pengguna ber-anggaran berhalaman (kursor `users.id`, 100 per halaman); `users` = jumlah yang diperiksa.
  - Per pengguna: `today = toLocalDate(now)`, batas = `toLocalDate(now − 5 menit)`. Kandidat = setiap `D < batas` yang dimuat baris anggaran ber-`income` dan belum punya snapshot, tertua dulu (`generate_series` per anggaran + `NOT EXISTS`), maks 62 per pengguna per pemanggilan.
  - Pra-cek tanpa kunci: pengguna yang lengkap dan periodenya belum lewat tidak membuka transaksi. Selain itu satu transaksi per pengguna dengan `lockUserWrites`: bila `today > MAX(periodEnd)` → `BudgetsService.ensureCurrent` (periode baru, salinan F02-5); kandidat dibaca ulang; `computeFor` per tanggal (F, U_prev, s keadaan saat itu); satu `INSERT … ON CONFLICT DO NOTHING RETURNING id` (`created` = baris yang benar-benar masuk).
  - Kegagalan pengguna → rollback transaksinya, `Logger.error` dengan `userId`, `failed += 1`, pengguna berikutnya tetap jalan; pemanggilan berikutnya mencoba lagi. Idempoten: diulang atau dua pelari → tanpa duplikat, baris lama (termasuk `createdAt`) tidak berubah.
- **Batas bawah `trackingStartOn` (S4-BE-3, D-56, menutup D-47).** Kandidat = `trackingStartOn ≤ D < batas` pada anggaran ber-`income`. Batas dibaca di query kandidat (`JOIN users`), jadi di dalam transaksi per pengguna dibaca sesudah `ensureCurrent` (salinan periode bisa baru saja mengisinya). `trackingStartOn = null` → tidak ada snapshot, tetapi pengguna tetap diperiksa (dan tetap mendapat periode baru saat periodenya berakhir). Tanggal sebelum `income` pertama tidak lagi diisi mundur. Tanggal tanpa baris anggaran (celah periode) tidak pernah mendapat snapshot.
- **`GET /daily-limit?date=` lampau:** `date < trackingStartOn` atau `trackingStartOn = null` → 404 `snapshotNotFound`, walau barisnya ada (snapshot lama D-47 tidak dihapus migrasi, hanya tidak dibaca). Hari ini (live) tidak terpengaruh.
- Pembaca `daily_snapshots` lain (laporan `days`, §8.14; saran R01, §8.13) memakai batas yang sama.

**Uji.** `test/daily-limit.e2e-spec.ts` (memalsukan hanya `Date`, 2027-03-15 12:00 WIB): contoh PRD (116.666 dan 105.000) sama dengan `engine.dailyLimit`, D-01, isi U, periode lazy, zona UTC−11, snapshot persis setelah income/transaksi lampau berubah, semua error, IDOR. `test/snapshots.e2e-spec.ts` (`now` disuntik): nilai engine, idempoten dan tidak ditulis ulang, penyusulan, tanggal tanpa anggaran/income, batas 00:05 di Asia/Jakarta dan America/New_York, batas 62, pergantian periode lewat `ensureCurrent`, kegagalan satu pengguna.

### 8.11 Transaksi berulang `/recurring` (F08, D-41, D-42, D-43, K-S3-4a, K-S3-5a, K-S3-6a, A-S3-2, A-S3-4, A-S3-5, S3-BE-3)
`RecurringModule` (`src/modules/recurring/`, mengimpor `TransactionsModule` untuk `TransactionWriter`; didaftarkan di `AppModule` oleh S3-BE-7). Mengekspor `RecurringService` untuk langkah 2 tick (§8.9). `RecurringService extends UserScopedService<RecurringRule>`; `orderBy` whitelist `createdAt`, `name`, `nextRunOn`. Model data: §7.13.

| Rute | Perilaku |
| --- | --- |
| `GET /recurring` | `200` list `RecurringRuleDto` + `meta`. `status=active\|paused\|all` (default `all`, berdasarkan `pausedAt`). `search`/`withDeleted`/`onlyDeleted` → 400 `whitelistValidation` (pola goals). |
| `GET /recurring/upcoming?days=` | `200 {data: RecurringUpcomingDto[]}`; didaftarkan sebelum `:id`. Lihat "Pengingat". |
| `POST /recurring` | `201 {data}`; `nextRunOn` = kemunculan pertama ≥ `startOn`. |
| `PATCH /recurring/:id` | `200 {data}`; hanya ke depan. |
| `DELETE /recurring/:id` | `204`, hard delete. Transaksi yang sudah dibuat tidak merujuk aturan dan tetap ada. |

Aturan pengguna lain → 404 `notFound`. Akun/kategori pengguna lain → 400 `accountNotFound`/`categoryNotFound` (`attr` = field). Akun/kategori yang diarsip diterima (A-16), yang soft-deleted tidak.

**Jadwal (`schedule.ts`, fungsi murni).** Aritmetika `LocalDate` sendiri (nomor hari sejak 1970-01-01, `days_from_civil`), tanpa `Date`, zona waktu, atau engine. `firstOccurrenceOnOrAfter(schedule, date)`, `nextOccurrenceAfter(schedule, date)`: `daily` setiap hari; `weekly` `dayOfWeek` 1..7 (1 = Senin, ISO); `monthly` `dayOfMonth` 1..31 dijepit ke hari terakhir bulan (31 → 28/29 Februari, 30 April). Kemunculan berikutnya selalu dari `dayOfMonth` asli (28 Feb → 31 Mar).

**Validasi (create/PATCH).** DTO per field dulu (`isNotEmpty`, `isIn`, `isUuid`, `min`/`max`, `isInt`, `maxLength`, `isDateString`, `minDate`, `whitelistValidation`); `name` di-trim 1–50; `note` di-trim ≤ 200, `''` → `null`; field nullable (`categoryId`, `note`, `dayOfWeek`, `dayOfMonth`) boleh tidak dikirim pada create (= `null`). Lalu di service, satu transaksi + `lockUserWrites`, semua error 400 dikumpulkan:
- `scheduleFieldInvalid` (`attr: dayOfWeek|dayOfMonth`): weekly ⇔ `dayOfWeek`, monthly ⇔ `dayOfMonth`, daily ⇒ keduanya null (cermin CHECK skema). PATCH memeriksa nilai akhir (lama + patch): ganti `frequency` wajib mengirim field yang tidak berlaku sebagai `null`.
- `categoryRequired` / `categoryNotAllowed` (`attr: categoryId`): expense tanpa kategori / income berkategori.
- `startOnInPast` (`attr: startOn`): `startOn` < hari ini (zona efektif, jam proses). PATCH hanya bila `startOn` diubah.
- `recurringTypeImmutable` (`attr: type`, PATCH): `type` berbeda dari aturan; `type` sama diterima tanpa efek.
- Kepemilikan akun/kategori (setelah pemeriksaan murni lolos; PATCH hanya bila berubah).
- 409 `recurringLimitReached`: `COUNT(*)` aturan (aktif + dijeda) ≥ 50, di bawah `lockUserWrites` sehingga POST serentak tidak melewati batas.

**PATCH hanya ke depan (F08-4).**
- `name/amount/note/accountId/categoryId`: hanya kolom itu; `nextRunOn`/`lastRunOn` tetap (kemunculan tertunda dibuat worker dengan nilai baru).
- Jadwal berubah (`frequency/dayOfWeek/dayOfMonth/startOn` berbeda) pada aturan aktif: `nextRunOn` = kemunculan pertama ≥ max(hari ini, `startOn`) dan > `lastRunOn`. Kemunculan tertunda jadwal lama hilang.
- `paused: true`: `pausedAt = now`, `nextRunOn = null` (idempoten, `pausedAt` tidak bergeser). `paused: false`: `pausedAt = null`, `nextRunOn` seperti perubahan jadwal; kemunculan selama dijeda tidak dibuat.
- Semua PATCH di bawah `lockUserWrites`, sama dengan worker, sehingga jeda tidak ditimpa worker yang sedang memproses aturan itu.

**Pengingat (`GET /recurring/upcoming`, F08-3, D-43).** `days` 1–31 (default 7). Per aturan aktif: `dueOn` = kemunculan pertama ≥ max(hari ini, `nextRunOn`) (aturan yang tertinggal worker → hari ini). Masuk bila `daysUntil = dueOn − hari ini < days` (jendela hari ini … hari ini + days − 1). `isFixedBill` = expense dengan kategori `kind = fixed`; `remind = isFixedBill && daysUntil ≤ 2`. Urut `dueOn`, lalu `name`.

**Worker `RecurringService.generateDue(now) → {rules, created, skipped, failed, unsupportedTimezone}` (kontrak S3 §3.1, §7.2).**
- Kandidat: `pausedAt IS NULL AND nextRunOn ≤ (now AT TIME ZONE users.timezone)::date`, kursor `recurring_rules.id` (100 per halaman). Batas tambahan konstan `nextRunOn ≤ (now UTC + 14 jam)::date` membuat indeks parsial `IDX_recurring_rules_nextRunOn_active` terpakai.
- Per aturan satu transaksi + `lockUserWrites(userId)`; aturan dibaca ulang setelah kunci. Kemunculan dari `nextRunOn` maju sampai hari ini, tertua dulu:
  - `dueOn` < hari ini − 31 → dilewati tanpa dibuat (`skipped`), tanpa batas jumlah (D-42).
  - Sisanya lewat `TransactionWriter.apply(manager, userId, op, { origin: 'system' })`, maks 31 per aturan per pemanggilan (sisa diproses tick berikutnya).
  - `created`/`duplicate` → `lastError = null`; `rejected` → `lastError = errors[0].code`; `conflict` → `lastError = 'conflict'`. Kemunculan yang ditolak dilewati (`skipped`) dan tidak diulang.
  - `lastRunOn` = `dueOn` terakhir yang diproses; `nextRunOn` = kemunculan berikutnya (tidak pernah `null` untuk aturan aktif).
- Operasi writer (tabel kontrak §3.1): `id = clientId = UUIDv5(namespace konstan, "<ruleId>:<dueOn>")` (`occurrence.ts`, `node:crypto` SHA-1; namespace `5d0b5c8e-7f1a-4c36-9a43-2f6c1e8b7d21` tidak boleh diubah), `baseVersion: null`, `source: 'recurring'`, `type/accountId/categoryId/amount` dari aturan saat itu, `occurredOn = dueOn`, `occurredAt` = 00:00 waktu dinding zona pengguna pada `dueOn`, ber-offset (`zonedIsoFormatter`); bila 00:00 dilompati DST (mis. America/Santiago) → instan valid pertama hari itu. `note = (rule.note ?? rule.name)` dipotong 200.
- Exception satu aturan → rollback transaksi aturan itu (`nextRunOn` tidak maju), `Logger.error` dengan `ruleId`/`userId`, `failed += 1`, aturan lain tetap jalan.
- Pengguna yang `users.timezone`-nya tidak ada di `pg_timezone_names` (tanpa beda huruf) dilewati oleh kueri kandidat (`CASE`, sehingga `AT TIME ZONE` tidak pernah dievaluasi untuk zona itu), dicatat `Logger.warn` dengan `userId` sekali per pemanggilan bila punya aturan aktif, dan dihitung di `unsupportedTimezone`; aturannya tidak diubah dan diproses begitu zonanya valid (D-51).
- Idempoten: `now` sama diulang tidak menambah baris (`nextRunOn` sudah maju; bila diproses ulang, writer `duplicate`, termasuk baris yang sudah dihapus pengguna, yang tidak dihidupkan lagi). Transaksi hasil worker sampai ke klien lewat `GET /sync/transactions`; expense recurring kategori fleksibel menambah U.
- Writer memeriksa `occurredOn ≤ hari ini + 1` dengan jam proses, bukan `now` (sama di produksi; uji memalsukan `Date`).

**Uji.** `schedule.spec.ts` (aritmetika tanggal, kabisat 2000/2100/2028, mingguan semua hari, lintas tahun, tanggal 1/29/30/31 dan jepit Februari), `occurrence.spec.ts` (vektor UUID v5 RFC, determinisme, 00:00 beberapa zona termasuk lompatan DST Santiago). `test/recurring.e2e-spec.ts` (jam dipalsukan 2027-03-15 12:00 WIB): CRUD, semua error §3, IDOR, batas 50 termasuk 3 POST serentak, PATCH hanya ke depan, jeda/lanjut tanpa backfill, upcoming, hapus aturan tidak menghapus transaksi. `test/recurring-generator.e2e-spec.ts` (`now` disuntik, `Date` dipalsukan): bulanan 31 Jan → 28 Feb, field §3.1 dan pull sinkron, idempoten, penyusulan 31 hari, penolakan writer → `lastError`, kegagalan satu aturan, zona tidak dikenal PostgreSQL (dilewati, dihitung, disusul setelah zona valid).

### 8.12 Notifikasi: pengaturan, langganan Web Push, dan pengiriman terjadwal (F10-2, F10-3, D-52, D-53, D-55, D-59, D-64, D-67, A-S4-1..3, S4-BE-2, S4-BE-6, S4-SEC)
`NotificationsModule` (`src/modules/notifications/`, mengimpor `DailyLimitModule` dan `RecurringModule`; mengekspor `PushService` dan `NotificationDispatchService`; didaftarkan di `AppModule` oleh S4-BE-7). Query lewat `DataSource`, tanpa `forFeature`. Model data: §7.1 (`notificationSettings`), §7.16, §7.17. Berkas: `notifications.{controller,service,exceptions}.ts`, `dto/`, `push/push-endpoint.ts` (daftar host), `push/push-sender.ts` (`VapidConfig`, token `PushSender`, `WebPushSender`), `push/push.service.ts`, `interfaces/push-payload.interface.ts`, `dispatch/` (pengiriman terjadwal).

| Rute (JWT, `userId` dari token) | Perilaku |
| --- | --- |
| `GET /push/config` | `200 {data: {vapidPublicKey: string \| null}}`; `null` = VAPID kosong |
| `GET /me/notification-settings` | `200 {data: NotificationSettings}`; kunci yang hilang di kolom diisi default, kunci asing dibuang |
| `PUT /me/notification-settings` | Menimpa seluruh objek; hanya 5 kunci kontrak yang disimpan. Tanpa konversi implisit: `"false"`/`"20"` ditolak (`isBoolean`/`isInt`); field hilang → `isDefined`; `summaryHour` di luar 0..23 → `min`/`max` |
| `POST /me/push-subscriptions` | 201 endpoint baru / 200 endpoint sudah ada (diperbarui atau dipindahkan dari pengguna lain). Respons tanpa `p256dh`/`auth`; `createdAt` ber-offset zona pengguna |
| `DELETE /me/push-subscriptions` | 204, idempoten; hanya baris `userId + endpoint` milik pengguna ini |
| `POST /me/notifications/test` | 200 `{sent, removed, failed}` ke semua langganan; 503 `pushNotConfigured` dicek sebelum 409 `noPushSubscription`. `AuthThrottle({ perAccount: true })` (§5.6, D-67): 10 per menit per akun dan per IP, hitungan sendiri untuk rute ini; ke-11 → 429 `tooManyRequests` + `Retry-After` tanpa mengirim apa pun. `JwtAuthGuard` (level controller) berjalan lebih dulu: tanpa token → 401, tidak dihitung |

**Validasi langganan.**
- `endpoint` di-parse `new URL` dan dikanonikkan (`href`) sebelum divalidasi dan disimpan (`DELETE` memakai bentuk yang sama, tanpa cek host). Syarat (cegah SSRF): `https:`, tanpa kredensial, port kosong/443, `hostname` sama persis dengan `PUSH_ALLOWED_HOSTS` (`fcm.googleapis.com`, `web.push.apple.com`) atau berakhiran `PUSH_ALLOWED_HOST_SUFFIXES` (`.push.services.mozilla.com`, `.notify.windows.com`, `.push.apple.com`; label di depan wajib), bukan berakhiran titik. Ditolak → 400 `pushEndpointNotAllowed` (`attr: endpoint`). Daftar = konstanta kode, bukan env.
- `keys`: objek tepat `{p256dh, auth}`, base64url (padding opsional), panjang ≤ 255/64; gagal → 400 `isPushKeys` (`attr: keys`). `userAgent` di-trim, kosong = `null`, > 255 → 400 `maxLength`. Properti lain, termasuk `expirationTime` dari `PushSubscription.toJSON()`, → 400 `whitelistValidation`.
- VAPID diperiksa service setelah validasi body: VAPID kosong → 503 `pushNotConfigured` tanpa baris baru.

**Upsert dan batas 10 (A-S4-2).** Satu transaksi di bawah `lockUserWrites(userId)`: `INSERT … ON CONFLICT ("endpoint") DO UPDATE SET "userId", "p256dh", "auth", "userAgent", "updatedAt" = now()`; 201 bila `xmax = 0` (baris baru). Lalu kelebihan di atas `MAX_PUSH_SUBSCRIPTIONS` (10) dihapus permanen, urut `updatedAt` (paling lama tidak didaftarkan ulang), tidak pernah baris yang baru di-upsert.

**`PushService`.** `isConfigured()`; `send(userId, payload) → {sent, removed, failed}`. VAPID per panggilan, TTL 6 jam, urgency `normal`, timeout soket 10 detik, maks 10 permintaan paralel (`PUSH_MAX_PARALLEL`). 2xx → `sent`; 404/410 → baris dihapus hanya bila `xmin` masih sama dengan saat dibaca (`removed`), selain itu `failed`; status lain atau error jaringan → `failed`, tanpa ulang. Log hanya `userId`, id langganan, host, dan status/kode error; tidak pernah endpoint lengkap, kunci, atau isi pesan. VAPID kosong → tidak mengirim, hasil nol.

**Pengiriman terjadwal `NotificationDispatchService.dispatch(now)` (langkah 5 tick, §8.9; kontrak S4 §3).** Berkas `dispatch/notification-dispatch.service.ts`, `dispatch/dispatch-rules.ts` (ambang dan jendela, murni), `dispatch/notification-messages.ts` (muatan, murni).
- VAPID kosong → dilewati seluruhnya tanpa klaim; `warn` sekali per proses.
- Kandidat berhalaman (100, kursor `id`): ≥ 1 langganan dan anggaran ber-`income` di sekitar `now` (UTC−12..UTC+14); per pengguna dipastikan ada anggaran yang memuat hari ini lokal dengan `income`. `DISPATCH_CONCURRENCY` = 4 pengguna bersamaan (tiap pengguna maks satu koneksi pool pada satu waktu; aman untuk pool 10). Kegagalan satu pengguna (termasuk zona tak dikenal) → `failedUsers`, pengguna lain tetap jalan.
- `limit80`/`limit100`: hanya bila ada transaksi (termasuk terhapus) dengan `updatedAt ∈ (now − 10 menit, now]`. Status dari `SnapshotService.compute` (sama dengan `GET /daily-limit` live): 80% = `limit > 0` dan `5s ≥ 4·limit`; 100% = `s > limit` (termasuk `limit = 0`, `s > 0`). 100% dan `limit100` aktif → klaim `limit100` dan `limit80` sekaligus; selain itu 80% dan `limit80` aktif → klaim `limit80` (D-55).
- `dailySummary`: jam lokal ∈ [`summaryHour`, `summaryHour` + 3) memakai jam dinding 0..23, jadi jendela terpotong di tengah malam.
- `billReminder`: jam lokal 08:00–11:59. Butir `RecurringService.upcoming(userId, 3, now)` dengan `remind`, `refKey = ruleId:dueOn`. Cek "sudah ada `billReminder` dengan `sentOn` hari ini" dan klaim semua butir yang disebut berada dalam satu transaksi pendek di bawah `pg_advisory_xact_lock(hashtextextended('notification-bills:' || userId, 0))`. Butir yang pernah diklaim tidak disebut lagi. (`upcoming` menerima `now` opsional; perilaku endpoint tidak berubah.)
- Klaim: `INSERT … SELECT unnest(…) ON CONFLICT ("userId","kind","refKey") DO NOTHING RETURNING`, commit sebelum kirim; hanya pemenang klaim yang mengirim. Tidak ada transaksi atau kunci selama HTTP; kegagalan kirim tidak diulang (D-59). Klaim hari ini dibaca dulu sehingga jenis yang sudah terkirim tidak menghitung ulang batas harian.
- Muatan: kalimat kontrak §3, rupiah `Rp 12.500`; judul, `tag`, `url` = D-64.

**Uji.** Unit `push/push-endpoint.spec.ts`, `dispatch/dispatch.spec.ts`. E2E `test/notifications.e2e-spec.ts` (`VapidConfig.details` dan `PushSender.send` di-spy, tanpa jaringan): 401, config terisi/kosong, pengaturan default/PUT/kunci asing, 201/200, kanonik `:443`, pindah pemilik, batas 10 termasuk dua pendaftaran serentak, 503, DELETE idempoten dan milik orang lain, kirim uji 2xx/404/410/500/jaringan, 410 untuk baris yang didaftarkan ulang, 409. `test/notification-dispatch.e2e-spec.ts`: VAPID kosong, 80% lalu 100%, langsung 100%, batas 0, jendela 10 menit dan penghapusan, jenis dimatikan, ringkasan sisa/terlewat, pengingat 1/3/5 butir dan hari berikutnya, dispatch ganda dan serentak, kandidat tanpa langganan/income/anggaran, kirim gagal tidak diulang, zona tak dikenal.

### 8.13 Saran `/advice` dan evaluasi worker (F09, D-58, D-62, A-S4-5, A-S4-7, S4-BE-4)
`AdviceModule` (`src/modules/advice/`, mengimpor `DailyLimitModule` untuk `SnapshotService.compute`; mengekspor `AdviceService`; didaftarkan di `AppModule` oleh S4-BE-7). Query lewat `DataSource`/`EntityManager`, tanpa `forFeature`. Model data: §7.15.

| Rute (JWT) | Perilaku |
| --- | --- |
| `GET /advice` | `200 {data: AdviceDto[]}`: `shownOn` = hari ini (zona pengguna), urut `createdAt` terbaru; seri (satu evaluasi = satu transaksi, `createdAt` sama) menurut prioritas |
| `POST /advice/:id/feedback` | `200 {data: AdviceDto}`; menimpa `feedback` + `feedbackAt`. Tidak ada/milik orang lain → 404 `notFound` (`attr: id`); `id` bukan UUID → 400 `isUuid`; nilai lain → 400 `isIn` (`attr: feedback`); field lain → 400 `whitelistValidation` |

**Aturan (`rules.ts`, murni, tanpa DB/jam, integer lewat BigInt).** Rupiah `Rp 12.500`; pesan persis kontrak, nama kategori dipotong (`…`) bila pesan > 300 code point. `ADVICE_PRIORITY` = R05, R01, R03, R04, R02; `selectAdvice` membuang aturan yang sedang jeda (`shownOn ≥ hari ini − 2`) lalu mengambil `2 − sudahTampilHariIni`. Belanja = `expense` bukan `adjustment`, tidak terhapus, `kind` kategori yang berlaku sekarang (sama dengan `flexibleSpent`).
- R01: snapshot H-1, H-2, H-3 dengan `date ≥ trackingStartOn` ketiganya `red` (`null` → tidak dibaca). Kategori fleksibel dengan belanja H-7..H-1 terbesar (seri: nama) dibanding H-14..H-8; dilewati bila pembanding 0 atau kenaikan ⌊…⌋ < 1%.
- R02: menit lokal ≥ 18:00, `limit > 0`, `s·2 < limit`.
- R03: hari berjalan `e = totalDays − daysLeft + 1 ≥ 3`; `X = ⌈((U_prev + s)·totalDays − F·e) / e⌉` bila > 0; `Y = ⌈X / daysLeft⌉`.
- R04: jendela hari ini..hari ini + 5. Aturan berulang `expense` tidak dijeda berkategori `fixed` (kemunculan berikutnya yang belum diproses, ≥ max(hari ini, `nextRunOn`, `lastRunOn` + 1)) dan `budget_fixed_items` ber-`dueDay` anggaran berjalan (dijepit ke akhir bulan; bisa bulan depan). Pasangan satu-lawan-satu pada tanggal sama (nama ternormalisasi NFKC/trim/spasi tunggal/huruf kecil didahulukan, lalu kategori + nominal) dihitung sekali dengan nominal terbesar; kemunculan `lastRunOn` = hari ini yang sudah tercatat (`lastError = null`) beserta pasangannya tidak dijumlahkan (D-62).
- R05: jatah anggaran berjalan per kategori fleksibel, `used` = belanja periode s/d hari ini; `used > 0` dan `used ≥ jatah`; kelebihan terbesar (seri: nama); pesan memuat terpakai dan jatah (D-68); `amount = used`.

**`AdviceService.evaluate(now) → {users, created, failed}` (langkah 4 tick, §8.9).**
- Pengguna berhalaman (kursor `id`, 100) yang punya anggaran ber-`income` yang bisa memuat hari ini di zona mana pun; query halaman yang sama memuat nominal terbesar pengeluaran fleksibel dengan `updatedAt ∈ (now − 10 menit, now]` (indeks `(userId, updatedAt)`). Dievaluasi bila slot pagi (menit lokal ≥ 00:10) atau sore (≥ 18:00) hari lokal ini belum selesai, atau ada transaksi besar; selain itu dilewati tanpa query lain (`users` tidak bertambah).
- Satu pengguna = satu transaksi di bawah `lockUserWrites`: baca `advice_log` `shownOn ≥ hari ini − 2` (kuota penuh → selesai), anggaran yang memuat hari ini (tanpa `income` → selesai), `SnapshotService.compute` (limit, s, U_prev, F, N); jalur transaksi besar berhenti bila `amount·2 ≤ limit`; hanya aturan yang tidak sedang jeda yang dihitung; sisip `ON CONFLICT DO NOTHING`.
- Penanda slot di memori (`Map` per pengguna: hari lokal + pagi/sore), diganti utuh setiap putaran lengkap; diset hanya setelah evaluasi commit. Pengguna gagal (zona tak dikenal, error DB) dicatat `error`, dihitung `failed`, dan dicoba lagi tick berikutnya. Restart proses = slot dievaluasi ulang (idempoten). Zona hanya dipakai di JS (`toLocalDate`, `Intl`), tidak di SQL.

**Uji.** Unit `rules.spec.ts` (batas ambang tiap aturan). E2E `test/advice.e2e-spec.ts`: slot 00:10/18:00, idempoten termasuk restart, hanya pengguna ber-income, R01–R05 dari data (termasuk R04 hari jatuh tempo), prioritas + 2/hari, jeda 3 hari, transaksi besar, dua zona, kegagalan terisolasi, kedua endpoint.

### 8.14 Laporan `/reports` (F10-5, D-60, D-65, D-66, S4-BE-5)
`ReportsModule` (`src/modules/reports/`, mengimpor `BudgetsModule` dan `TransactionsModule`; didaftarkan di `AppModule` oleh S4-BE-7). Hanya membaca; tidak pernah membuat anggaran.

| Rute (JWT) | Perilaku |
| --- | --- |
| `GET /reports/periods` | Baris `budgets` pengguna dengan `income` terisi, `periodStart DESC`, maks 24 (`REPORT_PERIODS_LIMIT`). `isComplete = periodEnd < hari ini` (zona pengguna) |
| `GET /reports/monthly?periodStart=` | Tanpa `periodStart` → periode ber-income terbaru (tidak ada → 404 `budgetNotFound`). Dengan `periodStart` → anggaran persis tanggal itu (tidak ada → 404 `budgetNotFound`; `income` null → 400 `incomeRequired`). Validasi `isDateString`/`matches` |

- Satu transaksi `REPEATABLE READ` per laporan: semua angka dari snapshot data yang sama.
- P/T/S/F/`totalDays` dari `BudgetsService.toDto` (rumus tidak ditulis ulang); U = `TransactionsService.flexibleSpent({periodStart, today: min(hari ini, periodEnd)})` = `spentBeforeToday + spentToday`.
- `expenseByCategory`: Σ `expense` bukan `adjustment`, tidak terhapus, `occurredOn ∈ [periodStart, min(hari ini, periodEnd)]`, join kategori milik pengguna yang sama (termasuk diarsip), `kind` yang berlaku sekarang, sehingga Σ kategori fleksibel = U. Ditambah kategori fleksibel yang punya jatah periode itu walau belanjanya 0 (D-65). `allocated` = jatah periode itu hanya untuk kategori fleksibel. Urut `amount DESC`, `name`, `categoryId`.
- `days`: tanggal `≥ max(periodStart, trackingStartOn)` dan `< min(hari ini, periodEnd + 1)`; `green/yellow/red/tracked` dari `daily_snapshots` di rentang itu; `untracked = jumlah tanggal − tracked`. `trackingStartOn` null → semua 0.
- `savings`: `target = savingsTarget`; `achieved = min(target, max(0, P − T − U))` (D-60).

**Uji.** `test/reports.e2e-spec.ts`: periode selesai = hitung manual (terhapus, penyesuaian, pemasukan, transfer, luar periode tidak dihitung), periode berjalan (besok tidak dihitung, hari ini tidak di `days`), tabungan dijepit, `trackingStartOn` null/setelah periode, default dan melewati periode tanpa income, 404/400, isolasi, 401, `periods` maks 24.

### 8.15 Ekspor CSV `GET /exports/transactions.csv` (F10-6, D-63, D-66, D-67, A-S4-4, S4-BE-5, S4-SEC)
`ExportsModule` (`src/modules/exports/`, didaftarkan di `AppModule` oleh S4-BE-7). Batas lewat token `EXPORT_LIMITS` (`DEFAULT_EXPORT_LIMITS`: `maxRows` 50.000, `maxDays` 366, `pageSize` 1.000, `drainTimeoutMs` 30.000, `maxConcurrentPerUser` 1, `maxConcurrentTotal` 3); uji memakai `ExportsModule.withLimits({...})`.
- Urutan sebelum query: `JwtAuthGuard` (tanpa token → 401, tidak dihitung) → `AuthThrottle({ perAccount: true })` (10 per menit per akun dan per IP, §5.6; lewat → 429 `tooManyRequests` + `Retry-After`) → validasi query → rentang → **slot serentak** (D-67).
- Slot serentak (in-memory per proses): maks 1 ekspor berjalan per akun dan 3 untuk seluruh proses. Cek dan ambil slot dalam satu langkah sinkron (tanpa `await`), jadi dua permintaan serentak dari satu akun → tepat satu jalan. Penuh → langsung 429 `tooManyRequests` (JSON, tanpa `Retry-After`, tanpa antre), sebelum `connect()` dan sebelum header CSV. Slot dilepas tepat sekali di `finally`, **setelah** koneksi kembali ke pool, pada semua jalur (selesai, 400, `connect()` gagal, galat query, klien putus, klien macet); entri per akun dihapus saat kembali 0. Respons lengkap baru diakhiri (`end()`) setelah slot lepas, sehingga klien yang menunggu akhir unduhan bisa langsung mengekspor lagi tanpa 429.
- Galat apa pun setelah header terkirim (termasuk rollback/release yang gagal, mis. koneksi diputus saat aplikasi berhenti) dicatat dan respons diputus; tidak diteruskan ke filter error (yang akan gagal "headers already sent").
- Rentang: `from`/`to` `LocalDate` inklusif (`isDateString`/`matches`). Batas kosong = periode anggaran yang memuat hari ini (tanpa membuat anggaran), atau `periodFor(hari ini, periodStartDay)` bila tidak ada (D-66). `to < from` atau > 366 hari inklusif → 400 `dateRangeInvalid` (`attr: to`).
- Alur: `QueryRunner` → `REPEATABLE READ` + `SET TRANSACTION READ ONLY` → hitung baris (dibatasi `maxRows + 1`) → lebih dari 50.000 → 400 `exportTooLarge` (JSON, header CSV belum terkirim) → header `200 text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="transaksi-<from>-<to>.csv"`, `Cache-Control: no-store` → BOM + judul → halaman keyset urut `(occurredOn, occurredAt, id)` → rollback + release di `finally` (D-63).
- Kursor keyset memakai `occurredAt::text` (mikrodetik Postgres), bukan `Date` JS (milidetik), supaya tidak ada baris ganda/hilang atau perulangan tak berujung.
- Backpressure: `write()` false → tunggu `drain` maks `drainTimeoutMs` per potong (bukan total). Tidak datang → respons diputus (`destroy`), pembacaan berhenti, koneksi dikembalikan, `warn` tanpa isi data. Klien putus → halaman berikutnya tidak dibaca. Error setelah header terkirim → dicatat dan unduhan terpotong, bukan JSON.
- Penulis murni `transactions-csv.ts`: koma, `\r\n`, kutip ganda untuk sel berisi koma/kutip/CR/LF (`"` digandakan), awalan `'` untuk sel teks (`akun`, `akun_tujuan`, `kategori`, `catatan`) berawalan `=`, `+`, `-`, `@`, tab, CR. `waktu` = `zonedIsoFormatter(users.timezone)`; `nominal` = digit `bigint` polos; `jenis` `pengeluaran|pemasukan|transfer`, `sumber` `manual|penyesuaian|berulang`. Nama akun/kategori di-join dengan `userId` yang sama.

**Uji.** Unit `transactions-csv.spec.ts`. E2E `test/exports.e2e-spec.ts`: header, BOM, kolom, urutan, transfer, sumber, escape dan perlindungan rumus, offset zona, banyak halaman (mikrodetik), ambang baris sebelum header, koneksi kembali ke pool, rentang 366/367 dan 29 Februari, `to < from`, default dengan/tanpa anggaran, hanya `from`, isolasi, 401, klien macet/lambat/putus, throttle (tanpa token tidak dihitung; ke-10 lolos, ke-11 429 + `Retry-After`), slot lepas setelah selesai/`exportTooLarge`/`connect()` gagal/galat query/klien putus/klien macet, akun sama kedua 429 selagi berjalan, akun keempat 429 saat tiga berjalan lalu jalan setelah satu selesai, dua permintaan serentak satu akun → tepat satu 200 (app kedua dengan batas `drain` bawaan untuk klien yang sengaja tidak membaca). `test/notifications.e2e-spec.ts`: throttle notifikasi uji (ke-11 tanpa memanggil `PushSender`) dan hitungannya terpisah dari rute ekspor.

## 9. Selisih dokumentasi API (Scalar `/api/iqro`) vs kontrak

### 9.1 Sprint 1: vs kontrak §2 breakdown (S1-BE-9)
Dokumen OpenAPI dihasilkan dari kode (`SwaggerModule.createDocument`) dan dibandingkan dengan kontrak §2 Sprint 1. **Semua 12 baris endpoint (15 operasi) ada dan perilakunya sesuai kontrak** (diuji e2e). Selisih di bawah hanya di **dokumentasi** Scalar (perilaku runtime sesuai kontrak, diuji e2e). Semuanya sudah diperbaiki di commit "fix(docs): betulkan skema OpenAPI S2" (hanya dekorator/skema, tanpa perubahan runtime); probe ulang pada server nyata: 0 selisih skema vs respons. Bentuk yang dibetulkan dijaga `test/app.e2e-spec.ts` (envelope sinkron, `string | null`, `oneOf` operasi, `nullable`, 401, kode error, `meta` opsional di `ResponseSyncErrorDto`, deskripsi `occurredAt` ber-offset zona pengguna).

| # | Selisih semula | Perbaikan | Status |
| --- | --- | --- | --- |
| 1 | `POST /sync/transactions` 200 berupa array telanjang; runtime `{ data: [...] }` | `ResponseSyncPushDto` (envelope `data`) di `@ApiOkResponse` | **diperbaiki** |
| 2 | `toAccountId`/`categoryId` bertipe `object` (refleksi `string \| null`) di `ResponseTransactionDto` dan `TransactionInputDto` | `type: String` + `nullable` + `format: uuid` | **diperbaiki** |
| 3 | `ResponseSyncResultDto.transaction` tanpa properti | sudah `ref` `ResponseTransactionDto` + `nullable` (muncul sebagai `allOf`) setelah #2 | **diperbaiki** |
| 4 | `PushSyncDto.operations[]` `items: object` | `oneOf` `SyncUpsertOperationDto` / `SyncDeleteOperationDto` (kelas khusus dokumentasi `sync-operation-doc.dto.ts`; validasi runtime tetap tanpa `ValidateNested`, §8.6) | **diperbaiki** |
| 5 | `GET /budgets/current` `data` tidak `nullable` | `DetailSwaggerExample(..., { nullable: true })` | **diperbaiki** |
| 6 | 401 tak terdokumentasi di sync, `DELETE /goals/{id}`, `DELETE /accounts/{id}` | `UnauthorizedSwaggerExample()`. Contoh 401 global kini `notAuthenticated` dan `tokenInvalid` (sebelumnya kode contoh `expiredCredential`/`invalidCredential` yang tak pernah dikirim; menutup sebagian S1 #8) | **diperbaiki** |
| 7 | Kode §3.7 tidak muncul di budgets, allocations, `PATCH /goals` | Parameter `ErrorNotes` pada `DetailSwaggerExample`/`CreateSwaggerExample`: kode masuk deskripsi 400/404/409 (pola `DELETE /accounts`) | **diperbaiki** |
| 8 | Parameter path `id` tanpa `format: uuid` | `PathParameterDto`: `format: uuid` (semua rute `/:id`, termasuk S1) | **diperbaiki** |
| 9 | Contoh `orderBy` `id:DESC,createdAt:ASC` | Contoh `createdAt:DESC` + deskripsi whitelist (menutup S1 #3 untuk contoh/deskripsi; pola regex umum tetap) | **diperbaiki** |
| 10 | Deskripsi `overAllocated` "Σ jatah > F" | "Σ jatah > max(F, 0)" (selaras runtime, §8.5) | **diperbaiki** |

**Sisa yang disengaja:**
- Bagian dari S1 #5/#6/#7/#8 yang bersifat umum tetap terbuka: respons generik berlebihan (403/415/500 dari `basicError()`), envelope `{data}`/`meta` tanpa tipe (`allOf: [{}, …]`), kode contoh bawaan helper untuk 400/409 (`required`, `duplicateError`, `throttled`) yang bukan kode katalog. Kode katalog yang sebenarnya kini ada di **deskripsi** respons rute S2, bukan di contoh skema.
- `transaction` di `ResponseSyncResultDto` memakai `type: object` + `allOf` (bentuk yang dihasilkan `@nestjs/swagger` untuk `nullable` + kelas); setara `TransactionDto | null`.
- Pola regex `orderBy` tetap umum (whitelist per rute hanya di deskripsi).

**Selisih perilaku yang sah (kode nyata benar; sudah ada di §8, dikumpulkan di sini sebagai satu daftar untuk FE):**

| Kontrak §3 | Perilaku nyata | Rujukan |
| --- | --- | --- |
| `overAllocated`: `allocationTotal > F` | `allocationTotal > max(F, 0)`; Σ jatah 0 tidak pernah `overAllocated`; `F = null` → `false` | §8.5, §8.7 |
| §3.5: tulis jatah ditolak bila Σ > F | Hanya bila jatah kategori itu **naik**; menurunkan selalu diterima (pengguna `overAllocated` bisa merapikan jatah) | §8.7 |
| Kode error butir tagihan: `attr` = nama field | Berindeks: `fixedItems[i].amount`, `fixedItems[i].categoryId`, dst.; semua butir dilaporkan sekaligus | §8.5 |
| Kode §3.7 | Tambahan: `deadlineNotAllowed` (batas belanja bertenggat), `goalArchived` (`archived: true` + `isPrimary: true`), `goalPrimaryConflict` (409, balapan target utama). FE menampilkan `detail` server | §8.8 |
| Receipt sinkron milik pengguna terhapus | FK `userId` hilang di `sync_receipts` tidak ditangkap `SyncService`; filter global memetakan 23503 `Key (userId)=…` → 401 `tokenInvalid`. FK lain (`transactionId`) tetap 500 | §5.9, §8.6 |
| `PATCH /goals/{id}` `isPrimary?: true` | `isPrimary: false` → 400 `isIn` | §8.8 |
| `detail` galat | Sebagian `detail` berbahasa Inggris (mis. `allocationExceedsFund`: "Total allocations would exceed the flexible fund.", pesan class-validator); kode (`code`) tetap kunci pemetaan FE, bukan `detail` | §3 (D-14) |

Cara memeriksa ulang: sama seperti §9.1; `test/app.e2e-spec.ts` memeriksa daftar rute ↔ dokumen OpenAPI dan bentuk skema S2 di atas.

### 9.2 Sprint 3: vs kontrak S3 §2–§5, §8 (S3-BE-8)
Dokumen OpenAPI `AppModule` dibandingkan dengan kontrak S3. Rute #23–#28 ada, bertanda `bearer`, dan 401 tanpa token; `GET/PATCH /me` mengembalikan `ResponseMeDto` (`pendingTimezone` nullable, `PendingTimezoneDto` `{timezone, effectiveOn}`); `DELETE /accounts/:id` 409 menyebut `accountHasTransactions` dan `accountHasRecurringRules`; `source` di `ResponseTransactionDto`/`TransactionInputDto` = `manual|adjustment|recurring` dan deskripsi input menyebut `sourceNotAllowed`/`sourceImmutable`. Field wajib `DailyLimitDto`, `RecurringRuleDto`, `RecurringUpcomingDto` sama dengan kontrak, termasuk `nullable`; kesembilan kode §8 muncul di deskripsi respons/field. Semua dijaga `test/app.e2e-spec.ts` ("dokumen OpenAPI S3 …").

| # | Selisih | Perbaikan | Status |
| --- | --- | --- | --- |
| 1 | `GET /recurring` parameter `orderBy` memakai deskripsi umum `QueryParameterDto` ("default `createdAt`, `name`"), padahal whitelist rute ini `createdAt`, `name`, `nextRunOn` | `@ApiQuery({ name: 'orderBy', … })` di `RecurringController.findAll` (menimpa parameter dari DTO; hanya dokumentasi) | **diperbaiki** |

**Sisa yang disengaja (pola S2, §9.1):** respons generik dari helper (`GET /daily-limit` dan `PATCH /recurring/{id}` ikut memuat contoh 409 `duplicateError`, 403/415/429/500 umum); envelope `allOf: [{}, …]`; contoh 400 bawaan (`required`, `minLength`) di `GET /recurring`; `LocalDate` (`date`, `startOn`, `nextRunOn`, `dueOn`, …) bertipe `string` tanpa `format: date`, sama dengan `occurredOn`/`periodStart` S2.

**Selisih perilaku yang sah vs teks kontrak (kode benar; dikumpulkan untuk FE):**

| Kontrak S3 | Perilaku nyata | Rujukan |
| --- | --- | --- |
| §3 `RecurringRuleInput`: `categoryId`, `note`, `dayOfWeek`, `dayOfMonth` bertipe `… \| null` | Pada `POST` boleh tidak dikirim (= `null`) | §8.11 |
| §3 #26 PATCH "kecuali `type`" | `type` boleh dikirim bila sama dengan aturan (tanpa efek); berbeda → `recurringTypeImmutable` | §8.11 |
| §3 #28 "dalam `days` hari dari hari ini, inklusif" | Jendela hari ini … hari ini + days − 1 (`daysUntil < days`) | §8.11 |
| §3 `lastError` "kode error" | Selain kode writer, `'conflict'` bila writer membalas `conflict` | §8.11 |
| §3.1 "kemunculan dilewati" | `skipped` juga menghitung kemunculan > 31 hari; transfer recurring ditolak `transferInvalid` | §8.4, §8.11 |
| §5 sesi auth | Login/register/refresh tidak membawa `pendingTimezone`; hanya `GET/PATCH /me` | §8.1, D-49 |
| §7 snapshot "`D` tanpa `income` dilewati" | Dilewati sampai `income` diisi, lalu diisi mundur dengan F saat itu | §8.10, D-47 |

### 9.3 Sprint 4: vs kontrak S4 §2, §4, §5, §6 (S4-BE-8)
Dokumen OpenAPI `AppModule` (`SwaggerModule.createDocument`, cara §9.1) dibandingkan dengan kontrak S4. Rute #30–#40 ada, bertanda `bearer`, dan 401 tanpa token; kelima kode §11 dan `isPushKeys` muncul di deskripsi (dijaga `test/app.e2e-spec.ts`). Metode dan path sama dengan kontrak §1. Status sukses: #30–#32, #35–#39 200; #33 201 (`Endpoint baru`) dan 200 (`diperbarui/dipindahkan`); #34 204. Field wajib dan `nullable` `PushConfigDto`, `NotificationSettings` (masukan dan respons; `summaryHour` min 0 max 23), `PushSubscriptionInput` (`endpoint`, `keys` wajib; `userAgent` opsional nullable ≤ 255), `PushSubscriptionDto`, `TestNotificationDto`, `AdviceDto` (`ruleCode` enum R01–R05, `amount`/`feedback` nullable), `ReportPeriodDto`, `MonthlyReportDto` beserta `expenseByCategory[]` (`allocated` nullable, `kind` enum), `days`, `savings` sama dengan kontrak. Kode error per rute sesuai: #32 400; #33 400 `pushEndpointNotAllowed`, 503 `pushNotConfigured`; #34 400; #35 409 `noPushSubscription`, 503 `pushNotConfigured`; #37 400 dan 404; #39 400 `incomeRequired` dan 404 `budgetNotFound`; #40 400 `dateRangeInvalid`, `exportTooLarge`.

| # | Selisih (dokumentasi saja; runtime sesuai kontrak, diuji e2e) | Perbaikan usulan | Status |
| --- | --- | --- | --- |
| 1 | #40 `GET /exports/transactions.csv` tidak punya respons 200: `@ApiProduces('text/csv')` tanpa respons sukses, sehingga `text/csv`, header `Content-Disposition`/`Cache-Control`, dan urutan kolom tidak muncul di dokumen (0 kemunculan `text/csv`) | `@ApiOkResponse({ description: kolom §6, content: { 'text/csv': { schema: { type: 'string' } } }, headers: { 'Content-Disposition', 'Cache-Control' } })` di `exports.controller.ts` | selesai |
| 2 | #33 `keys` bertipe `object` tanpa properti; bentuk `{p256dh, auth}` hanya ada di deskripsi dan contoh | Kelas dokumentasi `{p256dh: string, auth: string}` sebagai `type` `@ApiProperty` (validasi runtime `isPushKeys` tetap) | selesai |

**Sisa yang disengaja (pola S2/S3, §9.1–§9.2):** respons generik helper (`POST /advice/{id}/feedback` dan `GET /reports/monthly` ikut memuat 403/409/415/429/500 umum dan contoh 400 bawaan `required`/`minLength`); envelope `allOf: [{}, …]` atau `{properties: {data}}` tanpa tipe; `LocalDate` (`shownOn`, `periodStart`, `periodEnd`, `from`, `to`) bertipe `string` tanpa `format: date`; `summaryHour` bertipe `number`, bukan `integer` (validasi `isInt`); deskripsi respons 200 kosong di #30, #31, #32, #35.

**Selisih perilaku yang sah vs teks kontrak (kode benar; dikumpulkan untuk FE):**

| Kontrak S4 | Perilaku nyata | Rujukan |
| --- | --- | --- |
| §2 `PushSubscriptionInput` dari `toJSON()` | Hanya `endpoint`, `keys`, `userAgent`; `expirationTime` dan properti lain → 400 `whitelistValidation`. `keys` salah bentuk → 400 `isPushKeys` (`attr: keys`, di luar daftar §11) | §8.12 |
| §2 #33 `endpoint` | Dikanonikkan WHATWG sebelum disimpan dan dicocokkan: `https://host:443/x` → `https://host/x` di respons | §8.12, D-61 A-S4-1 |
| §2 #33 503 bila VAPID kosong | Body tidak valid tetap 400 dulu (validasi sebelum service) | §8.12, D-53 |
| §2 #35 409/503 | VAPID kosong → 503 walau tanpa langganan (503 dicek sebelum 409) | §8.12, D-53 |
| §2 "yang tertua dihapus" | Tertua menurut `updatedAt` (terakhir didaftarkan), bukan `createdAt` | §8.12, D-61 A-S4-2 |
| §4 #36 "terbaru dulu" | `createdAt` terbaru; seri dalam satu evaluasi menurut prioritas R05, R01, R03, R04, R02 | §8.13 |
| §4 #37 404 | Kode `notFound` (`attr: id`); `id` bukan UUID → 400 `isUuid` | §8.13 |
| §4.1 R04 "tidak dihitung ganda" | Pasangan dihitung dengan nominal terbesar; tagihan yang sudah dicatat worker hari ini tidak dijumlahkan | §8.13, D-62 |
| §5 #39 default periode terbaru | Tanpa anggaran ber-`income` → 404 `budgetNotFound` | §8.14, D-66 |
| §5 `expenseByCategory` "Σ expense di periode" | Juga kategori fleksibel berjatah tanpa belanja (`amount: 0`); periode berjalan dibatasi s/d hari ini untuk semua kategori | §8.14, D-65, D-66 |
| §6 default = periode berjalan | Hanya satu batas diisi → yang lain dari periode berjalan; tanpa anggaran → periode alami `periodStartDay` | §8.15, D-66 |
| §6 `exportTooLarge` | `attr: null`; galat setelah header CSV terkirim memutus unduhan (bukan JSON) | §8.15 |
