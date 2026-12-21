# PRD: Aplikasi Manajemen Keuangan dengan Batas Belanja Harian

| | |
| --- | --- |
| **Status** | Draft 2 |
| **Tanggal** | 2026-12-21 |
| **Pemilik** | Tomi |
| **Platform** | Aplikasi web PWA (dapat dipasang ke layar utama), backend NestJS + PostgreSQL |
| **Cakupan dokumen** | MVP (rilis pertama) |

> Keputusan dan perbaikan atas bagian yang ambigu ada di `docs/DECISIONS.md`. Jika berbeda, DECISIONS.md yang berlaku.

---

## 1. Ringkasan

Aplikasi ini membantu pengguna mencapai target keuangan bulanan dengan memberi **satu angka setiap hari: batas aman belanja hari ini**. Angka dihitung mundur dari target pengguna (tabungan atau batas belanja), setelah dikurangi tagihan tetap, lalu dihitung ulang otomatis setiap ada transaksi. Pengguna tidak perlu menghitung sendiri, cukup mencatat dan melihat apakah hari ini masih aman.

Aplikasi dibangun sebagai **web app progresif (PWA)**: diakses lewat peramban, bisa dipasang ke layar utama ponsel, dan tetap bisa dipakai saat offline.

## 2. Latar belakang dan masalah

- Anggaran bulanan sulit dipakai sehari-hari. Pengguna tahu total anggarannya, tetapi tidak tahu berapa yang boleh dibelanjakan hari ini.
- Kelebihan belanja di awal bulan baru terasa di akhir bulan, saat sudah terlambat memperbaiki.
- Aplikasi pencatat yang ada cenderung ditinggalkan karena input lambat dan laporannya hanya melihat ke belakang.

**Peluang**: ubah anggaran bulanan menjadi batas harian yang menyesuaikan diri, sehingga kelebihan belanja kemarin otomatis "dicicil" ke hari-hari berikutnya dan target bulanan tetap terjaga.

## 3. Tujuan dan metrik keberhasilan

### Tujuan produk

1. Pengguna mengetahui batas aman belanja hari ini dalam kurang dari 5 detik setelah membuka aplikasi.
2. Pengguna mencatat transaksi dengan usaha sekecil mungkin.
3. Pengguna mendapat saran konkret (dengan nominal rupiah) saat pengeluaran mulai melenceng dari target.

### Metrik keberhasilan

| Metrik | Definisi | Target awal |
| --- | --- | --- |
| Frekuensi pencatatan | Pengguna aktif mencatat transaksi minimal 5 hari dalam seminggu | Diukur sejak minggu pertama, tren naik |
| Hari di bawah batas | Persentase hari berstatus hijau atau kuning per pengguna | Naik dari minggu ke minggu |
| Kecepatan input | Ketukan yang dibutuhkan untuk mencatat satu pengeluaran setelah nominal diketik | Maksimal 3 |
| Ketepatan sinkronisasi | Transaksi offline yang tersinkron tanpa duplikat setelah 24 jam offline | 100% |

> Target angka selain "maksimal 3 ketukan" dan "100% sinkron" belum ditetapkan dan perlu disepakati setelah uji coba awal.

## 4. Pengguna sasaran

**Pengguna utama**: individu dengan penghasilan rutin bulanan yang ingin menabung atau mengendalikan pengeluaran.

**Di luar sasaran MVP**: pemasukan tidak tetap (freelance), anggaran keluarga bersama, dan pengguna bisnis.

## 5. Ruang lingkup

### Dalam MVP

| Kode | Fitur | Prioritas | Estimasi |
| --- | --- | --- | --- |
| F01 | Autentikasi dan profil | P0 | 2 hari |
| F02 | Onboarding anggaran bulanan | P0 | 3 hari |
| F03 | Target keuangan (goals) | P0 | 3 hari |
| F04 | Akun/dompet | P0 | 2 hari |
| F05 | Pencatatan transaksi cepat | P0 | 4 hari |
| F06 | Kategori dan amplop | P0 | 3 hari |
| F07 | Batas harian dinamis | P0 | 5 hari |
| F08 | Transaksi berulang | P1 | 3 hari |
| F09 | Mesin saran berbasis aturan | P1 | 4 hari |
| F10 | Dashboard, notifikasi, dan laporan dasar | P1 | 5 hari |

