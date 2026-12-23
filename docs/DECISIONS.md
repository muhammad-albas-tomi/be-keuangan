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
**Penjelas (Gate A S2, D-31):** `saved` memakai nilai saat S periode itu dikunci, bukan nilai langsung (live); setoran di tengah periode baru memengaruhi S periode berikutnya.

### D-05 — Rencana awal & carry-over (BERLAKU)
- `rencanaAwal = floor(F / totalHariPeriode)`, dihitung dari F saat itu (bukan F di tanggal 1), untuk "perbandingan dengan rencana awal" di F07.
- Snapshot harian: `planned_limit = B_h`, `spent = s`, `carry_over = B_h − s` (boleh negatif; kelebihan belanja "dicicil" otomatis lewat U_prev). Sisa pecahan BR-1 terbawa otomatis karena B_h dihitung ulang dari `F − U_prev`.

### D-06 — Periode & zona waktu (BERLAKU)
- `period_start_day` 1–31, default **1**. Jika bulan tidak punya tanggal itu, periode mulai di hari terakhir bulan (aturan yang sama dengan F08 tanggal 29–31).
- `periodEnd` = sehari sebelum awal periode berikutnya. `N` = hari dari hari ini sampai `periodEnd`, inklusif.
- Engine hanya menerima **tanggal lokal** (`YYYY-MM-DD`). Konversi instan → tanggal lokal memakai `Intl.DateTimeFormat` dengan zona waktu pengguna, identik di Node dan peramban.
- Ganti zona waktu di tengah periode berlaku mulai hari berikutnya. Snapshot lama tidak diubah. Mekanisme: D-40 (Sprint 3).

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

### D-09 — Transaksi (BERLAKU, diubah oleh D-29 dan D-28)
Kolom tambahan: `to_account_id` (transfer), `updated_at`, `deleted_at`, `version` (integer, naik di setiap perubahan server).
Constraint:
- `amount > 0`
- `type = 'transfer'` ⇔ `to_account_id IS NOT NULL AND category_id IS NULL AND to_account_id <> account_id`
- ~~`type <> 'transfer'` ⇒ `category_id IS NOT NULL`, kecuali penyesuaian (D-10).~~ Diganti D-29 (K-8): hanya pengeluaran manual yang wajib berkategori; pemasukan tidak berkategori.
- Tanggal transaksi ada dua kolom (`occurred_on` + `occurred_at`) sesuai D-28.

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
PRD meminta error `{code, message, details}` dan paginasi kursor. Keputusan: **ikut konvensi LazyNest dan boilerplate FE** (sudah saling kompatibel), yaitu sukses `{data, meta?}`, error `{type, errors:[{code, detail, attr}], path, timestamp}`, dan paginasi `page/limit`. Pengecualian: sinkronisasi offline memakai kursor, bukan paginasi `page/limit`. Bentuk kursor yang dipakai adalah `syncSeq` (D-27, K-2), **bukan** `(updated_at, id)` seperti usulan awal D-17.
Prefix rute: `/api/v1`. Dokumentasi API (Scalar): `/api/iqro`.

### D-15 — Isolasi data per pengguna (BERLAKU, keamanan)
`BaseService` bawaan LazyNest tidak memfilter `user_id`, sehingga `findOneByIdOrFail(id)` bisa mengambil data pengguna lain (IDOR). Keputusan:
- Entitas milik pengguna menurunkan `UserOwnedEntity` (`userId` + indeks).
- Service memakai `UserScopedService`: setiap baca/tulis/hapus wajib menerima `userId` dan memfilter dengannya.
- Resource milik pengguna lain dibalas **404**, bukan 403.

### D-16 — Endpoint tambahan (BERLAKU, direvisi D-25)
`POST /auth/logout`, `DELETE /accounts/:id` (409 jika sudah ada transaksi, sesuai F04), `GET /sync/transactions?cursor=` (D-17, D-27). Endpoint Google Sign-In dan WebAuthn dihapus oleh D-25.

### D-17 — Protokol sinkronisasi (BERLAKU; dikonfirmasi dan dirinci oleh D-27, Gate A Sprint 2)
**Kekurangan PRD:** hanya mengatur duplikat, belum mengatur konflik edit/hapus antar perangkat. Last-write-wins berbasis jam klien rentan selisih jam.
**Keputusan:**
- Push `POST /sync/transactions`: setiap operasi `{client_id, id, base_version, data | deleted:true}`.
- Server membalas status per `client_id`: `created | updated | deleted | duplicate | conflict | rejected`.
- `conflict` terjadi jika `base_version ≠ version` server. Server menang, dan baris terbaru server dikirim balik. Hapus selalu menang atas edit.
- Pull: `GET /sync/transactions?cursor=` mengembalikan baris berubah termasuk tombstone (`deleted_at`). Bentuk kursor ditetapkan D-27 (`syncSeq`).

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

## G. Keputusan Gate A Sprint 2 (BERLAKU, 2026-12-21)

Gate A Sprint 2 menyetujui **semua rekomendasi** K-1..K-12 pada `sprint2-breakdown.md` §7. Keputusan di bawah merinci dan, bila disebut, mengubah D-04, D-09, D-14, dan D-17. Rujukan `K-n` memetakan butir ke pertanyaan Gate A.

### D-27 — Protokol sinkronisasi dirinci (K-1, K-2, K-3; BERLAKU, mengonfirmasi D-17)
D-17 yang tadinya USULAN kini **BERLAKU** dengan rincian berikut.

**Konflik (K-1).**
- Server menang: update dengan `baseVersion ≠ version` server → `conflict` + baris server terkini, tanpa menimpa.
- Hapus menang: update atas baris yang sudah dihapus → `conflict` + tombstone. Hapus mengabaikan `baseVersion` dan idempoten.
- Payload `data` adalah **keadaan penuh** transaksi, bukan patch.
- Operasi yang salah (validasi, akun/kategori bukan milik pengguna, baris tidak ada) → status `rejected` + `errors` **per operasi**, bukan HTTP 400. Satu operasi rusak tidak memblokir antrean. Batch tidak atomik: setiap operasi punya transaksi DB sendiri.
- Klien menggabungkan operasi lokal sebelum kirim (create/update pending + edit → satu operasi; hapus atas create pending → operasi dibuang). Edit offline yang kalah terlihat sebagai `conflict`, tidak hilang diam-diam.

