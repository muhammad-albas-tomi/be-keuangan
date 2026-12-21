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
  bootstrap/     # configureApp() + provider global (filter, pipe); dipakai main.ts dan harness e2e
  common/        # bawaan LazyNest: base entity/repository/service, response, exception filter, validation pipe
  config/        # ConfigModule global + validasi env saat boot (env.validation.ts)
  database/      # DataSource TypeORM + migrations/
  modules/       # modul fitur (pola LazyNest)
    auth/        # auth-core.module.ts (JWT global), guards/, decorators/
  shared/
    budget-engine/  # engine batas harian (kanonik, D-07)
scripts/
  lzn-module.exp    # driver non-interaktif `lzn module`
test/
  setup-e2e.ts      # default env e2e (DB uji, secret uji)
  utils/            # app.ts (createTestApp), auth.ts (signAccessToken), factories.ts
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

### 3.1 Pola entitas milik pengguna (D-15)
- **Entitas** `extends UserOwnedEntity`: kolom `userId uuid` ber-indeks + `@ManyToOne(() => User, { onDelete: 'CASCADE' })` (relasi `user`). Hard delete D-20 cukup `DELETE FROM users`; semua baris milik pengguna ikut terhapus oleh FK.
- **Service** `extends UserScopedService<T>`; constructor memanggil `super(repository)`. Antarmuka (beku, §2.6 breakdown Sprint 1):
  - `findAllForUser(userId, query: QueryParameterDto, where?)` → `[T[], number]`. `where` digabung dengan `userId` (`userId` selalu menang). Memakai `page`, `limit`, `isPaginate`, `orderBy`; `search`, `withDeleted`, `onlyDeleted` **diabaikan**.
  - `findOneForUserOrFail(userId, id)` → 404 `notFound` (`attr: 'id'`) bila baris tidak ada **atau** milik pengguna lain; body error identik untuk kedua kasus.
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
| `NODE_ENV`, `DSN_SENTRY` | – | – | tidak divalidasi |

Catatan: `src/database/database.ts` (CLI migrasi `pnpm mg`/`pnpm mr`) memuat `ConfigModule` yang sama, jadi `.env` lokal juga butuh `JWT_ACCESS_SECRET` untuk menjalankan migrasi.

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
- `createTestApp({ imports, controllers?, providers? })` (`test/utils/app.ts`) membangun app dari `ConfigModule`, TypeORM, `AuthCoreModule`, modul yang diminta, `globalProviders`, lalu `configureApp` + `app.init()`. Modul fitur **tidak** perlu terdaftar di `AppModule`.
- TypeORM di harness memuat **semua** entitas lewat glob (`src/**/*.entity.ts`, sama seperti `database.ts`; **bukan** `autoLoadEntities`) dan migrasi (`src/database/migrations/*.ts`) langsung dari `src`, lalu `migrationsRun: true`. **Tidak butuh `pnpm build`.** Skema e2e = hasil migrasi, bukan `synchronize`. Karena `User` selalu termuat, relasi `user` di `UserOwnedEntity` ter-resolve walau `UsersModule` tidak diimpor (§3.1).
- Setelah init, semua tabel `public` (kecuali `migrations`) di-`TRUNCATE ... RESTART IDENTITY CASCADE`, sekali per file tes (`truncateAllTables(dataSource)` juga diekspor untuk reset per tes). Harness menolak jalan bila nama DB tidak mengandung `test`.
- File e2e dijalankan serial (`maxWorkers: 1` di `test/jest-e2e.json`) karena berbagi satu DB.
- `signAccessToken(user, { expiresIn?, secret? })` (`test/utils/auth.ts`) menandatangani token dengan klaim produksi `{ sub, email }`. Token tidak butuh baris `users` (guard tidak membaca DB).
- Tutup app di `afterAll` dengan `await app.close()`.

## 5. Autentikasi
Target desain: DECISIONS D-18, D-19, D-20, D-12 (`refresh_tokens`), D-25. Alur register/login/refresh/logout ditulis S1-BE-4.