Total sekitar 34 hari kerja untuk satu developer, belum termasuk pengujian pengguna. Angka ini asumsi awal dan belum dihitung ulang untuk PWA.

### Di luar MVP

| Fitur | Alasan ditunda | Fase |
| --- | --- | --- |
| Scan struk (OCR) | Butuh model dan penanganan kesalahan baca | 3 |
| Impor mutasi bank dan e-wallet | Format tiap bank berbeda, perlu parser per sumber | 2 |
| Mode keluarga dan anggaran bersama | Menambah model hak akses | 3 |
| Kartu kredit dan pelacakan utang | Perhitungan cicilan dan bunga | 3 |
| Multi-mata uang | Tidak dibutuhkan pengguna sasaran awal | 4 |
| Saran berbasis AI (LLM) | Aturan dulu agar angka tetap deterministik | 3 |
| Koneksi bank otomatis | Pilihan agregator di Indonesia terbatas | 4 |
| Pelacak investasi dan net worth | Di luar fokus pengendalian harian | 4 |
| Gamifikasi (streak, badge) | Diukur setelah kebiasaan dasar terbentuk | 2 |
| Aplikasi native iOS/Android | PWA dulu agar validasi lebih cepat, native dipertimbangkan bila kebutuhan perangkat terbukti | 4 |

### Asumsi dasar

- Mata uang rupiah saja, disimpan sebagai bilangan bulat tanpa desimal.
- Periode anggaran satu bulan kalender, dimulai tanggal 1 atau tanggal gajian pilihan pengguna.
- Pemasukan bulanan dianggap pasti.
- Klien web dirancang mobile-first karena dipakai terutama di ponsel, tetapi tetap bisa diakses dari desktop.

## 6. Aturan bisnis: perhitungan batas harian

Batas harian dihitung dari sisa dana fleksibel dibagi sisa hari, dan dihitung ulang setiap transaksi masuk serta setiap tengah malam.

```
F   = P - T - S
B_h = (F - U) / N
```

| Simbol | Arti |
| --- | --- |
| P | Pemasukan bulan ini (gaji dan pemasukan lain yang pasti) |
| T | Total tagihan tetap (sewa, cicilan, listrik, langganan) |
| S | Target tabungan bulan ini (dari goals aktif) |
| F | Dana fleksibel untuk belanja harian |
| U | Total belanja fleksibel yang sudah terpakai bulan ini |
| N | Sisa hari dalam periode, termasuk hari ini |
| B_h | Batas aman belanja hari ini |

**Contoh.** P = 8.000.000, T = 3.000.000, S = 1.500.000, sehingga F = 3.500.000. Di awal bulan, B_h = 3.500.000 / 30 = 116.666 (dibulatkan ke bawah ke rupiah). Di hari ke-11 dengan U = 1.400.000 dan N = 20, B_h = (3.500.000 - 1.400.000) / 20 = 105.000.

### Aturan tambahan

| No | Aturan |
| --- | --- |
| BR-1 | Pembulatan selalu ke bawah ke rupiah penuh. Sisa pecahan dibawa ke hari berikutnya. |
| BR-2 | Hanya transaksi kategori fleksibel yang menambah U. Tagihan tetap dan transfer antar akun tidak dihitung. |
| BR-3 | Jika F - U ≤ 0, maka B_h = 0 dan status langsung merah sampai periode berganti. |
| BR-4 | Sisa belanja hari ini otomatis menaikkan batas hari-hari berikutnya (carry-over), tanpa tombol manual. |
| BR-5 | Jika P - T < S, sistem menolak target dan menampilkan jumlah tabungan maksimum yang realistis. |
| BR-6 | Status warna: hijau di bawah 80% batas, kuning 80-100%, merah di atas 100%. |
| BR-7 | Zona waktu mengikuti pengaturan pengguna (default Asia/Jakarta). Pergantian hari terjadi pukul 00:00 waktu tersebut. |