**Kursor (K-2) — pengecualian D-14.**
- Kursor pull = `transactions.syncSeq` (`bigint`, `nextval('transactions_sync_seq')`), diambil di **setiap tulis** (create, update, hapus) di dalam `pg_advisory_xact_lock` per pengguna (`lockUserWrites`, `src/common/database/user-lock.ts`). Dengan kunci itu urutan commit per pengguna sama dengan urutan `syncSeq`, sehingga pull tidak melewatkan baris yang commit belakangan.
- Bukan `(updated_at, id)` (usulan awal D-17/D-14): `now()` Postgres = awal transaksi (baris yang commit belakangan bisa bertanda waktu lebih lama), dan JS hanya menyimpan ms sedangkan Postgres µs.
- `nextCursor` = `syncSeq` baris terakhir sebagai string opak; bila tak ada baris, kursor masukan dikembalikan; `hasMore` = jumlah baris = `limit`. Meta pull `{ nextCursor, hasMore }` memakai DTO respons sendiri (pengecualian bentuk `meta` paginasi D-14). Baris diurutkan `syncSeq ASC` dan memuat tombstone.
- `syncSeq` unik per pengguna (`UQ_transactions_userId_syncSeq`).

**Idempotensi (K-3).**
- Tabel `sync_receipts(userId, clientId, transactionId?, status, errors?)`, unik `(userId, clientId)`, menyimpan hasil **awal** setiap operasi (create, update, hapus).
- `clientId` yang pernah berhasil → `duplicate` + baris terkini. Hasil awal `conflict`/`rejected` diulang apa adanya (termasuk `errors`) + baris terkini. `clientId` ganda dalam satu batch diperlakukan sama.
- `transactions.clientId` (clientId operasi create) tetap unik per pengguna sebagai jaring pengaman kedua. Bentrok `id` di sync menjadi status per operasi, bukan 409 global.
- Pembersihan receipt lama dijadwalkan Sprint 3 (cron).

### D-28 — Tanggal transaksi: `occurredOn` + `occurredAt` (K-4; BERLAKU)
- `occurred_on` (`date`): tanggal **anggaran lokal** pengguna saat dicatat; satu-satunya sumber U, periode, dan filter tanggal. Transaksi offline yang tersinkron keesokan harinya tetap jatuh di tanggal yang benar, dan ganti zona waktu (D-06) tidak memindahkan transaksi lama.
- `occurred_at` (`timestamptz`, ISO 8601 ber-offset): waktu pencatatan di perangkat, hanya untuk urutan dalam satu hari.
- Indeks PRD §10 `(user_id, occurred_at)` dan `(user_id, category_id, occurred_at)` menjadi `(userId, occurredOn)` dan `(userId, categoryId, occurredOn)`.
- Batas: `occurredOn` ≥ `2000-01-01` dan ≤ hari ini pengguna + 1 (toleransi jam perangkat, A-22).

### D-29 — Pemasukan tanpa kategori (K-8; BERLAKU, mengubah D-09; butir kategori expense diperluas D-41)
Semua kategori bawaan bertipe pengeluaran (D-23), jadi pemasukan **tidak berkategori**. Constraint transaksi menjadi:
- `amount > 0`.
- `transfer` ⇔ `toAccountId` ada; `toAccountId ≠ accountId`; kategori null; source `manual`.
- `expense` dengan source `manual` ⇒ `categoryId` wajib.
- `income` ⇒ `categoryId` null.
- `source = 'adjustment'` (D-10) ⇒ type income/expense, `categoryId` dan `toAccountId` null.
Pemasukan hanya mengubah saldo akun, tidak memengaruhi P (D-08) maupun U. Laporan pemasukan per sumber tidak diminta MVP; jika kelak dibutuhkan, `kind = 'income'` (opsi (b) K-8) adalah jalurnya.

### D-30 — FK transaksi `NO ACTION`, cascade hapus akun tetap utuh (B5; BERLAKU)
- `transactions.accountId`, `toAccountId`, dan `categoryId` merujuk `accounts`/`categories` dengan `ON DELETE NO ACTION`. Akun atau kategori yang masih dirujuk **termasuk tombstone** (A-23) tidak bisa dihapus (23503); `DELETE /accounts/:id` memetakannya ke 409 `accountHasTransactions` (F04-5), dan balapan dengan insert transaksi juga ditangkap service.
- `transactions.userId` dan `sync_receipts.userId` tetap `ON DELETE CASCADE` ke `users` (D-15, D-20). `sync_receipts.transactionId` → `transactions` `ON DELETE CASCADE`.
- `NO ACTION` dipilih (bukan `RESTRICT`) karena diperiksa di akhir statement: `DELETE FROM users` yang meng-cascade ke `accounts` dan `transactions` sekaligus tidak boleh gagal oleh urutan cascade. Percobaan manual pada Postgres lokal dengan dua urutan pembuatan FK tidak mereproduksi kegagalan, baik untuk `RESTRICT` maupun `NO ACTION`, jadi kekhawatiran awal belum terbukti dan `NO ACTION` dipertahankan sebagai pilihan paling aman.
- Dibuktikan e2e `test/account-deletion.e2e-spec.ts` (pengguna dengan akun, kategori, pengeluaran, pemasukan, transfer, penyesuaian, tombstone, dan receipt: hapus akun langsung gagal 23503, `DELETE /me` menghapus semua baris dan data pengguna lain utuh) serta `test/transactions-schema.e2e-spec.ts`.
- Aturan baku D-15/D-20 tidak berubah: setiap tabel milik pengguna tetap cascade sampai `users`.

