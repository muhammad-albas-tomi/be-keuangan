# Keputusan & Perbaikan atas PRD

Dokumen ini menutup ambiguitas dan kekurangan di `docs/PRD.md`. Jika berbeda dengan PRD, **dokumen ini yang berlaku**.
Setiap butir punya status: **BERLAKU** (dipakai implementasi), **USULAN** (dipakai sebagai default, perlu konfirmasi Tomi), **TERBUKA** (butuh input eksternal).

Disalin identik ke `be-keuangan/docs/DECISIONS.md` dan `fe-keuangan/docs/DECISIONS.md`. Sumber kanonik: repo BE.

---

## A. Rumus batas harian (`budget-engine`)

### D-01 — B_h dikunci di awal hari (BERLAKU)
**Kekurangan PRD:** `B_h = (F − U) / N` dihitung ulang setiap transaksi. Kalau U ikut menghitung belanja hari ini, batasnya mengecil setiap kali pengguna belanja (target bergerak) dan persentase status jadi tidak bermakna.

**Keputusan:**
```
U_prev  = belanja fleksibel dalam periode dengan tanggal lokal < hari ini
s       = belanja fleksibel dengan tanggal lokal = hari ini
B_h     = F − U_prev ≤ 0 ? 0 : floor((F − U_prev) / N)
sisaHariIni   = B_h − s            (boleh negatif)
sisaBulanIni  = F − U_prev − s     (boleh negatif)
```
B_h hanya berubah di tengah hari jika P/T/S/C berubah, atau transaksi hari sebelumnya diedit/dihapus (U_prev berubah). Ini tetap memenuhi F07 "memuat ulang setiap transaksi": yang berubah adalah sisa dan status.

### D-02 — Status warna (BERLAKU, memperjelas BR-3/BR-6)
Dievaluasi berurutan, memakai integer (tanpa pecahan):
1. `F − U_prev ≤ 0` → **merah** (BR-3, sampai periode berganti).
2. `B_h = 0` (sisa dana < N rupiah) → `s > 0` ? **merah** : **kuning**.
3. `5·s < 4·B_h` → **hijau** (< 80%).
4. `s ≤ B_h` → **kuning** (80%–100% inklusif).
5. selain itu → **merah** (> 100%).

### D-03 — Sumber F, S, dan target "batas belanja" (BERLAKU)
**Kekurangan PRD:** §6 menyebut S dari "goals aktif" (jamak), F03 menyebut hanya target utama. Tipe goal "batas belanja bulanan" (§1: target bisa tabungan *atau* batas belanja) tidak punya peran di rumus.

**Keputusan:** hanya **target utama** yang masuk rumus.
| Target utama | S | F |
| --- | --- | --- |
| Tabungan (X sebelum Y) | kebutuhan bulanan (D-04) | `P − T − S` |
| Batas belanja bulanan C | 0 | `min(C, P − T)` |
| Tidak ada | 0 | `P − T` |

Target non-utama hanya dipantau (progres), tidak mengubah F.

### D-04 — Kebutuhan tabungan bulanan (BERLAKU)
`S = saved ≥ X ? 0 : ceil((X − saved) / monthsLeft)`, dengan `monthsLeft` = jumlah periode dari periode berjalan sampai periode yang memuat `deadline`, inklusif, minimal 1. Deadline yang sudah lewat → `monthsLeft = 1`.
BR-5/F03: tolak jika `S > P − T`; pesan memuat `maxRealistis = max(0, P − T)`.

### D-05 — Rencana awal & carry-over (BERLAKU)
- `rencanaAwal = floor(F / totalHariPeriode)`, dihitung dari F saat itu (bukan F di tanggal 1), untuk "perbandingan dengan rencana awal" di F07.
- Snapshot harian: `planned_limit = B_h`, `spent = s`, `carry_over = B_h − s` (boleh negatif; kelebihan belanja "dicicil" otomatis lewat U_prev). Sisa pecahan BR-1 terbawa otomatis karena B_h dihitung ulang dari `F − U_prev`.