## 7. Persyaratan fungsional

### F01 Autentikasi dan profil

**Cerita**: sebagai pengguna, saya ingin masuk dengan aman agar data keuangan saya tidak bisa diakses orang lain.

**Kriteria penerimaan:**
- Daftar dan masuk dengan email dan kata sandi (minimal 8 karakter), plus opsi Google Sign-In.
- Token akses berumur pendek dengan refresh token. Refresh token disimpan di cookie `HttpOnly` dan `Secure`, bukan di `localStorage`.
- Kunci aplikasi dengan PIN, atau biometrik lewat WebAuthn (passkey) bila perangkat mendukung, aktif otomatis setelah 1 menit tidak aktif.
- Profil memuat nama, zona waktu (default Asia/Jakarta), dan tanggal mulai periode anggaran.
- Hapus akun menghapus seluruh data pengguna secara permanen setelah konfirmasi.

### F02 Onboarding anggaran bulanan

**Cerita**: sebagai pengguna baru, saya ingin mengisi data dasar sekali saja dan langsung melihat batas harian saya.

**Kriteria penerimaan:**
- Alur 4 langkah: pemasukan bulanan, tagihan tetap, target tabungan, saldo awal akun.
- Tagihan tetap diisi dari daftar saran (sewa, listrik, internet, cicilan, langganan) yang boleh diubah.
- Layar ringkasan menampilkan F dan B_h sebelum pengguna menekan Mulai.
- Onboarding bisa dilewati sebagian dan dilanjutkan, tetapi batas harian baru muncul setelah pemasukan terisi.
- Anggaran bulan berikutnya dibuat otomatis dari salinan bulan lalu dan bisa diedit.

### F03 Target keuangan (goals)

**Cerita**: sebagai pengguna, saya ingin menetapkan target dan tahu berapa yang harus disisihkan.

**Kriteria penerimaan:**
- Tipe target MVP: menabung jumlah X sebelum tanggal Y, dan batas belanja bulanan.
- Kebutuhan tabungan per bulan dihitung otomatis: (X - terkumpul) / sisa bulan, dibulatkan ke atas.
- Maksimal 3 target aktif, dengan satu target utama yang dipakai di perhitungan S.
- Kemajuan target tampil sebagai persentase dan perkiraan tanggal tercapai.
- Target tidak realistis (butuh lebih dari P - T per bulan) ditolak dengan pesan jumlah maksimum.

### F04 Akun/dompet

**Cerita**: sebagai pengguna, saya ingin mencatat dari mana uang keluar agar saldo sesuai kenyataan.

**Kriteria penerimaan:**
- Tipe akun: tunai, bank, e-wallet. Kartu kredit ditunda ke pasca-MVP.
- Setiap akun punya nama, saldo awal, dan ikon.
- Transfer antar akun dicatat sebagai satu transaksi tipe transfer dan tidak masuk pengeluaran.
- Saldo akun = saldo awal + pemasukan - pengeluaran ± transfer, dan bisa dikoreksi lewat transaksi penyesuaian.
- Akun yang sudah punya transaksi tidak bisa dihapus, hanya diarsipkan.

### F05 Pencatatan transaksi cepat

**Cerita**: sebagai pengguna, saya ingin mencatat pengeluaran dalam hitungan detik.