### D-31 — S terkunci per periode (K-6; BERLAKU, penjelas D-04)
Menghitung S live dari `savedAmount` membuat setoran di tengah periode menurunkan S, menaikkan F dan B_h, sehingga tabungan **terhitung ganda**. Maka:
- `budgets.savingsTarget` = S, diisi saat periode dibuat dari `savingsNeed(...)` target tabungan utama dengan `savedAmount` saat itu, dan dikunci untuk periode tersebut.
- S dihitung ulang **hanya** saat definisi target berubah: buat, hapus, arsip, ganti utama, `targetAmount`, atau `deadline`. Perubahan `savedAmount` tidak menghitung ulang S periode berjalan; berlaku di periode berikutnya.
- F = `flexibleFund({ income, fixedTotal, primaryGoal })` dengan `primaryGoal` tabungan = `{ monthlyNeed: savingsTarget }`; batas belanja = `{ cap: targetAmount }`.

### D-32 — Periode anggaran eksplisit (K-5; BERLAKU, melengkapi D-06)
- `budgets` menyimpan `periodStart` dan `periodEnd`. Anggaran pertama memakai `periodFor({ today, periodStartDay })`; berikutnya `periodAfter({ previousEnd, periodStartDay })`, atau `periodFor` bila pengguna absen melewati periode itu.
- Ganti `periodStartDay` **tidak** mengubah periode berjalan: berlaku mulai periode berikutnya, dengan periode transisi 1–31 hari (A-6). `N` dan `totalDays` berasal dari `periodProgress({ today, start, end })`.
- `periodAfter` dan `periodProgress` ditambahkan ke engine (D-07: kanonik di BE, disalin ke FE dengan fixture dan hash).
- "Ganti zona waktu berlaku besok" (D-06) ditunda ke Sprint 3 bersama snapshot harian (dilaksanakan D-40).

### D-33 — Onboarding otomatis sekali, bisa dilewati (K-7; BERLAKU)
Onboarding (F02) terbuka otomatis satu kali untuk pengguna tanpa anggaran. Setiap langkah bisa dilewati; kartu "lanjutkan" di Beranda tetap tampil sampai pemasukan terisi. Progres diturunkan dari data server; penanda "selesai/ditutup" disimpan per perangkat (A-29). Onboarding tidak memblokir pencatatan transaksi.

### D-34 — Saldo awal tetap bisa diubah (K-9; BERLAKU)
`openingBalance` boleh diubah setelah ada transaksi (A-5): saldo akun bergeser, transaksi lama tidak disentuh, dan U/B_h tidak terpengaruh. UI menyarankan "Koreksi saldo" (transaksi penyesuaian, D-10) sebagai jalur yang meninggalkan jejak.

### D-35 — Transfer antar akun masuk Sprint 2 (K-10; BERLAKU)
Transfer = **satu** transaksi `type = 'transfer'` (bukan pengeluaran dan pemasukan), tidak berkategori, tidak masuk U. Rumus saldo F04-4: `saldo = openingBalance + Σincome − Σexpense − Σtransfer(asal) + Σtransfer(tujuan)` atas baris `deletedAt IS NULL`; penyesuaian dihitung sebagai income/expense. BE dan FE penuh (form di layar Akun, bisa offline lewat outbox).

### D-36 — Satu jalur tulis transaksi: sync (K-11; BERLAKU; REST tidak dibuat sama sekali, D-57)
Semua penulisan transaksi dari FE lewat outbox dan `POST /sync/transactions`, baik online maupun offline, sehingga perilakunya identik. REST `GET/POST/PATCH/DELETE /transactions` (PRD §10) **tidak dibuat** di Sprint 2; ditunda ke Sprint 4 saat laporan dan ekspor CSV (F10) membutuhkannya. FE membaca dari cermin lokal yang diisi `GET /sync/transactions`.

### D-37 — Navigasi bawah lima slot (K-12; BERLAKU)
Beranda · Riwayat · Anggaran · Target · Profil. Akun dan Kategori diakses dari Profil/Anggaran (lokasinya berubah dari Sprint 1).

## H. Keputusan Gate Sprint 3 (BERLAKU, 2026-12-22)

Pengguna menyetujui kontrak `docs/contracts/sprint3.md`, perubahan skema, dependensi `@nestjs/schedule`, env `SCHEDULER_ENABLED`, perubahan `PATCH /me {timezone}`, dan **semua rekomendasi** K-S3-1..6 (`docs/plan/sprint3.md` §3). Rujukan `K-S3-n` memetakan butir ke pertanyaan gerbang; `A-S3-n` = keputusan kecil rencana S3.

### D-38 — Worker terjadwal di dalam proses API (K-S3-1a; BERLAKU)
- `@nestjs/schedule` di proses BE (`JobsModule`), tick cron `*/5 * * * *` UTC. Tanpa infrastruktur baru, tanpa endpoint internal, tanpa proses terpisah.
- Satu pelari antar-instance: `pg_try_advisory_lock` pada koneksi khusus, dilepas di akhir tick; tick yang tidak mendapat kunci berhenti diam-diam.
- Env `SCHEDULER_ENABLED` (default `true`) mematikan tick. Uji memanggil `SchedulerRunner.run(now)` langsung dengan `now` disuntik.
- Urutan tiap tick: zona waktu tertunda → transaksi berulang → snapshot harian. Semua langkah idempoten (aman telat, ganda, diulang). Pembersihan harian 03:00 UTC: `sync_receipts` > 90 hari (menutup catatan D-27) dan `refresh_tokens` kedaluwarsa > 7 hari.

### D-39 — Snapshot harian tidak pernah ditulis ulang (K-S3-2a; BERLAKU, merinci D-05)
- `daily_snapshots` ditulis sekali per pengguna per tanggal lokal dengan `ON CONFLICT ("userId", "date") DO NOTHING`, setelah 00:05 lokal hari berikutnya, dengan F, U_prev, s keadaan saat snapshot dibuat. Transaksi telat untuk tanggal lampau tidak mengubahnya (F07-5).
- Isi: `plannedLimit = B_h`, `spent = s`, `carryOver = B_h − s`, `initialPlan = floor(F / totalDays)`, `status` (D-01, D-02, D-05), plus `daysLeft`, `totalDays`, `flexibleFund`, `spentBeforeToday`.
- Tanggal tanpa baris anggaran atau tanpa `income` tidak punya snapshot dan tidak diisi mundur (A-S3-8). Penyusulan maks 62 tanggal per pengguna per tick.
- Laporan (S4) yang butuh angka akhir menghitung ulang dari transaksi.

