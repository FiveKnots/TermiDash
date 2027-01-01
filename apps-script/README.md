# TermiDash Daily Sync (Cron Job 09:00 WIB — H-1)

Script Google Apps Script untuk menarik data penerimaan secara otomatis setiap hari pukul **09:00 WIB (`Asia/Jakarta`)** dari spreadsheet input admin ke **TermiDash Live Database 2026**.

## Cara Kerja

1. **Hanya menarik data H-1 (plus catch-up otomatis):**
   - Pada pukul 09:00 WIB hari H, script menarik semua baris di tab `MASTER` milik sheet input admin dengan `Tgl Laporan == H-1`.
   - **Data hari H sengaja tidak ditarik** karena penerimaan hari berjalan masih berlangsung dan belum lengkap.
   - Jika ada hari yang terlewat (mis. trigger sempat gagal kemarin), script otomatis melakukan **catch-up** dari tanggal terakhir di Live DB sampai `H-1` (maks. 14 hari per eksekusi).
2. **Idempoten (Replace per Tanggal):**
   - Jika tanggal `H-1` sudah memiliki baris parsial di Live DB, baris lama untuk tanggal tersebut dihapus lalu diganti dengan data lengkap yang sudah dibersihkan.
   - **Pengaman:** jika sheet admin tidak memiliki baris valid untuk suatu tanggal, baris lama di Live DB **tidak akan dihapus** (status `NO_DATA` dicatat di log).
3. **Pembersihan & Deduplikasi Otomatis (`Cleaner.gs`):**
   - Menggunakan aturan pembersihan yang sama persis dengan migrasi awal: normalisasi tanggal (`YYYY-MM-DD`), perbaikan typo tahun & tertukar `DD/MM`, konversi angka `Rp...` menjadi integer, normalisasi typo Nomor Dokumen/BPPM/Jenis Dokumen/Jenis Split/Bank, serta deduplikasi terhadap seluruh data Live DB.
   - **Privasi:** hanya 17 kolom skema bersih (`A:Q`) yang disalin. Kolom `KETERANGAN`, `Nama Penumpang`, dan `Nomor Paspor` (`R:T`) diabaikan.
   - Kolom `C` (Nomor Dokumen) dan `D` (Nomor BPPM/BILLING) diformat teks (`@`) sebelum ditulis agar leading zero dan nomor BPPM 15 digit tidak berubah.
4. **Audit Log & Notifikasi:**
   - Setiap eksekusi dicatat di tab **`SYNC_LOG`** pada spreadsheet Live DB (waktu WIB, mode, tanggal, jumlah baris dihapus/ditulis, total penerimaan, duplikat, durasi, catatan).
   - Jika terjadi error, notifikasi email otomatis dikirim ke pemilik script (`NOTIFY_ON_ERROR: true`).

## Konfigurasi Spreadsheet

| Peran | Spreadsheet ID | Tab |
|---|---|---|
| **Source 2027 (Input Admin Aktif)** | `15SLPKsTHTOUyPyEmkolsqQ1ch2B3_FX3uRVuPw26C0Q` | `MASTER` |
| **Source 2026 (Arsip Lintas Tahun)** | `1GGx3PihucGb9RvPCin_dIH8RUZ_qSlfYlK9nwKZDMKk` | `MASTER` |
| **Target (Live Database)** | `1dUIvBnnjXMEcOBiQ5_L9erWePzIduBmsAhVRNLLOIVM` | `MASTER` (+ `SYNC_LOG`) |

> **Prasyarat akses:** akun Google yang memasang trigger harus memiliki akses **Editor** pada spreadsheet Live Database dan minimal **Viewer** pada spreadsheet input admin.

## Cara Pemasangan (Sekali Saja)

1. Buka spreadsheet **TermiDash Live Database 2026**:
   `https://docs.google.com/spreadsheets/d/1dUIvBnnjXMEcOBiQ5_L9erWePzIduBmsAhVRNLLOIVM/edit`
2. Klik menu **Extensions → Apps Script**.
3. Di menu kiri Apps Script, klik **Project Settings** (ikon gerigi), lalu centang **"Show `appsscript.json` manifest file in editor"**.
4. Kembali ke tab **Editor** (`< >`):
   - Buka **`appsscript.json`**, ganti isinya dengan [`appsscript.json`](./appsscript.json).
   - Ganti nama `Code.gs` menjadi **`DailySync.gs`** dan tempel isi [`DailySync.gs`](./DailySync.gs).
   - Klik tombol **`+` → Script**, beri nama **`Cleaner`** (`Cleaner.gs`), dan tempel isi [`Cleaner.gs`](./Cleaner.gs).
   - Klik **Save** (`Ctrl+S`).
5. Pada dropdown fungsi di toolbar atas, pilih **`installDailyTrigger`**, lalu klik **Run**.
6. Saat diminta izin (**Authorization required**):
   - Klik **Review permissions** → pilih akun Google Anda → jika muncul peringatan *Google hasn't verified this app*, klik **Advanced → Go to ... (unsafe) → Allow**.
7. Cek menu **Triggers** (ikon jam di sisi kiri): pastikan muncul trigger **`syncHMinus1`** dengan jadwal **Time-driven · Day timer · 9am to 10am** (zona waktu `Asia/Jakarta`).
   > Catatan: Google Apps Script menjalankan time-driven trigger dalam jendela sekitar ±15 menit dari pukul 09:00 WIB (`nearMinute(0)`).

## Menu Manual di Google Sheets

Setelah halaman spreadsheet Live DB di-refresh, akan muncul menu baru **`TermiDash Sync`** di toolbar atas:

- **Sync H-1 Sekarang** — menjalankan `syncHMinus1()` kapan saja secara manual.
- **Sync Tanggal Tertentu...** — backfill/re-sync satu tanggal (`YYYY-MM-DD`) dengan tetap menjaga urutan kronologis.
- **Pasang Cron Harian (09:00 WIB)** / **Hapus Cron Harian** — kelola jadwal otomatis.
- **Ganti Source Sheet ID...** — ganti ID spreadsheet input admin tanpa mengedit kode (berguna saat pergantian semester/tahun, mis. pindah ke *PENERIMAAN TERMINAL SMT 1 2027*).

Untuk backfill beberapa hari sekaligus, jalankan fungsi `syncDateRange('YYYY-MM-DD', 'YYYY-MM-DD')` langsung dari editor Apps Script.