**Kriteria penerimaan:**
- Form minimal: nominal, kategori, akun. Tanggal default hari ini dan catatan opsional.
- Papan angka khusus rupiah (input numerik dengan pemisah ribuan otomatis) dengan pintasan 5rb, 10rb, 20rb, 50rb.
- Tombol tambah di layar utama, selesai dalam maksimal 3 ketukan setelah nominal diketik.
- Setelah simpan, batas harian dan status warna diperbarui saat itu juga.
- Edit dan hapus transaksi tersedia, dan keduanya memicu hitung ulang.
- Berfungsi offline lewat service worker dan penyimpanan IndexedDB. Transaksi tersimpan lokal dan tersinkron saat koneksi kembali atau aplikasi dibuka lagi, dengan penanda unik (`client_id`) untuk mencegah duplikat.
- Pintasan "Catat pengeluaran" pada ikon aplikasi di layar utama (manifest shortcuts), bila didukung peramban.

### F06 Kategori dan amplop

**Cerita**: sebagai pengguna, saya ingin membagi dana fleksibel per kategori agar tahu pos mana yang bocor.

**Kriteria penerimaan:**
- Kategori bawaan: makan, transport, belanja harian, hiburan, kesehatan, lainnya. Pengguna bisa menambah, mengubah nama, dan mengarsipkan.
- Setiap kategori bertanda fleksibel atau tetap. Hanya kategori fleksibel yang masuk hitungan B_h.
- Jatah amplop per kategori opsional. Jika diisi, jumlah semua jatah tidak boleh melebihi F.
- Jatah yang habis menampilkan peringatan di kategori itu, tanpa memblokir pencatatan.
- Pengguna bisa memindahkan jatah antar amplop selama periode berjalan.

### F07 Batas harian dinamis

**Cerita**: sebagai pengguna, saya ingin satu angka yang memberi tahu berapa aman saya belanja hari ini.

**Kriteria penerimaan:**
- Menghitung B_h sesuai Bagian 6, dan memuat ulang setiap transaksi dibuat, diubah, atau dihapus.
- Menampilkan sisa batas hari ini, status warna, dan perbandingan dengan rencana awal.
- Cron harian (00:05 waktu pengguna) menyimpan snapshot: batas rencana, terpakai, carry-over.
- Hasil hitungan di server dan di klien web (mode offline) harus sama untuk input yang sama, dijaga dengan satu set tes bersama.
- Perubahan pemasukan, tagihan, atau target di tengah bulan menghitung ulang mulai hari itu tanpa mengubah snapshot lama.

### F08 Transaksi berulang

**Cerita**: sebagai pengguna, saya ingin tagihan dan gaji tercatat sendiri agar tidak lupa.

**Kriteria penerimaan:**
- Aturan pengulangan: bulanan pada tanggal tertentu, mingguan, atau harian.
- Transaksi dibuat otomatis oleh cron pada tanggal jatuh tempo, dengan tanda sumber otomatis.
- Pengingat 2 hari sebelum jatuh tempo untuk tagihan tetap.
- Pengguna bisa menjeda, mengubah, atau menghentikan aturan. Perubahan hanya berlaku ke depan.
- Tanggal 29-31 di bulan yang lebih pendek jatuh pada hari terakhir bulan itu.

### F09 Mesin saran berbasis aturan

**Cerita**: sebagai pengguna, saya ingin saran konkret saat pengeluaran mulai melenceng.

**Kriteria penerimaan:**
- Mesin aturan berjalan setelah snapshot harian dan setelah transaksi besar (di atas 50% batas harian).
- Setiap saran punya kode aturan, pesan, dan jumlah rupiah yang konkret.
- Maksimal 2 saran per hari, dan aturan yang sama tidak diulang dalam 3 hari.
- Pengguna bisa menandai saran sebagai berguna atau tidak, tersimpan di log saran.

**Aturan awal:**