### D-40 — Ganti zona waktu berlaku besok lewat `pendingTimezone` (K-S3-3a; BERLAKU, melaksanakan D-06)
- `PATCH /me {timezone}` tidak lagi langsung berlaku: menyimpan `users.pendingTimezone` + `pendingTimezoneEffectiveOn` (besok menurut zona saat ini). Sama dengan zona efektif → pending dihapus. Field lain `PATCH /me` tidak berubah.
- Worker menerapkan pending bila tanggal lokal di zona lama **dan** zona baru sama-sama ≥ `effectiveOn`, sehingga tanggal lokal pengguna tidak pernah mundur. Selisih zona > 24 jam boleh melewati satu label tanggal tanpa snapshot (diterima).
- DB: CHECK `CHK_users_pending_timezone` (keduanya null atau keduanya terisi). Snapshot lama tidak diubah.

### D-41 — Transaksi berulang: pengeluaran dan pemasukan (K-S3-4a; BERLAKU)
- Aturan `recurring_rules` bertipe `expense` atau `income` saja; transfer berulang tidak didukung. `type` tidak bisa diubah (hapus lalu buat ulang); maks 50 aturan per pengguna (A-S3-5).
- Worker membuat transaksi `source = 'recurring'` lewat `TransactionWriter.apply` (jalur dan kunci yang sama dengan sinkron). `id`/`clientId` = UUID v5 dari `ruleId:dueOn` (idempoten). `occurredOn = dueOn`, `occurredAt` = 00:00 zona pengguna pada `dueOn`, `note = rule.note ?? rule.name` (A-S3-2). Operasi yang ditolak writer → `lastError`, kemunculan dilewati.
- `transactions`: CHECK `source` menjadi `manual|adjustment|recurring`; pengeluaran selain penyesuaian (manual maupun recurring) wajib berkategori (mengubah butir D-29 "expense manual"). Transfer tetap selalu `manual`.
- Sinkron: create dengan `source: 'recurring'` → `rejected` `sourceNotAllowed`; update wajib membawa `source` yang sama dengan baris server (`sourceImmutable`). Pengguna tetap bisa mengubah dan menghapus transaksi hasil worker. Transaksi recurring expense kategori fleksibel menambah U seperti biasa.
- FK `recurring_rules → accounts/categories` `NO ACTION` (pola D-30): akun yang dirujuk aturan (aktif atau dijeda) → 409 `accountHasRecurringRules`. Aturan boleh merujuk akun/kategori yang diarsip.
- Aturan dikelola online saja (A-S3-4); offline hanya baca cache. Jadwal (harian, mingguan ISO 1 = Senin, bulanan dengan tanggal 29–31 jatuh di hari terakhir bulan pendek) dihitung fungsi murni BE, bukan engine. Perubahan hanya berlaku ke depan; lanjut dari jeda tidak membuat kemunculan yang terlewat.

### D-42 — Kemunculan terlewat disusul maks 31 hari (K-S3-5a; BERLAKU)
Kemunculan dengan `dueOn` ≥ hari ini − 31 hari yang belum dibuat (worker mati, server telat) dibuat berurutan, maks 31 per aturan per putaran; yang lebih tua dilewati tanpa dibuat.

### D-43 — Pengingat jatuh tempo dalam aplikasi (K-S3-6a; BERLAKU)
F08-3 dipenuhi di S3 lewat `GET /recurring/upcoming` (`remind` = tagihan tetap dengan `daysUntil ≤ 2`) dan kartu di Beranda. Web Push menyusul di S4 bersama F10.

### D-44 — Keputusan kecil Sprint 3 (A-S3; BERLAKU)
- **A-S3-1/A-S3-3** `GET /daily-limit`: hari ini dihitung live dari transaksi yang sudah tersinkron ke server (angka klien dengan antrean boleh berbeda sementara); tanggal lampau hanya dari snapshot, tidak dihitung ulang (404 `snapshotNotFound` bila tidak ada).
- **A-S3-6** `daily_snapshots` memakai id uuid + unik `(userId, date)`, bukan PK gabungan PRD §10 (aturan baku `UserOwnedEntity`, D-15).
- **A-S3-7** Peringatan jatah amplop habis (F06-4) = pemakaian kategori ≥ 100% jatah periode berjalan, tanpa ambang 80%, tidak memblokir pencatatan.
- A-S3-2, A-S3-4, A-S3-5, A-S3-8 dirinci di D-39 dan D-41.

Keputusan pelaksanaan fase 2–3 Sprint 3 di bawah diambil saat implementasi dan integrasi (S3-BE-2..BE-8), tidak mengubah kontrak; rinciannya di TECHNICAL_DOCUMENTATION §8.

### D-45 — Langkah worker terisolasi (S3-BE-7; BERLAKU, merinci D-38)
- Langkah tick yang melempar dicatat (`error`, nama langkah) dan langkah berikutnya **tetap jalan**; tick tidak melempar ke cron, kunci advisory tetap dilepas. Menggantikan perilaku kerangka S3-BE-1 (langkah gagal menghentikan sisa tick).
- Alasan: ketiga langkah tidak saling bergantung untuk kebenaran data (semuanya idempoten dan membaca keadaan DB terkini), sedangkan satu langkah yang rusak (mis. zona waktu yang dikenal ICU Node tetapi tidak oleh tzdata PostgreSQL menggagalkan query kandidat transaksi berulang) tidak boleh menghentikan snapshot dan zona tertunda semua pengguna.
- Log: `warn` bila langkah melaporkan `failed` > 0, satu baris `log` ringkasan hanya bila ada pekerjaan, diam bila tidak ada apa-apa. `skipped` transaksi berulang dihitung sebagai pekerjaan (aturan dimajukan, `lastError` terisi).