### D-06 — Periode & zona waktu (BERLAKU)
- `period_start_day` 1–31, default **1**. Jika bulan tidak punya tanggal itu, periode mulai di hari terakhir bulan (aturan yang sama dengan F08 tanggal 29–31).
- `periodEnd` = sehari sebelum awal periode berikutnya. `N` = hari dari hari ini sampai `periodEnd`, inklusif.
- Engine hanya menerima **tanggal lokal** (`YYYY-MM-DD`). Konversi instan → tanggal lokal memakai `Intl.DateTimeFormat` dengan zona waktu pengguna, identik di Node dan peramban.
- Ganti zona waktu di tengah periode berlaku mulai hari berikutnya. Snapshot lama tidak diubah.

### D-07 — Paritas server ↔ klien (BERLAKU)
Engine adalah fungsi murni TypeScript tanpa dependensi, di `src/shared/budget-engine/` pada **kedua repo**, file identik:
- `budget-engine.ts`: implementasi
- `fixtures.json`: golden cases (input → output), termasuk contoh PRD, BR-3, bulan 28/29/30/31 hari, periode tanggal 25 lintas bulan, clamp tanggal 31, perubahan P di tengah bulan, batas status tepat 80% dan 100%, B_h = 0.
- `ENGINE_SHA256`: hash dari kedua file di atas. Tes di tiap repo menjalankan semua fixtures **dan** mencocokkan hash, sehingga perubahan sepihak gagal di CI.

Sumber kanonik: repo BE. Perubahan di FE = salin dari BE (`scripts/sync-engine.sh`).

---

## B. Model data (melengkapi PRD §10)

### D-08 — Satu sumber untuk T dan P (BERLAKU)
**Kekurangan PRD:** T bisa berasal dari daftar onboarding, kategori bertanda tetap, dan aturan berulang. Gaji dari F08 juga berisiko terhitung dua kali dengan P.

**Keputusan:**
- Tabel baru `budget_fixed_items(id, user_id, budget_id, name, amount, category_id, due_day)`. `budgets.fixed_total` = jumlahnya, disimpan ulang setiap kali item berubah.
- `budgets.income` adalah P rencana. Transaksi pemasukan (termasuk gaji dari F08) hanya mengubah saldo akun, **tidak** mengubah P.
- Transaksi pada kategori tetap tidak menambah U (BR-2). F08 untuk tagihan dihubungkan ke `budget_fixed_items` untuk pengingat jatuh tempo.

### D-09 — Transaksi (BERLAKU)
Kolom tambahan: `to_account_id` (transfer), `updated_at`, `deleted_at`, `version` (integer, naik di setiap perubahan server).
Constraint:
- `amount > 0`
- `type = 'transfer'` ⇔ `to_account_id IS NOT NULL AND category_id IS NULL AND to_account_id <> account_id`
- `type <> 'transfer'` ⇒ `category_id IS NOT NULL`, kecuali penyesuaian (D-10).

### D-10 — Transaksi penyesuaian (BERLAKU)
**Kekurangan PRD:** F04 menyebut "transaksi penyesuaian", tapi enum tipe tidak memuatnya.
**Keputusan:** memakai `type` income/expense dengan `source = 'adjustment'` dan `category_id = NULL`. Penyesuaian tidak pernah masuk U.

### D-11 — Amplop per periode (BERLAKU)
**Kekurangan PRD:** `categories.monthly_limit` tidak terikat periode, sehingga "pindahkan jatah di tengah periode" ikut mengubah bulan depan.
**Keputusan:** `categories.monthly_limit` = jatah default. Tabel `category_allocations(user_id, category_id, period_start, amount)` dibuat dari default saat periode dibuat. Pindah jatah = dua update dalam satu transaksi DB. `Σ jatah ≤ F` divalidasi saat jatah ditulis. Jika F turun di bawah Σ jatah, tampil peringatan dan pencatatan tidak diblokir.