| Kode | Kondisi | Pesan saran |
| --- | --- | --- |
| R01 | Status merah 3 hari berturut-turut | Kategori terboros naik X% minggu ini, batasi Rp Y sampai akhir pekan |
| R02 | Pemakaian hari ini di bawah 50% batas setelah pukul 18:00 | Sisa Rp X bisa ditabung atau dibawa ke besok |
| R03 | Proyeksi akhir bulan melewati F | Dengan laju sekarang tabungan kurang Rp X, kurangi Rp Y per hari |
| R04 | Tagihan besar jatuh tempo dalam 5 hari | Siapkan Rp X, batas harian turun sementara menjadi Rp Y |
| R05 | Satu kategori melewati 100% jatahnya | Amplop kategori habis, pindahkan jatah atau tahan pengeluaran kategori ini |

### F10 Dashboard, notifikasi, dan laporan dasar

**Cerita**: sebagai pengguna, saya ingin melihat kondisi keuangan sekilas dan diingatkan tepat waktu.

**Kriteria penerimaan:**
- Layar utama menampilkan batas hari ini, sisa dana bulan ini, kemajuan target utama, dan lima transaksi terakhir.
- Notifikasi lewat Web Push: peringatan saat pemakaian mencapai 80% dan 100% batas, ringkasan malam pukul 20:00, pengingat tagihan.
- Pengguna bisa mematikan tiap jenis notifikasi dan mengatur jam ringkasan.
- Di iOS (16.4 ke atas), Web Push hanya tersedia setelah aplikasi dipasang ke layar utama. Aplikasi memandu pemasangan sebelum meminta izin notifikasi.
- Laporan bulanan: pengeluaran per kategori, jumlah hari hijau/kuning/merah, tabungan tercapai vs target.
- Ekspor transaksi periode terpilih ke CSV.

## 8. Alur layar dan pengalaman pengguna

```
Masuk/daftar --> Onboarding --> BERANDA <-- Notifikasi
                                   |
        +-------------+------------+-------------+
        |             |                          |
  Catat transaksi   Target   Amplop kategori   Laporan
```

Pengguna baru melewati onboarding satu kali, lalu bekerja dari Beranda. Notifikasi membuka Beranda langsung, dan empat layar kerja dicapai dari sana.

**Prinsip UX:**
- Beranda menampilkan batas hari ini sebagai elemen terbesar, dengan warna status.
- Pencatatan transaksi dapat dicapai dalam satu ketukan dari Beranda.
- Aplikasi tetap berguna saat offline.
- Aplikasi mobile-first dan menawarkan pemasangan ke layar utama pada kunjungan berulang.

## 9. Persyaratan non-fungsional

| Area | Persyaratan |
| --- | --- |
| Keamanan | HTTPS wajib. Data dienkripsi saat disimpan. Kata sandi di-hash. Refresh token di cookie `HttpOnly`. Kunci aplikasi PIN atau WebAuthn. |
| Privasi | Hapus akun menghapus seluruh data. Kepatuhan UU PDP perlu dipastikan sejak awal. |
| Akurasi | Nominal berupa integer rupiah. Hasil B_h identik antara server dan aplikasi untuk input yang sama. |
| Keandalan | Pencatatan offline tidak boleh hilang atau terduplikasi setelah sinkronisasi. |
| Instalasi PWA | Web app manifest, ikon, dan service worker agar aplikasi bisa dipasang ke layar utama dan dibuka offline setelah kunjungan pertama. |
| Dukungan peramban | Chrome, Safari, Edge, dan Firefox versi terkini. Fitur yang tidak didukung (biometrik WebAuthn, Web Push pada iOS yang belum dipasang) turun ke alternatif: PIN dan ringkasan di Beranda. |
| Penyimpanan lokal | Aplikasi meminta penyimpanan persisten dan menandai transaksi yang belum tersinkron. |
| Posisi produk | Alat bantu perencanaan, bukan penasihat investasi. Saran tidak berisi rekomendasi produk keuangan. |
| Kinerja | Perlu ditetapkan target waktu respons API dan waktu muat Beranda setelah ada data uji. |

## 10. Arsitektur dan model data

### Komponen