### D-46 — Pembersihan harian (S3-BE-7; BERLAKU, merinci D-38 dan menutup catatan D-27)
- `CleanupService` 03:00 UTC dengan kunci advisory sendiri (tidak menunggu tick), mematuhi `SCHEDULER_ENABLED`. Batas tegas: `sync_receipts.createdAt < now − 90 hari`, `refresh_tokens.expiresAt < now − 7 hari` (tepat di batas tetap). Token dicabut yang belum kedaluwarsa tidak dihapus.
- Hapus per batch 1000 baris, tiap batch commit sendiri. Tanpa indeks baru pada `createdAt`/`expiresAt` (pindai tabel per batch diterima untuk skala MVP; indeks butuh migrasi bila tabel membesar).
- Konsekuensi yang diterima: operasi sinkron yang dikirim ulang > 90 hari kemudian diproses ulang writer (create → `conflict`), bukan `duplicate`; token rotasi lama yang dipakai lagi > 7 hari setelah kedaluwarsa → `refreshTokenInvalid` tanpa mencabut family.

### D-47 — Snapshot tanggal tanpa `income` diisi mundur (S3-BE-2; BATASAN DITERIMA; DITUTUP oleh D-56)
- Tanggal yang dilewati karena anggarannya belum punya `income` tidak ditandai. Bila `income` diisi belakangan, langkah snapshot membuat snapshot tanggal-tanggal itu dengan F saat dibuat (U_prev/s tetap per tanggal). Tanggal tanpa baris anggaran sama sekali tidak pernah mendapat snapshot (A-S3-8).
- Dampak: laporan S4 bisa menampilkan hari "hijau" sebelum pengguna mengisi pemasukan. Tidak diperbaiki di S3: tidak ada pembaca snapshot lampau di S3 (FE tidak memanggil `GET /daily-limit?date=` lampau) dan belum ada data produksi.
- Perbaikan (mis. kolom `incomeSetOn` + batas bawah tanggal kandidat) dikerjakan di S4 bersama F10, sebelum uji coba, karena definisi "hari yang dilacak" ditentukan kebutuhan laporan.

### D-48 — Aturan bentuk transaksi berlaku sama di jalur sinkron dan worker (S3-BE-4; BERLAKU)
- Worker memakai `TransactionWriter.apply(…, { origin: 'system' })`; `origin` hanya argumen kode, tidak pernah dari payload. Satu-satunya beda jalur: create `source: 'recurring'` hanya boleh dari `system`, dan `system` mendapat `duplicate` untuk `id` + `clientId` yang sama (termasuk tombstone: transaksi berulang yang dihapus pengguna tidak dibuat ulang).
- Selebihnya identik: validasi DTO, kombinasi tipe (pengeluaran `recurring` wajib kategori, pemasukan tanpa kategori, transfer `recurring` → `transferInvalid`), `occurredOn` ≤ hari ini + 1, kepemilikan akun/kategori, dan `sourceImmutable` pada update. Penolakan di jalur worker menjadi `recurring_rules.lastError` (`conflict` → `'conflict'`) dan kemunculan dilewati tanpa diulang.

### D-49 — Sesi auth tidak membawa `pendingTimezone` (S3-BE-5; BERLAKU)
`pendingTimezone` hanya ada di `GET/PATCH /me` (`MeDto`). Respons login/register/refresh tetap `UserDto` S1 agar bentuk sesi tidak berubah; FE membaca zona tertunda dari `GET /me` (dan me-refetch saat `effectiveOn ≤ hari ini`, kontrak §5).

### D-50 — Keputusan kecil pelaksanaan Sprint 3 (BERLAKU)
- `DELETE /accounts/:id`: cek transaksi dulu, aturan berulang kedua (akun bertransaksi hanya bisa diarsip, aturan masih bisa dihapus pengguna).
- `GET /recurring/upcoming?days=N`: jendela hari ini … hari ini + N − 1.
- `PATCH /recurring/:id` menerima `type` yang sama dengan aturan tanpa efek; berbeda → `recurringTypeImmutable`. Field nullable `POST /recurring` boleh tidak dikirim (= `null`).

### D-51 — Zona yang tidak dikenal PostgreSQL dilewati worker transaksi berulang (BERLAKU, merinci D-45)
- Kueri kandidat `generateDue` hanya mengevaluasi `AT TIME ZONE` untuk pengguna yang `users.timezone`-nya ada di `pg_timezone_names` (tanpa beda huruf); pengguna lain dilewati, dicatat `warn` dengan `userId` sekali per putaran bila punya aturan aktif, dan dihitung di `GenerateDueResult.unsupportedTimezone`. Aturannya tidak diubah dan diproses (dengan penyusulan biasa) begitu zonanya valid. Validasi API (`@IsTimeZone()`, ICU Node) tidak diubah.

## I. Keputusan Gate Sprint 4 (BERLAKU, 2026-12-22)

Pengguna menyetujui kontrak `docs/contracts/sprint4.md` (termasuk revisi lead: migrasi tidak menghapus snapshot), skema (G-SKEMA), dependensi `web-push` (G-DEP), env VAPID (G-ENV), perubahan PWA (G-INFRA), dan **semua rekomendasi** K-S4-1..8 (`docs/plan/sprint4.md` §3). `K-S4-n` memetakan butir ke pertanyaan gerbang; `A-S4-n` = keputusan kecil rencana S4.

### D-52 — Web Push lewat pustaka `web-push` (K-S4-1a; BERLAKU)
- Enkripsi muatan (aes128gcm) dan JWT VAPID memakai `web-push` (+ `@types/web-push`), bukan kripto buatan sendiri.
- Versi **3.6.x** (CommonJS). `web-push@4.0.0` hanya ESM (`"type": "module"`) dan tidak bisa di-`require` dari build CommonJS Nest maupun Jest (ts-jest CJS); naik ke 4.x menunggu repo pindah ke ESM.
- Muatan `{kind, title, body, url, tag}`, TTL 6 jam, urgency `normal` (kontrak S4 §2.1, A-S4-3).

