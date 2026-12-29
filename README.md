# 4YOUFREEBOT — GitHub-ready source

Website dan backend Node.js untuk pairing WhatsApp multi-user.

## Aturan akses yang disiapkan
- Free: maksimal 5 nomor WhatsApp terhubung per akun.
- Premium: tanpa batas paket; tetap bergantung pada kapasitas server.
- Setiap nomor mendapat direktori sesi terpisah.
- Pengguna hanya dapat melihat dan menghapus sesi miliknya.
- Premium otomatis hanya diberikan ke alamat `ADMIN_EMAIL` saat pendaftaran. Pembelian Rp6.000 belum diverifikasi otomatis; admin harus mengelola upgrade dengan proses server yang aman sebelum membuka layanan berbayar.

## Isi
- `public/index.html` — tampilan website.
- `src/server.js` — API Express dan pairing Baileys.
- `.env.example` — contoh konfigurasi tanpa rahasia.
- `.gitignore` — mengecualikan `.env`, data akun, sesi WhatsApp, dan `node_modules`.

## Jalankan lokal
1. Pasang Node.js 20 atau lebih baru.
2. Salin `.env.example` menjadi `.env`.
3. Isi `ADMIN_EMAIL` dan ganti `SESSION_SECRET` dengan nilai acak panjang.
4. Jalankan:
   ```bash
   npm install
   npm start
   ```
5. Buka `http://localhost:3000`.

## Upload ke GitHub
1. Buat repository baru bernama `4YOUFREEBOT`.
2. Ekstrak ZIP ini.
3. Upload isi folder ke repository (bukan folder ZIP-nya).
4. Pastikan `.env`, `auth_info/`, `data/`, dan `node_modules/` tidak diunggah.

## Hosting
GitHub hanya menyimpan source code. GitHub Pages tidak dapat menjalankan server Node.js/Baileys. Backend perlu dijalankan pada VPS atau hosting Node.js yang mendukung koneksi keluar dan penyimpanan disk permanen. Website dan API pada paket ini disajikan dari server yang sama.

## PENTING — status integrasi
Paket ini adalah **starter source untuk GitHub**, bukan layanan yang sudah online atau sudah diuji dengan akun WhatsApp produksi. Halaman HTML yang disertakan masih merupakan halaman pairing awal dan belum memiliki form akun/login serta pemanggilan endpoint API. API backend sudah menyediakan register, login, pairing, daftar sesi, dan logout, tetapi UI perlu disambungkan sebelum dipakai pengunjung.
Selain itu, pemulihan sesi otomatis setelah restart, verifikasi email, rate limiting, admin panel upgrade Premium, audit log, dan pengujian beban belum dibuat. Jangan menganggap pairing aktif sebelum backend benar-benar dijalankan dan diuji.

Baileys merupakan library tidak resmi. Gunakan hanya akun WhatsApp milik sendiri/yang pengguna berwenang hubungkan, patuhi ketentuan WhatsApp, dan jangan mengirim pesan massal atau pesan yang tidak diminta. Jangan pernah meminta pengguna membagikan OTP atau kode pairing kepada admin.