- **Klien web (PWA)**: React (boilerplate `frontend-boilerplate-tsr`: Vite + TanStack Router), service worker dan IndexedDB untuk mode offline, Web Push untuk notifikasi.
- **API**: NestJS (boilerplate LazyNest), REST `/api/v1`, autentikasi Bearer token.
- **Database**: PostgreSQL.
- **Worker terjadwal** (satu proses): snapshot harian 00:05 per zona waktu, pembuatan transaksi berulang, evaluasi aturan saran, pengiriman notifikasi ringkasan.

### Tabel

Semua nominal `BIGINT` dalam rupiah, semua tabel pengguna membawa `user_id`, semua kunci utama memakai UUID agar transaksi offline bisa dibuat di peramban.

| Tabel | Kolom utama | Catatan |
| --- | --- | --- |
| users | id, email, password_hash, name, timezone, period_start_day, notification_settings (JSONB) | Satu baris per pengguna |
| accounts | id, user_id, name, type (cash/bank/ewallet), opening_balance, archived_at | Diarsipkan, tidak dihapus |
| categories | id, user_id, name, kind (fixed/flexible), monthly_limit, archived_at | Jatah amplop opsional |
| budgets | id, user_id, period_start, period_end, income, fixed_total, savings_target | Satu baris per periode |
| goals | id, user_id, type, target_amount, saved_amount, deadline, is_primary | Maksimal 3 aktif per pengguna |
| transactions | id, user_id, account_id, category_id, type (expense/income/transfer), amount, note, occurred_at, source, client_id | `client_id` unik per pengguna untuk mencegah duplikat sinkronisasi |
| recurring_rules | id, user_id, template, frequency, day_of_period, next_run_at, paused_at | Template menyimpan akun, kategori, nominal |
| daily_snapshots | user_id, date, planned_limit, spent, carry_over, status | Kunci utama gabungan (user_id, date) |
| advice_log | id, user_id, rule_code, message, shown_at, feedback | Dasar untuk menyetel aturan |
| push_subscriptions | id, user_id, endpoint, keys, user_agent, created_at | Langganan Web Push per peramban, satu pengguna bisa punya beberapa |

**Indeks penting**: `transactions(user_id, occurred_at)`, `transactions(user_id, category_id, occurred_at)`, dan unik pada `transactions(user_id, client_id)`.

**Aturan integritas**: transaksi bertipe transfer membutuhkan dua akun dan tidak punya kategori. Nominal selalu positif, arah ditentukan oleh tipe. Penghapusan transaksi memakai soft delete (`deleted_at`) agar sinkronisasi offline bisa mengenali penghapusan.

### Endpoint API

REST berawalan `/api/v1`, JSON, Bearer token pada semua endpoint kecuali `auth`.

| Fitur | Metode dan path | Fungsi |
| --- | --- | --- |
| F01 | POST /auth/register, /auth/login, /auth/refresh | Daftar, masuk, perpanjang token |
| F01 | GET, PATCH, DELETE /me | Profil dan hapus akun |
| F02 | PUT /budgets/current | Isi atau ubah anggaran periode berjalan |
| F02 | GET /budgets/current | Anggaran beserta F dan B_h |
| F03 | GET, POST /goals; PATCH, DELETE /goals/:id | Kelola target |
| F04 | GET, POST /accounts; PATCH /accounts/:id | Kelola akun, arsipkan lewat PATCH |
| F05 | GET, POST /transactions; PATCH, DELETE /transactions/:id | Kelola transaksi, filter tanggal, kategori, akun |
| F05 | POST /sync/transactions | Kirim batch transaksi offline, balasan memuat status per `client_id` |
| F06 | GET, POST /categories; PATCH /categories/:id | Kelola kategori dan jatah amplop |
| F07 | GET /daily-limit?date= | Batas, terpakai, sisa, status, rincian hitungan |
| F08 | GET, POST /recurring; PATCH, DELETE /recurring/:id | Kelola aturan berulang |
| F09 | GET /advice; POST /advice/:id/feedback | Saran aktif dan umpan balik |
| F10 | GET /dashboard | Ringkasan layar utama dalam satu panggilan |
| F10 | GET /reports/monthly?period=; GET /exports/transactions.csv | Laporan dan ekspor |
| F10 | PUT /me/notification-settings; POST, DELETE /me/push-subscriptions | Preferensi notifikasi dan langganan Web Push |

