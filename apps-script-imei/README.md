# TermiDash IMEI Private API & Excel Merge Proxy

Backend Google Apps Script untuk **TermiDash IMEI Live Database** (`1SxWVj34vsLG1CSLbE79u_GdlKboQOxKjJhQCoHICaps`) yang memungkinkan:
- **Spreadsheet tetap Restricted (Private)** — data paspor, nama penumpang, dan NIP petugas tidak pernah terbuka lewat link publik.
- **Upload Excel bulanan / mingguan / harian langsung dari TermiDash** — otomatis **merge anti-duplikat** ke tab `DATA REKAM IMEI` & `DATA PENETAPAN REGIM`, otomatis hitung ulang `REKAP`, dan otomatis memperbarui Drive Fast Index agar semua perangkat (HP/laptop lain) langsung sinkron.
- **Autentikasi server-side + `AUDIT_LOG`** — samakan username & password dengan Commodity (`PabeanTerminal`) agar **1× login langsung membuka Commodity, Cari Penumpang, dan Data IMEI sekaligus**.

## Cara Pemasangan (Sekali Saja — ±2 Menit)
1. Buka **TermiDash IMEI Live Database**:
   `https://docs.google.com/spreadsheets/d/1SxWVj34vsLG1CSLbE79u_GdlKboQOxKjJhQCoHICaps/edit`
   *(Pastikan izin Share tetap **Restricted**!)*
2. Klik **Extensions → Apps Script**.
3. Di menu kiri klik **Project Settings (ikon gerigi)** → centang **"Show `appsscript.json` manifest file in editor"** (zona waktu `(GMT+07:00) Jakarta`).
4. Kembali ke **Editor (`< >`)**:
   - Tempel [`appsscript.json`](./appsscript.json) ke `appsscript.json`.
   - Ganti nama `Code.gs` menjadi **`ImeiApiProxy.gs`** dan tempel isi [`ImeiApiProxy.gs`](./ImeiApiProxy.gs).
   - Simpan semua (`Ctrl+S`).
5. **Refresh** halaman spreadsheet **TermiDash IMEI Live Database** hingga muncul menu **`TermiDash IMEI`** di kanan `Help`.
6. Dari menu **`TermiDash IMEI`**:
   1. Klik **Atur Login Web API...** → masukkan **username & password yang sama** dengan Commodity (`PabeanTerminal` / password Anda).
   2. Klik **Bangun Index Cepat & Update REKAP** → tunggu ±15 detik sampai selesai (setujui izin Google Drive & Sheets saat diminta pertama kali).
7. Kembali ke **Apps Script**, klik **Deploy → New deployment** → pilih tipe **Web app**:
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
   - Klik **Deploy** → salin **Web app URL** (`https://script.google.com/macros/s/.../exec`), lalu kirimkan ke chat (atau tempel ke `IMEI_API_URL` di [`js/auth.js`](../js/auth.js)).
