# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Pimpinan / pejabat struktural (primary):** memeriksa realisasi penerimaan harian H-1 pada pagi hari (terutama melalui HP dan desktop), membaca ringkasan eksekutif cepat, serta membagikan brief/laporan rapat pimpinan.
- **Tim analis & pelaksana terminal:** mengeksplorasi tren penerimaan lintas periode, membandingkan performa Terminal 3 vs Terminal 2F, melakukan profiling komoditas serta indikasi jastip dari data CD/PIBK PATOPS, dan mengekspor laporan PDF/Excel/CSV.
- **Admin operasional:** memverifikasi hasil sinkronisasi harian dari sheet input admin dan memastikan kelengkapan data penerimaan H-1.

## Product Purpose

TermiDash adalah dashboard monitoring penerimaan dan intelijen komoditas untuk Terminal 3 dan Terminal 2F KPU Bea dan Cukai Tipe C Soekarno-Hatta. Produk ini mengubah data transaksi kepabeanan mentah yang tersimpan di Google Sheets menjadi ringkasan eksekutif H-1 yang langsung terbaca, laporan siap kirim (PDF & brief WhatsApp), serta alat profiling komoditas dan indikasi jastip.

Keberhasilan produk diukur dari dua hal utama:
1. Seberapa cepat pimpinan dan tim memperoleh gambaran akurat penerimaan H-1 beserta ekspor laporan eksekutif (PDF / brief WA) tanpa olah manual.
2. Kemudahan mendeteksi pola komoditas bernilai tinggi, HS code dominan, pelabuhan asal utama, dan indikasi penumpang berulang (jastip) dari data gabungan CD & PIBK PATOPS.

## Positioning

Satu antarmuka web statis tanpa backend maupun login yang membaca langsung dua database Google Sheets live (penerimaan 107rb+ transaksi dan komoditas 70rb+ item CD/PIBK PATOPS), diperbarui otomatis setiap pukul 09:00 WIB untuk data H-1, dengan 6 template laporan eksekutif dan format brief WhatsApp yang spesifik terhadap struktur kepabeanan Soekarno-Hatta.

## Operating Context

- **Ritme operasional harian:** admin menyelesaikan input penerimaan pada pukul 09:00 WIB keesokan harinya; cron Apps Script menarik dan membersihkan data H-1 (mengabaikan hari H yang belum lengkap) ke database live. Landing default menampilkan **Hari Terakhir** agar pantauan pagi langsung fokus.
- **Perangkat & lingkungan:** diakses secara rutin dari ponsel (mobile browser) oleh pimpinan saat mobilitas maupun dari desktop kantor saat rapat dan analisis.
- **Alur kerja laporan:** ekspor langsung ke PDF resmi (6 template eksekutif berorientasi A4 portrait/landscape dengan opsi Key Insights dan blok tanda tangan), Excel (`.xlsx`), CSV, serta salin teks brief WhatsApp untuk grup pimpinan.
- **Sumber data:** `TermiDash Live Database 2026` (tab `MASTER`, 17 kolom penerimaan bersih tanpa PII penumpang) dan `TermiDash Commodity Live Database` (tab `COMMODITY`, 23 kolom gabungan CD & PIBK PATOPS), serta Knowledge Repo berbasis JSONBin.

## Capabilities and Constraints

- **Fitur inti:**
  - `Executive Overview`: filter preset (`Hari Terakhir`, `7 Hari`, `30 Hari`, `Bulan Terakhir`, `SMT 1`, `SMT 2`, `YTD 2026`), rentang tanggal, terminal (`T3`/`T2`), jenis dokumen (`IMEI`, `PIBK`, `CD`, `EKSPOR`), panel Key Insights otomatis, KPI utama, proporsi dokumen, tren 14 hari, breakdown, brief WhatsApp harian, dan tabel transaksi terpaginasi.
  - `Deep Analysis`: perbandingan periode (hari/minggu/bulan), perbandingan Terminal 3 vs 2F, distribusi kanal pembayaran, tren bulanan 6 bulan terakhir, dan Top 10 hari tertinggi/terendah.
  - `Reports & Export`: 6 template laporan eksekutif dengan pratinjau langsung, unduh PDF/Excel/CSV, dan salin brief WA.
  - `Knowledge Repo`: pengelolaan tautan SOP, peraturan, dan referensi internal.
  - `Commodity`: lazy-load data gabungan CD & PIBK PATOPS dengan filter tanggal/jenis/pencarian, Top HS Code, Top Origin Port, tabel profiling penumpang berulang (indikasi jastip `≥3×`), breakdown item nilai pabean & estimasi BM, serta ekspor Excel/CSV.