### D-12 — Tabel tambahan (BERLAKU)
- `refresh_tokens(id, user_id, token_hash, family_id, expires_at, revoked_at, user_agent, created_at)`: rotasi refresh token dengan deteksi pemakaian ulang.
- ~~`webauthn_credentials(...)`~~ — dihapus oleh D-25 (passkey WebAuthn di luar MVP).
- Unik `budgets(user_id, period_start)` dan `goals`: maksimal 3 aktif + tepat satu `is_primary` bila ada target aktif (divalidasi di service).

### D-13 — Nominal BIGINT (BERLAKU)
Kolom nominal bertipe `bigint`. Driver `pg` mengembalikan string, jadi kolom memakai transformer ke `number` yang melempar error jika di luar `Number.isSafeInteger`. DTO: `@IsInt() @Min(1)` (atau `@Min(0)` untuk saldo awal/pemasukan).

---

## C. API & konvensi (menyesuaikan PRD dengan LazyNest)

### D-14 — Format respons, error, paginasi (BERLAKU)
PRD meminta error `{code, message, details}` dan paginasi kursor. Keputusan: **ikut konvensi LazyNest dan boilerplate FE** (sudah saling kompatibel), yaitu sukses `{data, meta?}`, error `{type, errors:[{code, detail, attr}], path, timestamp}`, dan paginasi `page/limit`. Pengecualian: sinkronisasi offline memakai kursor `(updated_at, id)` (D-17).
Prefix rute: `/api/v1`. Dokumentasi API (Scalar): `/api/iqro`.

### D-15 — Isolasi data per pengguna (BERLAKU, keamanan)
`BaseService` bawaan LazyNest tidak memfilter `user_id`, sehingga `findOneByIdOrFail(id)` bisa mengambil data pengguna lain (IDOR). Keputusan:
- Entitas milik pengguna menurunkan `UserOwnedEntity` (`userId` + indeks).
- Service memakai `UserScopedService`: setiap baca/tulis/hapus wajib menerima `userId` dan memfilter dengannya.
- Resource milik pengguna lain dibalas **404**, bukan 403.

### D-16 — Endpoint tambahan (BERLAKU, direvisi D-25)
`POST /auth/logout`, `DELETE /accounts/:id` (409 jika sudah ada transaksi, sesuai F04), `GET /sync/transactions?cursor=` (D-17). Endpoint Google Sign-In dan WebAuthn dihapus oleh D-25.

### D-17 — Protokol sinkronisasi (USULAN, implementasi Sprint 2)
**Kekurangan PRD:** hanya mengatur duplikat, belum mengatur konflik edit/hapus antar perangkat. Last-write-wins berbasis jam klien rentan selisih jam.
**Keputusan:**
- Push `POST /sync/transactions`: setiap operasi `{client_id, id, base_version, data | deleted:true}`.
- Server membalas status per `client_id`: `created | updated | deleted | duplicate | conflict | rejected`.
- `conflict` terjadi jika `base_version ≠ version` server. Server menang, dan baris terbaru server dikirim balik. Hapus selalu menang atas edit.
- Pull: `GET /sync/transactions?cursor=` mengembalikan baris berubah termasuk tombstone (`deleted_at`).

---

## D. Autentikasi & keamanan

### D-18 — Token di SPA (BERLAKU)
Boilerplate `frontend-boilerplate-tsr` menyimpan access/refresh token di cookie yang bisa dibaca JS. Ini **melanggar F01**. Keputusan:
- Access token (15 menit) hanya di memori (zustand, tidak dipersist).
- Refresh token (30 hari, rotasi) di cookie `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth`, di-set oleh API.
- Saat aplikasi dibuka, panggil `POST /auth/refresh` (credentials: include).
- FE dan API wajib **same-site** (mis. `app.domain` + `api.domain`), dan CORS memakai allowlist + credentials.
- Saat offline, aplikasi tetap terbuka baca-saja memakai data IndexedDB (kunci PIN dihapus oleh D-26). Sinkron menunggu refresh berhasil.

### D-19 — Kunci aplikasi (DIGANTIKAN D-26)
- PIN 6 digit diverifikasi lokal: hash PBKDF2 (WebCrypto, ≥ 210k iterasi) + salt di IndexedDB. Setelah 5 kali salah, wajib login ulang online.
- Kunci aplikasi hanya memakai PIN (passkey dihapus dari MVP oleh D-25).
- Kunci aktif setelah 60 detik tidak aktif atau saat aplikasi kembali dari background.