**Konvensi**: nominal integer rupiah, waktu ISO 8601 dengan offset, format respons dan error mengikuti LazyNest (lihat DECISIONS D-13).

## 11. Rencana rilis

| Sprint | Isi |
| --- | --- |
| 0 | Fondasi repo (LazyNest, boilerplate FE), dokumen, keputusan |
| 1 | F01 autentikasi, F04 akun, F06 kategori, `budget-engine` + fixtures bersama, kerangka PWA |
| 2 | F02 onboarding, F03 target, F05 pencatatan cepat termasuk mode offline |
| 3 | F07 batas harian (endpoint, snapshot worker), F08 transaksi berulang |
| 4 | F09 mesin saran, F10 dashboard, notifikasi, laporan. Ditutup uji coba dengan 5-10 pengguna |

### Kriteria rilis

- Perhitungan B_h lulus seluruh tes unit, termasuk akhir bulan, pergantian periode, dan perubahan pemasukan di tengah bulan.
- Pencatatan transaksi dalam 3 ketukan terbukti di uji pengguna.
- Data tersinkron benar setelah 24 jam offline.
- Aplikasi bisa dipasang ke layar utama di Chrome Android dan dibuka offline setelah kunjungan pertama.

## 12. Risiko dan mitigasi

| Risiko | Dampak | Mitigasi |
| --- | --- | --- |
| Pengguna berhenti mencatat karena input terasa lambat | Batas harian tidak akurat, produk tidak berguna | Papan angka rupiah, pintasan nominal, maksimal 3 ketukan, pengingat catat transaksi |
| Perhitungan di server dan klien web berbeda | Angka yang dilihat pengguna tidak konsisten | Satu set tes bersama untuk kedua sisi, snapshot harian sebagai acuan |
| Batas terlalu ketat sehingga pengguna menyerah | Retensi turun | Status kuning sebagai zona peringatan, carry-over otomatis, evaluasi ambang setelah uji coba |
| Transaksi duplikat atau hilang saat sinkronisasi offline | Saldo dan batas salah | `client_id` unik, soft delete, status per transaksi di balasan sinkronisasi |
| Data keuangan bocor | Kerugian pengguna dan reputasi | Enkripsi, cookie `HttpOnly`, kunci aplikasi, tanpa menyimpan kredensial bank |
| Web Push di iOS hanya untuk aplikasi yang dipasang ke layar utama | Sebagian pengguna iOS tidak menerima peringatan | Panduan pemasangan di onboarding, ringkasan di Beranda sebagai pengganti saat notifikasi tidak aktif |
| Peramban dapat membersihkan penyimpanan lokal | Transaksi offline yang belum tersinkron bisa hilang | Minta penyimpanan persisten, sinkron segera saat online, tampilkan penanda "belum tersinkron" |

## 13. Glosarium

| Istilah | Arti |
| --- | --- |
| Batas harian (B_h) | Jumlah maksimum belanja fleksibel yang aman untuk hari ini |
| Dana fleksibel (F) | Pemasukan dikurangi tagihan tetap dan target tabungan |
| Amplop | Jatah dana fleksibel untuk satu kategori |
| Carry-over | Sisa batas hari ini yang menaikkan batas hari berikutnya |
| Snapshot harian | Catatan batas rencana, terpakai, dan status per hari |
| Kategori fleksibel | Kategori yang dihitung dalam batas harian |
| Kategori tetap | Kategori tagihan tetap yang tidak dihitung dalam batas harian |
| PWA | Web app progresif: situs web yang bisa dipasang ke layar utama dan berjalan offline |
| Service worker | Skrip di peramban yang menyimpan aset dan menangani mode offline serta Web Push |