### D-53 — Kunci VAPID lewat env, opsional, diisi bersama (G-ENV; BERLAKU)
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (rahasia), `VAPID_SUBJECT`: ketiganya diisi bersama atau dikosongkan bersama; selain itu API gagal start dengan pesan yang menyebut variabel yang kosong. Kosong semua = Web Push mati, aplikasi lain normal (`GET /push/config` → `null`, langganan → 503 `pushNotConfigured`, langkah notifikasi worker dilewati).
- Validasi bentuk: kunci base64url 87/43 karakter (keluaran `web-push generate-vapid-keys`), subjek `mailto:` atau `https://`. Pesan validasi tidak pernah memuat nilai env; kunci privat tidak boleh masuk log, respons, atau repo.
- Kunci dev lokal dibuat engineer di `.env` (ter-ignore). Kunci produksi dibuat dan disimpan pemilik proyek di env deploy (T-5). Mengganti pasangan kunci memutus semua langganan lama.
- `POST /me/notifications/test` memeriksa VAPID dulu (503 `pushNotConfigured`), baru langganan (409 `noPushSubscription`). `POST /me/push-subscriptions` memeriksa VAPID setelah validasi body (body tidak valid → 400 walau VAPID kosong).

### D-54 — Penangan push di service worker lewat `importScripts` (K-S4-2a; BERLAKU)
FE tetap `generateSW`; penangan `push` dan `notificationclick` di berkas statis `public/push-handler.js` yang dimuat `workbox.importScripts`. Precache dan alur pembaruan (A-8) tidak berubah. `notificationclick` hanya membuka `url` sesama origin.

### D-55 — Pemicu peringatan 80%/100% oleh worker polling (K-S4-3a; BERLAKU)
- Tidak ada hook di jalur tulis transaksi. Tiap tick, kandidat = pengguna berlangganan dengan transaksi yang `updatedAt`-nya ≤ 10 menit (indeks baru `transactions(userId, updatedAt)`); status hari ini dihitung live sama dengan `GET /daily-limit`. Keterlambatan ≤ 5 menit diterima; sinkron offline yang datang telat tetap memicu.
- Satu kali per jenis per hari lokal; bila 100% tercapai tanpa 80% pernah terkirim, hanya `limit100` dikirim dan `limit80` ditandai terkirim.
- "Transaksi berubah ≤ 10 menit" termasuk transaksi yang dihapus (tombstone `updatedAt` ikut bergeser).
- `limit100` dimatikan tetapi `limit80` aktif: saat batas terlewati, 80% tetap dikirim (sekali). `limit100` yang terkirim selalu ikut menandai `limit80` hari itu.

### D-56 — Hari yang dilacak: `users.trackingStartOn` (K-S4-6a; BERLAKU, menutup D-47)
- `trackingStartOn` = tanggal lokal (zona efektif) saat `income` pertama kali terisi pada anggaran mana pun; sekali terisi tidak berubah. Diisi `PUT /budgets/current` (dan penyalinan periode bila baris pertama langsung berpemasukan).
- Batas bawah `date ≥ trackingStartOn` dipakai **semua** pembaca dan pembuat snapshot: `generateMissing`, `GET /daily-limit?date=` (di bawah batas → 404 `snapshotNotFound`), laporan (`days`), aturan saran R01. `null` = tidak ada snapshot yang dibuat maupun dibaca.
- Migrasi `CreateSprint4` hanya mengisi `trackingStartOn` pengguna yang sudah punya anggaran ber-`income` (= `periodStart` terawal anggaran itu). **Tidak ada baris yang dihapus**: snapshot lama hasil pengisian mundur D-47 tetap di tabel tetapi tidak dibaca, sehingga `down` aman dan perilaku yang terlihat pengguna sama dengan bila snapshot itu dihapus.
- "`income` terisi" = bukan `null` (`0` dihitung terisi); `PUT` tanpa `income` atau dengan `income: null` tidak mengisi. Kolom diisi lewat `UPDATE … WHERE "trackingStartOn" IS NULL` di transaksi penulisan anggaran yang sama, jadi PUT yang ditolak tidak mengisi dan dua PUT serentak tidak saling menimpa.

### D-57 — REST `/transactions` dan `GET /dashboard` tidak dibuat (K-S4-5a; BERLAKU, PENGECUALIAN PRD §10)
`GET/POST/PATCH/DELETE /transactions` dan `GET /dashboard` dari PRD §10 tidak dibuat. Tidak ada pemakai: FE offline-first membaca cermin lokal (D-36), laporan dan CSV menarik langsung dari tabel, ringkasan malam memakai fungsi internal yang sama dengan `GET /daily-limit`. Mengurangi permukaan API dan dua kontrak yang harus dijaga. Menutup penundaan "ke Sprint 4" di D-36.

### D-58 — Mesin saran R01–R05 dievaluasi worker (K-S4-4a, K-S4-8a; BERLAKU)
- Rumus dan pesan sesuai kontrak S4 §4.1 (fungsi murni di BE; FE tidak menghitung saran). Maks 2 saran per hari lokal, aturan yang sama tidak dibuat ulang dalam 3 hari, prioritas R05, R01, R03, R04, R02. Semua butuh `income` terisi.
- Evaluasi: sekali per hari lokal setelah snapshot (tick pertama ≥ 00:10 lokal), sekali lagi ≥ 18:00 lokal (R02), dan setelah transaksi besar (`updatedAt` ≤ 10 menit dan `amount·2 > limit`). Idempoten lewat unik `advice_log(userId, ruleCode, shownOn)`.
- Umpan balik `helpful|not_helpful` tersimpan di `advice_log` dan dapat ditimpa. Ambang disetel ulang setelah uji coba (PRD §12).
- "Transaksi besar" = pengeluaran fleksibel yang berubah ≤ 10 menit dengan `amount·2 > limit` hari ini; `occurredOn`-nya tidak harus hari ini (kontrak tidak membatasi tanggal).
- Penanda slot pagi/sore yang sudah dievaluasi disimpan di memori proses, bukan tabel (tanpa perubahan skema). Restart proses = slot hari itu dievaluasi ulang; aman karena idempoten lewat `advice_log`.