### D-20 — Hapus akun (BERLAKU, direvisi D-25)
`DELETE /me` wajib mengonfirmasi ulang password, lalu **hard delete** semua baris milik pengguna dalam satu transaksi DB. Soft delete bawaan LazyNest tidak dipakai untuk jalur ini (UU PDP).

### D-21 — Enkripsi saat disimpan (USULAN)
MVP mengandalkan enkripsi disk/volume di infrastruktur plus TLS. Enkripsi per kolom tidak dipakai di MVP karena menyulitkan agregasi. Perlu konfirmasi Tomi terkait UU PDP.

---

## E. Saran & notifikasi

### D-22 — R04 tidak menurunkan B_h (BERLAKU)
**Kekurangan PRD:** R04 menyebut "batas harian turun sementara", padahal tagihan sudah dikurangkan lewat T (tagihan terhitung dua kali). Keputusan: R04 hanya mengingatkan "Siapkan Rp X", dengan X = jumlah tagihan jatuh tempo ≤ 5 hari.

### D-23 — Kategori bawaan (BERLAKU)
Dibuat saat registrasi:
- Fleksibel: makan, transport, belanja harian, hiburan, kesehatan, lainnya.
- Tetap: sewa, listrik, internet, cicilan, langganan. Ini mendukung daftar saran tagihan di F02.

---

## F. Ruang lingkup

### D-24 — Di luar MVP (BERLAKU)
Pemasukan freelance, jatah akhir pekan berbeda, dan kanal notifikasi selain Web Push.

### D-25 — Revisi autentikasi Gate A Sprint 1 (BERLAKU, 2026-12-21)
Merevisi D-16, D-19, dan D-20:
- **Google Sign-In dihapus dari MVP.** `POST /auth/google` dihapus. Masuk hanya dengan email **atau** username + password. T-1 ditutup.
- **Passkey WebAuthn dihapus dari MVP.** `POST /auth/webauthn/{register,login}/{options,verify}` dan tabel `webauthn_credentials` dihapus. Kunci aplikasi cukup PIN (aturan PIN D-19 tetap).
- **Username wajib.** Diisi saat register, 3–30 karakter `[a-z0-9_.]`, unik case-insensitive (disimpan lowercase, indeks unik). Ikut di respons `/me` dan bisa diubah lewat `PATCH /me` (409 bila bentrok).
- **Login:** body `{ identifier, password }`; `identifier` berisi `@` → email, selain itu → username.
- **Register:** `{ email, username, password, ... }`; 409 dibedakan: `emailTaken` vs `usernameTaken`.
- Konfirmasi hapus akun (D-20) cukup password. Token tetap mengikuti D-18.

### D-26 — Kunci aplikasi (PIN) dihapus dari MVP (BERLAKU, 2026-12-21)
Atas keputusan pengguna, mekanisme PIN dan kunci aplikasi dihapus. Meniadakan D-19 dan AC F01-3.
- Keamanan perangkat mengandalkan kunci layar OS. Sesi tetap mengikuti D-18 (access token di memori, refresh cookie HttpOnly).
- Tidak ada dampak pada API: PIN memang tidak pernah punya sisi server.
- Data lokal tetap dibersihkan saat keluar manual dan hapus akun.

## G. Masih terbuka (butuh input)

| ID | Butuh | Dampak jika belum ada |
| --- | --- | --- |
| ~~T-1~~ | ~~Google OAuth Client ID~~ | Ditutup: Google Sign-In dihapus dari MVP (D-25) |
| T-2 | Domain produksi FE + API yang same-site | Cookie refresh HttpOnly tidak terkirim lintas site |
| T-3 | Kebijakan privasi & penanggung jawab UU PDP | Rilis publik tertahan |
| T-4 | Desain Figma | UI mengikuti boilerplate + prinsip UX PRD §8. `breakdown-task` menandai ⚠ |
| T-5 | Kunci VAPID (Sprint 4) | Web Push belum bisa diuji |