- **Batasan teknis & operasional:**
  - Tetap ringan sebagai aplikasi web statis tanpa server backend maupun sistem login, membaca langsung ekspor CSV Google Sheets publik (`Anyone with the link → Viewer`).
  - Wajib mendukung perangkat mobile secara ergonomis tanpa elemen tumpang tindih atau horizontal overflow.
  - Menjaga privasi data pribadi (PII) penumpang: database penerimaan live dan laporan ekspor eksekutif tidak boleh mengekspos Nama Penumpang maupun Nomor Paspor.
  - Menjaga akurasi format angka IDR, leading zero pada Nomor Dokumen/BPPM/HS Code, dan istilah baku kepabeanan (`CD`, `IMEI`, `PIBK`, `EKSPOR`, `BM`, `PPN`, `PPH`, `BK`, `BPPM`, `SPPB`, `T3`, `T2F`).

## Brand Commitments

- **Nama produk:** `TermiDash`
- **Identitas instansi:** `KPU Bea dan Cukai Tipe C Soekarno-Hatta · Terminal 3 & 2F`
- **Bahasa & nada:** Bahasa Indonesia resmi-eksekutif, ringkas, berbasis angka, dan konsisten dengan terminologi Direktorat Jenderal Bea dan Cukai.
- **Aset yang ada:** favicon & ikon web app (`assets/favicon.svg`, `assets/icon-192.png`, `assets/icon-512.png`, `assets/apple-touch-icon.png`, `favicon.ico`, `manifest.webmanifest`).

## Evidence on Hand

- Data penerimaan live 2026: 107.053 transaksi bersih pada Google Sheet `1dUIvBnnjXMEcOBiQ5_L9erWePzIduBmsAhVRNLLOIVM` (tab `MASTER`), sinkronisasi otomatis via `apps-script/DailySync.gs` & `apps-script/Cleaner.gs`.
- Data komoditas live CD + PIBK PATOPS: 70.811+ item pada Google Sheet `1GeGoi9fRN2q2tYO6aU0V-ZfAbDBU00wLdTWgjO9ks-c` (tab `COMMODITY`), sinkronisasi harian via `apps-script-commodity/PatopsCommoditySync.gs` & backfill via `scripts/TermiDash_Commodity_Colab.ipynb`.
- Aplikasi aktif di `index.html`, `css/styles.css`, dan modul `js/` (`main.js`, `api.js`, `utils.js`, `charts.js`, `reports.js`, serta `js/views/`).
- Tidak ada angka target APBN/penerimaan resmi yang disematkan di repo — jangan mengarang target atau benchmark yang tidak berasal dari data live.

## Product Principles

1. **H-1 dulu, detail menyusul:** tampilan awal langsung menjawab performa hari terakhir dan key insights sebelum pengguna menggali tabel atau rentang lebih luas.
2. **Siap pakai di HP saat pagi hari:** setiap kontrol, angka, grafik, dan aksi ekspor harus nyaman dibaca dan disentuh di layar ponsel tanpa perlu zoom atau geser horizontal halaman.
3. **Kredibilitas data kepabeanan:** angka penerimaan, tarif, dan nomor dokumen/BPPM harus presisi, konsisten antar-tab dan ekspor PDF/Excel, serta bebas dari angka rekaan.
4. **Ringan tanpa infrastruktur berat:** pertahankan arsitektur statis + Google Sheets + Apps Script agar mudah dirawat oleh tim operasional tanpa ketergantungan server.
5. **Privasi PII terjaga di keluaran eksekutif:** pisahkan kebutuhan profiling internal dari laporan eksekutif penerimaan agar data pribadi penumpang tidak bocor ke ringkasan pimpinan.

## Accessibility & Inclusion

- Nyaman dibaca di perangkat mobile (target sentuh memadai, input tanggal tanpa zoom otomatis iOS, kontras jelas pada mode terang dan gelap).
- Mendukung label aksesibilitas dasar (`aria-label`, struktur heading semantik, dan tabel tergulir horizontal pada layar sempit).