### D-59 — Notifikasi at-most-once: klaim log sebelum kirim (K-S4-8a; BERLAKU)
Setiap notifikasi terjadwal diklaim dulu (`INSERT … ON CONFLICT ("userId", "kind", "refKey") DO NOTHING` di `notification_log`), baru dikirim. Kegagalan kirim dicatat dan **tidak diulang**; respons 404/410 menghapus langganan. Mencegah spam saat layanan push atau worker bermasalah; harga yang diterima: notifikasi bisa hilang sesekali.
- Penghapusan karena 404/410 hanya berlaku bila versi baris (`xmin`) masih sama dengan saat dibaca: balasan yang terlambat tidak menghapus langganan yang baru saja didaftarkan ulang atau berpindah pemilik.

### D-60 — "Tabungan tercapai" di laporan (K-S4-7a; BERLAKU)
`savings.achieved = min(target, max(0, income − fixedTotal − flexibleSpent))`: sisa pemasukan setelah tagihan tetap dan belanja fleksibel, dibatasi target. Bukan saldo tabungan nyata (tidak ada transaksi setoran). Periode berjalan = angka sementara (belanja s/d hari ini), final saat `isComplete`.

### D-61 — Keputusan kecil Sprint 4 yang mengubah perilaku (A-S4; BERLAKU)
- **A-S4-1** Endpoint langganan push hanya `https`, port 443, tanpa kredensial URL, host berakhiran daftar layanan push di kode (FCM, Mozilla, Windows, Apple); selain itu 400 `pushEndpointNotAllowed` (cegah SSRF). Endpoint dikanonikkan (`new URL(...).href`) sebelum diperiksa dan disimpan, supaya host yang diperiksa sama dengan host yang dihubungi `web-push`; akibatnya `https://host:443/x` disimpan dan dikembalikan sebagai `https://host/x`.
- **A-S4-2** Endpoint unik global; mendaftarkan endpoint milik pengguna lain memindahkannya ke pendaftar terakhir. Maks 10 langganan per pengguna. "Yang tertua" = paling lama tidak didaftarkan ulang (`updatedAt`, bukan `createdAt`), sehingga perangkat aktif yang mendaftar ulang tidak tergusur; langganan yang baru didaftarkan tidak pernah ikut terhapus.
- **A-S4-3** TTL 6 jam, urgency `normal`; ringkasan malam hanya dalam 3 jam sejak `summaryHour`; pengingat tagihan 08:00–12:00 lokal, satu notifikasi per hari (maks 3 butir), tidak diulang per `ruleId:dueOn`. "Satu per hari" dijamin kunci advisory transaksi per pengguna di sekitar cek + klaim, bukan baris penanda, sehingga `refKey` pengingat tetap hanya `ruleId:dueOn` (kontrak §9).
- **A-S4-4** Laporan dan ekspor hanya online. CSV: BOM UTF-8, `\r\n`, awalan `'` untuk sel berawalan `= + - @ tab CR`, maks 50.000 baris dan 366 hari.
- **A-S4-5** Saran dan pengaturan notifikasi tidak dibaca offline.
- **A-S4-6** Pembersihan harian ditambah: `notification_log.sentOn` > 60 hari, `advice_log.shownOn` > 180 hari. Batasnya dihitung dari tanggal UTC saat pembersihan (03:00 UTC), bukan tanggal lokal tiap pengguna: selisih ≤ 1 hari tidak berarti untuk retensi sepanjang ini, dan satu `DELETE` per batch cukup.
- **A-S4-7** Pengguna tanpa `income` tidak mendapat saran maupun notifikasi.

Keputusan pelaksanaan Sprint 4 di bawah diambil saat implementasi dan integrasi (S4-BE-2..BE-8), tidak mengubah bentuk kontrak; rinciannya di TECHNICAL_DOCUMENTATION §8.12–§8.15.

### D-62 — R04: pasangan tagihan ganda dihitung dengan nominal terbesar, tagihan yang sudah dicatat dilewati (S4-BE-4; BERLAKU, merinci D-58)
- Kontrak S4 §4.1 hanya menyatakan satu tagihan tidak dihitung ganda bila ada sebagai aturan berulang dan butir `budget_fixed_items`. Pasangan = tanggal jatuh tempo sama, lalu nama ternormalisasi sama (didahulukan) atau kategori + nominal sama, satu-lawan-satu. Pasangan dihitung **sekali dengan nominal terbesar**: "Siapkan Rp X" lebih aman bila berlebih daripada kurang.
- Pada hari jatuh tempo, langkah transaksi berulang (sebelum saran) sudah memproses kemunculan hari ini. Tagihan yang sudah dicatat worker (`lastRunOn` = hari ini dan `lastError = null`) **tidak disiapkan lagi**, termasuk butir tetap pasangannya. Kemunculan yang ditolak writer (`lastError` terisi) tetap dihitung sekali. Semua tagihan di jendela sudah tercatat → tidak ada R04.
- Batasan: hanya kemunculan terakhir (`lastRunOn`) yang bisa dibedakan. Cukup, karena jendela R04 mulai hari ini dan kemunculan yang diproses selalu ≤ hari ini. Aturan yang dihapus setelah berjalan tidak meninggalkan jejak, jadi butir tetap pasangannya kembali dihitung.

### D-63 — Satu ekspor CSV memegang satu koneksi DB selama unduhan (S4-BE-5; BERLAKU, merinci A-S4-4)
- Ekspor berjalan di satu `QueryRunner` dengan transaksi `REPEATABLE READ READ ONLY`: hitungan batas 50.000 baris dan semua halaman keyset (1.000 baris) membaca snapshot data yang sama walau pengguna menyinkronkan transaksi selama unduhan.
- Alternatif yang tidak dipilih: (a) melepas koneksi antar halaman. Transaksi yang tanggalnya diubah di tengah unduhan bisa muncul dua kali atau hilang, dan hitungan batas bisa berbeda dari isi berkas. (b) Menampung seluruh berkas di memori lalu mengirimnya. Sampai 50.000 baris per unduhan tertahan di memori proses, tanpa streaming.
- Pengaman: batas waktu `drain` per potong (30 detik). Klien yang berhenti membaca diputus dan koneksinya dikembalikan; unduhan lambat yang masih bergerak tidak diputus. Klien putus → pembacaan berhenti dan koneksi dikembalikan.
- Batas ekspor serentak (1 per akun, 3 per proses) dan throttle 10 per menit kini menutup risiko pool habis oleh unduhan paralel (D-67). Sisa risiko: batas itu per proses API, jadi beberapa instance melipatgandakannya terhadap DB yang sama.