### 5.1 Fondasi guard (S1-BE-3)
- **`AuthCoreModule`** (`src/modules/auth/auth-core.module.ts`, `@Global`, diimpor `AppModule` dan harness) mendaftarkan `JwtModule.registerAsync`: HS256, secret `JWT_ACCESS_SECRET`, `expiresIn` `JWT_ACCESS_TTL_SECONDS`, verifikasi hanya menerima `algorithms: ['HS256']` (token `alg: none`/algoritma lain ditolak). Mengekspor `JwtService` dan `JwtAuthGuard` ke semua modul.
- **Klaim access token** (`IAccessTokenClaims`): `{ sub, email, iat, exp }`, `sub` = id pengguna. FE tidak men-decode JWT.
- **`JwtAuthGuard`** (`src/modules/auth/guards/jwt-auth.guard.ts`), dipasang per controller/rute dengan `@UseGuards(JwtAuthGuard)`:

  | Kondisi | Respons |
  | --- | --- |
  | Header `Authorization` tidak ada, skema bukan `Bearer`, atau token kosong | 401 `notAuthenticated` |
  | Token bukan JWT, tanda tangan salah, kedaluwarsa, `alg` bukan HS256, atau klaim `sub`/`email` tidak ada | 401 `tokenInvalid` |
  | Valid | `req.user = { id: sub, email }` (`IJwtPayload`) |

  Skema `Bearer` tidak peka huruf besar/kecil. Guard **tidak** membaca DB (stateless); token tetap berlaku sampai `exp` walau user sudah dihapus. Rute yang butuh user ada harus memuatnya lewat service (404/401 sesuai kontrak).
  Bentuk error: `{ type: "clientError", errors: [{ code, detail, attr: null }], path, timestamp }`.
- **`@CurrentUser()`** (`src/modules/auth/decorators/current-user.decorator.ts`): `@CurrentUser() user: IJwtPayload` atau `@CurrentUser('id') userId: string`. **Fail-closed:** dipakai tanpa `JwtAuthGuard` → 500, bukan `undefined` (mencegah query tanpa filter `userId`, D-15). Ambil `userId` hanya dari sini, jangan dari body.
- **Validasi body:** properti yang tidak dideklarasikan DTO → 400 `{ type: "validationError", errors: [{ code: "whitelistValidation", detail, attr: "<properti>" }] }` (lihat §3).
- Dependensi Sprint 1 sudah dipasang di G1 (dibekukan setelahnya): `@nestjs/jwt`, `cookie-parser`, `@node-rs/argon2` (prebuilt, tanpa build script), `@nestjs/throttler`.

## 6. Engine batas harian

Spesifikasi: DECISIONS D-01 s.d. D-07. Sumber kanonik: `src/shared/budget-engine/` di be-keuangan; disalin byte-identik ke fe-keuangan.

### 6.1 Berkas

| Berkas | Isi |
| --- | --- |
| `budget-engine.ts` | Implementasi. Fungsi murni, tanpa import, tanpa `Date.now()` / `new Date()` / `Math.random()` (dipaksa ESLint `no-restricted-syntax` di `eslint.config.mjs`). |
| `fixtures.json` | Golden cases `{ version: 1, cases: [{ id, description, fn, input, expected \| expectedError }] }`. Nilai `expected` dihitung tangan dari D-01..D-06. `expectedError` berisi nama kelas error (saat ini selalu `"RangeError"`). |
| `ENGINE_SHA256` | Format `sha256sum`: `<hex>  budget-engine.ts` dan `<hex>  fixtures.json`, diakhiri newline. |
| `budget-engine.spec.ts` | (BE saja) menjalankan semua fixture lewat `engine[fn](input)` dan mencocokkan hash. |

`.gitattributes`: `src/shared/budget-engine/** -text` agar byte tidak diubah konversi akhir baris.

### 6.2 API

Semua fungsi menerima **satu objek input**. Nominal = integer rupiah (safe integer). Tanggal = `LocalDate` (`'YYYY-MM-DD'`). Input tidak valid (bukan safe integer, di luar rentang, tanggal/instan/zona tidak valid, tipe target tidak dikenal, hasil aritmetika keluar dari safe integer) → `RangeError`.

| Fungsi | Input | Output | Aturan |
| --- | --- | --- | --- |
| `toLocalDate` | `{ instant, timeZone }` — `instant` ISO 8601 **wajib ber-offset** (`Z` atau `±HH:MM`); `timeZone` IANA | `LocalDate` | D-06, BR-7. `Intl.DateTimeFormat('en-US', { calendar: 'gregory', numberingSystem: 'latn' })`. Instan tanpa offset ditolak karena hasilnya bergantung zona mesin. |
| `periodFor` | `{ today, periodStartDay (1–31) }` | `{ start, end, totalDays, daysLeft }` | D-06. Awal periode = tanggal `periodStartDay`, di-clamp ke hari terakhir bulan. `end` = sehari sebelum awal periode berikutnya. `daysLeft` = N (inklusif hari ini). |
| `savingsNeed` | `{ targetAmount, savedAmount, deadline, today, periodStartDay }` | `{ monthsLeft, amount }` | D-04. `monthsLeft` = jumlah periode dari periode berjalan s.d. periode yang memuat `deadline`, inklusif, min 1. `amount = saved ≥ target ? 0 : ceil((target − saved) / monthsLeft)`. |
| `flexibleFund` | `{ income: P, fixedTotal: T, primaryGoal }`; `primaryGoal = null \| { type: 'savings', monthlyNeed } \| { type: 'spending_cap', cap }` | `{ S, F, rejected, maxRealistic }` | D-03, BR-5. Tabungan: `S = monthlyNeed`, `F = P − T − S`, `rejected = S > P − T`. Batas belanja: `S = 0`, `F = min(C, P − T)`. Tanpa target: `S = 0`, `F = P − T`. `maxRealistic = max(0, P − T)` selalu diisi. |
| `dailyLimit` | `{ F, spentBeforeToday: U_prev, spentToday: s, daysLeft: N, totalDays }` | `{ limit: B_h, remainingToday, remainingPeriod, status, initialPlan }` | D-01, D-02, D-05. `B_h = F − U_prev ≤ 0 ? 0 : floor((F − U_prev) / N)`; `remainingToday = B_h − s`; `remainingPeriod = F − U_prev − s`; status berurutan sesuai D-02 (perbandingan `5·s < 4·B_h` dengan BigInt); `initialPlan = F ≤ 0 ? 0 : floor(F / totalDays)`. Syarat `1 ≤ N ≤ totalDays`. |
| `dailySnapshot` | `{ limit, spentToday, status }` | `{ plannedLimit, spent, carryOver, status }` | D-05. `carryOver = limit − spentToday` (boleh negatif). |

