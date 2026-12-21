# CLAUDE.md — be-keuangan

API NestJS 11 + TypeORM 0.3 + PostgreSQL, di-scaffold dengan **LazyNest** (`gmt-lazynest@1.5.0`). Klien: `fe-keuangan` (PWA).

## Sumber kebenaran
- Kebutuhan: `docs/PRD.md`. Keputusan/perbaikan yang **mengalahkan** PRD: `docs/DECISIONS.md` (rujuk sebagai `D-xx`).
- Arsitektur & alur krusial: `docs/TECHNICAL_DOCUMENTATION.md` — wajib diperbarui bila menambah auth flow, worker, endpoint/skema baru, atau pola lintas fitur.
- Env: setiap `process.env.X` / `configService.get('X')` baru wajib terdaftar di `.env.example`.
- Tidak ada task di Plane untuk proyek ini; ID task = kode fitur PRD (`F01`…`F10`) atau `S0-*`.

## Perintah
| Perintah | Fungsi |
| --- | --- |
| `docker compose up -d --wait` | Postgres lokal (port 5434) |
| `pnpm start:dev` | API di `http://localhost:3001/api/v1`, Scalar di `/api/iqro` |
| `pnpm build` | Kompilasi (juga dipakai pre-commit) |
| `pnpm lint` / `pnpm format` | ESLint flat config / Prettier |
| `pnpm test` / `pnpm test -- path/to/file.spec.ts` | Unit test (Jest, `src/**/*.spec.ts`) |
| `pnpm test:e2e` | E2E (`test/**/*.e2e-spec.ts`, butuh Postgres) |
| `pnpm mg src/database/migrations/<Nama>` / `pnpm mr` | Generate / jalankan migrasi (`synchronize: false`) |
| `pnpm lzn:module <Nama> <attr:tipe[:u\|:n\|:enum1\|enum2]>...` | Generate modul LazyNest non-interaktif |

## Konvensi LazyNest (wajib diikuti)
Struktur modul: `src/modules/<nama>/{<nama>.module,.controller,.service,.repository}.ts`, `dto/{create,update,filtering,response}-<nama>.dto.ts`, `entities/`, `interfaces/`, `enums/`.

Generate modul dengan `pnpm lzn:module`, lalu lakukan langkah manual yang **tidak** dikerjakan LazyNest:
1. Daftarkan modul di `src/app.module.ts`.
2. Kolom nominal → `@Column({ type: 'bigint', transformer: bigintTransformer })` (D-13). `number` bawaan LazyNest = int4, salah untuk rupiah.
3. Relasi (`ManyToOne`, dll.) ditulis manual. Opsi relasi di LazyNest dinonaktifkan.
4. Entitas milik pengguna → `extends UserOwnedEntity`, service → `UserScopedService` (D-15). Jangan memanggil `findOneByIdOrFail(id)` tanpa `userId`.
5. Controller terproteksi memakai guard JWT dan mengambil `req.user.id`, bukan `userId` dari body.
6. Respons: `{ data, meta? }` via `plainToInstance(ResponseXDto, …, { excludeExtraneousValues: true })`. Error via exception template di `src/common/bases/exceptions/templates/`.

`src/common/**` = kode bawaan LazyNest. Ubah hanya bila perlu, dan catat alasannya di TECHNICAL_DOCUMENTATION §LazyNest.

## Engine batas harian
`src/shared/budget-engine/` adalah **sumber kanonik** (D-07). Setiap perubahan wajib:
1. Menambah/memperbarui fixture.
2. Menjalankan `scripts/update-engine-hash.sh`.
3. Menyalin ke `fe-keuangan` dengan `scripts/sync-engine.sh`.

Engine: fungsi murni, integer saja, tanpa dependensi dan tanpa `Date.now()`.

## Alur kerja (orkestrasi tim)
- Branch: `task/<fitur>-<slug>` → `feat/sprint-<n>` → `dev` → `main`. Commit Conventional Commits (commitlint + husky).
- Satu subtask = satu branch `task/*`, dikerjakan satu agent. Jangan menyentuh file di luar kepemilikan subtask.
- Selesai subtask: self-review di context baru (skill `self-review`) → Gate B (manusia) → PR.
- Jangan menjalankan seluruh test suite di tengah pekerjaan. Cukup tes file yang disentuh. Suite penuh dijalankan pemilik integrasi.
