# TermiDash Commodity Auto Sync (Apps Script — Setiap 2 Jam / Harian)

Cron job Google Apps Script untuk menarik data komoditas **CD** dan **PIBK** secara otomatis **setiap 2 jam (termasuk Hari H / real-time)** atau harian pukul **09:00 WIB (`Asia/Jakarta`)** langsung dari API PATOPS (`patops.bcsoetta.org`) ke **TermiDash Commodity Live Database** (tab `COMMODITY`), sekaligus otomatis memperbarui Drive Fast Index API.

## Cara Kerja
1. **Login SSO PATOPS langsung lewat HTTP (`UrlFetchApp`):** tidak butuh Chrome/Selenium, tidak butuh VPS/server, dan password disimpan aman di **Script Properties** (bukan di kode).
2. **Mode Otomatis Setiap 2 Jam (`H-2` s.d. Hari Ini — Direkomendasikan):**
   - Menarik dokumen CD & PIBK dari 2 hari terakhir hingga **Hari Ini (Hari H)** setiap 2 jam (12×/hari), plus catch-up otomatis hingga 14 hari jika ada jeda.
   - **Deteksi perubahan pintar (`NO_CHANGE`):** bila tidak ada dokumen baru atau perubahan status/BPPM dibanding 2 jam sebelumnya (mis. dini hari), script otomatis melewati penulisan ulang sheet & rebuild Drive index agar sangat hemat kuota.
   - Sangat ringan: rata-rata hanya **2–4 request HTTP (±10–25 detik)** per eksekusi (~5–6 menit/hari dari kuota 90 menit/hari).
3. **Idempoten & Terformat Rapi:**
   - Baris lama untuk dokumen yang ditarik ulang dihapus lalu disisipkan ulang versi terbarunya di bagian atas sheet (terurut tanggal terbaru di atas).
   - Kolom `B` (No Dokumen), `F` (Identitas), `O` (No BPPM), dan `P` (HS Code) diformat teks (`@`) sebelum ditulis agar leading zero tidak hilang.
   - Setiap eksekusi dicatat ke tab **`SYNC_LOG`** dan mengirim email alert jika gagal.

## Target Spreadsheet
- **TermiDash Commodity Live Database:** `1GeGoi9fRN2q2tYO6aU0V-ZfAbDBU00wLdTWgjO9ks-c` (tab `COMMODITY` + `SYNC_LOG` + `AUDIT_LOG`)

## Cara Pemasangan (Sekali Saja)
1. Buka spreadsheet **TermiDash Commodity Live Database**:
   `https://docs.google.com/spreadsheets/d/1GeGoi9fRN2q2tYO6aU0V-ZfAbDBU00wLdTWgjO9ks-c/edit`
2. Klik **Extensions → Apps Script**.
3. Di menu kiri klik **Project Settings (ikon gerigi)** → centang **"Show `appsscript.json` manifest file in editor"** (dan pastikan zona waktu `(GMT+07:00) Jakarta`).
4. Kembali ke **Editor (`< >`)**:
   - Tempel [`appsscript.json`](./appsscript.json) ke file `appsscript.json`.
   - Ganti nama `Code.gs` menjadi **`PatopsCommoditySync.gs`** dan tempel isi [`PatopsCommoditySync.gs`](./PatopsCommoditySync.gs).
   - Klik **`+` → Script**, beri nama **`PatopsFlatten`** (`PatopsFlatten.gs`), lalu tempel isi [`PatopsFlatten.gs`](./PatopsFlatten.gs).
   - Klik **`+` → Script**, beri nama **`CommodityApiProxy`** (`CommodityApiProxy.gs`), lalu tempel isi [`CommodityApiProxy.gs`](./CommodityApiProxy.gs).
   - Simpan semua (`Ctrl+S`).
5. **Refresh** halaman spreadsheet **TermiDash Commodity Live Database** (±5 detik) hingga muncul menu **`TermiDash Commodity`** di sebelah kanan `Help`.
6. **Setup Cron Sync PATOPS** (dari menu `TermiDash Commodity`):
   1. Klik **Atur Login PATOPS...** → masukkan username & password PATOPS Anda (tersimpan aman di Script Properties).
   2. Klik **Tes Koneksi PATOPS** → pastikan muncul popup total dokumen CD & PIBK.
   3. Klik **Sync Cepat Sekarang (H-2 s.d. Hari Ini)** → tes tarik & cek hasilnya di tab `COMMODITY` dan `SYNC_LOG`.
   4. Klik **Pasang Cron Otomatis (Setiap 2 Jam)** *(atau **Pasang Cron Harian (09:00 WIB)** jika hanya ingin pagi saja)* → cek ikon **Triggers (jam)** di Apps Script untuk memastikan trigger `syncPatopsEvery2Hours` sudah aktif.

## Pemasangan Private Web API Proxy (Keamanan Data Sensitif & Kecepatan Tinggi)
Agar spreadsheet **TermiDash Commodity Live Database** bisa dikunci menjadi **Restricted (Private)** sekaligus tetap cepat (~0,5–1,8 detik):
1. Dari menu **`TermiDash Commodity`** di Google Sheets, klik **Atur Login Web API (Commodity & Cari Penumpang)...** → masukkan username (`PabeanTerminal`) dan password akses web Anda. Kredensial langsung di-hash + salt dan disimpan di **Script Properties** (tidak pernah ada di GitHub maupun browser).
2. Klik menu **`TermiDash Commodity → Bangun Index Cepat API Sekarang`** (tunggu ~10–20 detik sekali saja). Script akan membuat 2 file indeks terkompresi privat (`.json.gz`) di Google Drive Anda sehingga request web tidak perlu membuka spreadsheet 70.000 baris setiap kali. Setelah itu cron harian 09:00 WIB otomatis memperbarui indeks setiap pagi.
3. Buka **Extensions → Apps Script**, klik tombol biru **Deploy → New deployment** (atau **Manage deployments → Edit → New version** bila sudah pernah deploy):
   - **Select type (ikon gerigi):** `Web app`
   - **Description:** `TermiDash Commodity Private API`
   - **Execute as:** `Me (email Anda)`
   - **Who has access:** `Anyone`
   - Klik **Deploy** → salin **Web app URL** (`https://script.google.com/macros/s/.../exec`).
4. Tempel URL Web app tersebut ke konstanta `COMMODITY_API_URL` di [`js/auth.js`](../js/auth.js).
5. **Kunci Spreadsheet:** Klik tombol **Share** di Google Sheet **TermiDash Commodity Live Database** → ubah *General access* dari *Anyone with the link* menjadi **Restricted (Hanya orang yang ditambahkan)**.
6. Audit log dibuffer cepat tanpa memperlambat login/pencarian, dan otomatis di-flush ke tab privat **`AUDIT_LOG`** setiap cron harian (atau kapan saja lewat menu **Flush Audit Log ke Sheet**). Bila perlu memutus semua sesi aktif, klik **Putus Semua Sesi Web API**.

> **Catatan backfill histori (2020–2026):** Apps Script dibatasi 6 menit/eksekusi sehingga dirancang untuk **sync harian / rentang mingguan**. Untuk backfill penuh 515 halaman pertama kali (termasuk seluruh histori PIBK 2020–2026), jalankan sekali saja notebook [`scripts/TermiDash_Commodity_Colab.ipynb`](../scripts/TermiDash_Commodity_Colab.ipynb) di Google Colab; setelah itu Apps Script otomatis menjaga data tetap ter-update setiap pagi.