Pembagian memakai BigInt sehingga `floor`/`ceil` eksak untuk seluruh rentang safe integer.

**Keputusan engine (S1-BE-1) yang wajib diikuti pemakai:**
- **`initialPlan = 0` saat `F ≤ 0`** (bukan pembagian negatif). Rencana awal harian tidak pernah negatif; kondisi minus terlihat dari `remainingPeriod`/`status`.
- **BR-5 ditolak tetap mengembalikan `F`.** Bila `rejected: true` (kebutuhan tabungan `S > P − T`), `flexibleFund` tetap mengembalikan `F = P − T − S` apa adanya (bisa negatif), bukan melempar atau meng-clamp. Service memakai `rejected` untuk menolak pembuatan/perubahan target (BR-5); untuk target yang sudah ada, `F` dipakai apa adanya (negatif → BR-3 merah). `maxRealistic` memberi saran nilai maksimum.

Pemakaian di service (Sprint 2+): `toLocalDate` → `periodFor` → `savingsNeed` (target tabungan utama) → `flexibleFund` → `dailyLimit` → `dailySnapshot` (cron 00:05).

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
| `deletedAt` | timestamptz null | warisan `BaseEntity`; tidak dipakai (hapus akun = hard delete, D-20) |
| `createdBy`, `updatedBy`, `deletedBy` | varchar null | warisan `BaseEntity` (berisi `user.id`, §3) |
| `email` | varchar(254) | unik `UQ_users_email`; `CHECK CHK_users_email_lowercase` (`email = lower(email)`) → unik case-insensitive |
| `username` | varchar(30) | unik `UQ_users_username`; `CHECK CHK_users_username_pattern` (`~ '^[a-z0-9_.]{3,30}$'`) → hanya lowercase, sehingga unik case-insensitive (D-25) |
| `passwordHash` | varchar(255) | wajib (D-25: semua akun bersandi); `@Exclude()` dan tidak pernah ada di `ResponseUserDto` |
| `name` | varchar(100) | |
| `timezone` | varchar(64) | default `'Asia/Jakarta'` (IANA, D-06) |
| `periodStartDay` | smallint | default 1, `CHECK CHK_users_period_start_day` (1..31, D-06) |

- **Keunikan username/email** memakai unique constraint biasa (`UQ_users_username`, `UQ_users_email`), **bukan** indeks unik `lower(...)` seperti rencana awal. Setara karena CHECK memaksa nilai tersimpan lowercase; aplikasi wajib menormalisasi (`normalizeUsername`, email `trim().toLowerCase()`) sebelum menyimpan/mencari.
- Nama constraint unik diekspor dari `user.entity.ts` (`USERS_EMAIL_UNIQUE`, `USERS_USERNAME_UNIQUE`) untuk memetakan 23505 (`error.constraint`) ke `emailTaken` / `usernameTaken`.
- Tabel milik pengguna lain mengacu `users(id)` lewat `UserOwnedEntity` dengan `ON DELETE CASCADE`.
- Respons: `ResponseUserDto` (`src/modules/users/dto/response-user.dto.ts`) = `UserDto` kontrak: `id, email, username, name, timezone, periodStartDay, createdAt`. Pakai `plainToInstance(..., { excludeExtraneousValues: true })`.
- Belum ada `notification_settings` (Sprint 4, migrasi tersendiri).

### 7.2 Utilitas uji
`test/utils/factories.ts`: `createUser(ds, overrides?)` menyimpan `User` dengan email/username acak unik. Default `passwordHash` = `UNUSABLE_PASSWORD_HASH` (bukan hash argon2, login selalu gagal); uji login wajib mengisi `passwordHash` hasil hash sendiri. Dipakai bersama `createTestApp` (§4.4): `createUser(app.get(DataSource), …)`.