### D-64 — Judul dan tujuan notifikasi terjadwal (S4-BE-6; BERLAKU, melengkapi kontrak S4 §2.1, §3)
Kontrak hanya menetapkan isi (`body`). Judul, `tag`, dan `url`:

| Jenis | Judul | `tag` | `url` |
| --- | --- | --- | --- |
| `limit80` | Batas harian hampir habis | `limit-<tanggal>` | `/` |
| `limit100` | Batas harian terlewati | `limit-<tanggal>` (menggantikan 80% di perangkat) | `/` |
| `dailySummary` | Ringkasan hari ini | `summary-<tanggal>` | `/` |
| `billReminder` | Pengingat tagihan | `bills-<tanggal>` | `/recurring` |

`<tanggal>` = tanggal lokal pengguna. Pengingat tagihan menyebut maks 3 butir dipisah koma, sisanya " dan N tagihan lainnya". Notifikasi uji (`test`): "Notifikasi uji", tag `test`, url `/`.

### D-65 — Kategori fleksibel berjatah tanpa belanja tetap tampil di laporan (S4-BE-5; BERLAKU, merinci kontrak S4 §5)
`expenseByCategory` memuat kategori fleksibel yang punya jatah periode itu walau belanjanya 0 (`amount: 0`, `allocated` terisi), agar daftar "bar dan jatah" laporan lengkap. Kategori yang kini bertipe tetap tidak dimuat tanpa belanja. Kategori yang diarsip tetap muncul bila punya belanja atau jatah.

### D-66 — Keputusan kecil pelaksanaan Sprint 4 (BERLAKU)
- Ekspor: bila hanya salah satu `from`/`to` diisi, yang lain mengikuti batas periode anggaran berjalan (tanpa anggaran: periode alami dari `periodStartDay`); lalu aturan `dateRangeInvalid` berlaku seperti biasa.
- Laporan periode berjalan membatasi seluruh `expenseByCategory` (tetap maupun fleksibel) s/d hari ini, sama dengan `flexibleSpent`; transaksi bertanggal besok (toleransi A-22) belum dihitung.
- `GET /reports/monthly` tanpa `periodStart` dan tanpa anggaran ber-`income` → 404 `budgetNotFound`. Laporan tidak pernah membuat anggaran (beda dengan `GET /budgets/current`).

### D-67 — Batas laju notifikasi uji dan ekspor CSV, batas ekspor serentak (S4-SEC; BERLAKU, kontrak S4 §2 #35 dan §6 #40, disetujui user 2026-12-23, opsi A)
- `POST /me/notifications/test` dan `GET /exports/transactions.csv` memakai `AuthThrottle({ perAccount: true })`: 10 permintaan per menit per akun **dan** per IP (`THROTTLE_AUTH_LIMIT`/`THROTTLE_AUTH_TTL_SECONDS`, tanpa env baru), hitungan terpisah per rute. Lewat batas → 429 `tooManyRequests` + `Retry-After`; notifikasi uji tidak mengirim apa pun. `JwtAuthGuard` berjalan lebih dulu, jadi tanpa token → 401 dan tidak dihitung.
- Ekspor: maks 1 berjalan per akun dan 3 untuk seluruh proses (`ExportLimits.maxConcurrentPerUser`/`maxConcurrentTotal`). Lewat → langsung 429 `tooManyRequests` (JSON, tanpa `Retry-After`, tanpa antre), sebelum koneksi DB dibuka dan sebelum header CSV. Slot lepas setelah koneksi kembali ke pool pada semua jalur.
- Alasan: setiap ekspor memegang satu koneksi selama unduhan (D-63) dan pool bawaan 10 koneksi; 3 ekspor menyisakan 7 untuk API, worker, dan notifikasi. Notifikasi uji memicu permintaan keluar ke layanan push, sehingga dibatasi agar tidak disalahgunakan sebagai pengirim massal.
- Batasan: hitungan throttle dan slot in-memory per proses API. Beberapa instance melipatgandakan batas efektif (mis. 2 instance = 6 ekspor serentak terhadap pool DB masing-masing). Butuh penyimpanan bersama (mis. Redis) bila API diskalakan.

### D-68 — Pesan R05 memuat angka terpakai dan jatah (BERLAKU, kontrak S4 §4.1, disetujui user 2026-12-23)
- "Amplop {kategori} sudah habis: terpakai Rp X dari jatah Rp Y. Pindahkan jatah atau tahan pengeluaran kategori ini." Kalimat awal kontrak tidak memuat angka, padahal PRD F09 mewajibkan jumlah rupiah konkret di setiap saran.
- Bentuk `AdviceDto` dan `amount` (= terpakai) tidak berubah. Saran yang sudah tersimpan di `advice_log` tetap memakai kalimat lama.

## J. Masih terbuka (butuh input)

| ID | Butuh | Dampak jika belum ada |
| --- | --- | --- |
| ~~T-1~~ | ~~Google OAuth Client ID~~ | Ditutup: Google Sign-In dihapus dari MVP (D-25) |
| T-2 | Domain produksi FE + API yang same-site | Cookie refresh HttpOnly tidak terkirim lintas site |
| T-3 | Kebijakan privasi & penanggung jawab UU PDP | Rilis publik tertahan |
| T-4 | Desain Figma | UI mengikuti boilerplate + prinsip UX PRD §8. `breakdown-task` menandai ⚠ |
| T-5 | Kunci VAPID produksi (Sprint 4, D-53) | Web Push mati di produksi (`vapidPublicKey: null`); kunci dev lokal cukup untuk uji |
