# JSY Family — Violence District Watchlist

Aplikasi komunitas berbasis React, Vite, dan Tailwind CSS untuk menelusuri laporan Ranked Violence District. Dengan konfigurasi Supabase, laporan dan Activity log tersimpan bersama di database cloud; tanpa konfigurasi tersebut, development lokal memakai CSV awal dan localStorage browser.

## Menjalankan aplikasi

1. Pastikan Node.js 18+ dan npm tersedia.
2. Dari folder proyek, jalankan `npm install`.
3. Jalankan `npm run dev`, lalu buka URL yang dicetak Vite (biasanya `http://localhost:5173`).
4. Untuk build produksi, jalankan `npm run build`; pratinjau hasilnya dengan `npm run preview`.

## Database bersama (Supabase)

1. Buat proyek Supabase dan jalankan seluruh [supabase/schema.sql](./supabase/schema.sql) lewat SQL Editor.
2. Pada Authentication → Providers, aktifkan Email dan Anonymous sign-ins. Pengguna mendaftar/masuk dengan email; Guest memakai sesi anonim Supabase.
3. Salin `.env.example` menjadi `.env.local` untuk development. Isi `VITE_SUPABASE_URL` dan `VITE_SUPABASE_ANON_KEY`; untuk menjalankan fungsi cloud lokal juga isi `SUPABASE_SERVICE_ROLE_KEY`. Nilai kosong membuat aplikasi tetap memakai localStorage dan menampilkan status mode lokal.
4. Di Netlify, set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `OWNER_PIN`, dan `OWNER_SESSION_SECRET` di Environment Variables. URL/anon key `VITE_*` memang publik; service role key, PIN, dan session secret harus server-only dan tidak boleh memakai prefix `VITE_`.
5. Deploy. Ketika tabel kosong, Netlify Function membaca CSV awal dan mengimpor tepat 343 entri sekali saja. Database mengunci proses seed agar pembukaan bersamaan tidak membuat duplikat. Realtime Supabase menyegarkan Watchlist dan Activity log bagi semua pengguna.

`netlify.toml` mengatur build `npm run build`, publish `dist`, Netlify Functions di `netlify/functions`, dan SPA fallback. Vite menyalin seluruh isi `public/` ke `dist/`.

### Peran dan keamanan

- **Guest:** autentikasi anonim Supabase; dapat membuat, mengedit, dan menghapus hanya entri dengan `user_id` sesi Guest tersebut.
- **User:** register/masuk dengan email dan password Supabase; dapat mengelola entri miliknya sendiri.
- **Owner:** masuk dengan username `Aether` dan PIN dari `OWNER_PIN`. Function memverifikasi PIN dan menerbitkan sesi Owner bertanda tangan yang kedaluwarsa setelah satu jam. Owner dapat mengelola semua entri, verifikasi, reset CSV, dan ekspor.
- Seluruh mutasi melewati Netlify Function dan RPC database transaksional yang mencatat tambah, edit, rename USN, hapus, verifikasi, dan reset ke `activity_logs`. `service_role` hanya dipakai di server.
- Sesi user/Guest yang tersimpan di browser dikelola Supabase Auth. Akun lama yang hanya tersimpan di localStorage tidak otomatis dipindahkan; database cloud dimulai dari 343 CSV awal. Mode tanpa konfigurasi cloud tetap memakai data localStorage yang ada.

Untuk development tanpa environment Supabase, tombol login/register lokal demo tetap tersedia. PIN Owner lokal memakai fallback development `AetherVD2026!` kecuali `OWNER_PIN` ditetapkan pada `.env.local`.

Laporan komunitas bukan vonis. Verifikasi link bukti dan konteks sebelum mengambil kesimpulan.
