// ============================================================
// DATA IMEI VIEW — Manual Period Excel Upload + Executive Analytics
// Supports multi-sheet .xlsx/.xls/.csv uploads (DATA REKAM IMEI &
// DATA PENETAPAN REGIM), merge/dedup across daily/weekly/monthly
// periods, browser IndexedDB persistence, and QR-deduped revenue.
// Protected by the shared internal auth gate (js/auth.js).
// ============================================================
import { fmtIDR, fmtIDRFull, fmtNum, fmtDateID, shiftDateStr } from '../utils.js';
import {
  isInternalUnlocked,
  isImeiApiConfigured,
  getInternalUsername,
  getImeiToken,
  getCachedImeiMeta,
  setCachedImeiMeta,
  setInternalUnlocked,
  onInternalAuthChange,
  callImeiApi,
  renderAccessGate,
  wireAccessGate,
} from '../auth.js?v=20261228f';
import {
  IMEI_REKAM_HEADERS,
  IMEI_PENETAPAN_HEADERS,
  rekamRowToSheetArray,
  penetapanRowToSheetArray,
  sheetArraysToObjects,
  detectImeiSheetKind,
  normalizeRekamRows,
  normalizePenetapanRows,
  mergeImeiDatasets,
  computeImeiAnalytics,
  saveImeiDatasetToDb,
  loadImeiDatasetFromDb,
  clearImeiDatasetFromDb,
} from '../imeiParser.js?v=20261228f';

const PAGE_SIZE = 20;
const UPLOAD_CHUNK_ROWS = 2500;
const FETCH_CHUNK_ROWS = 15000;
const ADMIN_UPDATE_SALT = 'td_imei_upd_v1';
const ADMIN_UPDATE_HASH = '562067ca453d9e4d4655df2171e20128c5bd317fc057328d1024d1b926115fd0';

const sha256Hex = async (text) => {
  const bytes = new TextEncoder().encode(String(text));
  if (globalThis.crypto && globalThis.crypto.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  // Pure-JS SHA-256 fallback for non-secure contexts
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const bitLen = bytes.length * 8;
  const padLen = (((bytes.length + 9 + 63) >> 6) << 6);
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(padLen - 4, bitLen >>> 0, false);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  const W = new Uint32Array(64);
  for (let i = 0; i < padLen; i += 64) {
    for (let t = 0; t < 16; t++) W[t] = dv.getUint32(i + t * 4, false);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(W[t - 15], 7) ^ rotr(W[t - 15], 18) ^ (W[t - 15] >>> 3);
      const s1 = rotr(W[t - 2], 17) ^ rotr(W[t - 2], 19) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return H.map(v => v.toString(16).padStart(8, '0')).join('');
};

const verifyAdminUpdatePassword = async (input) => {
  const digest = await sha256Hex(`${ADMIN_UPDATE_SALT}::${String(input || '').trim()}`);
  return digest === ADMIN_UPDATE_HASH;
};

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const waitNextPaint = () => new Promise(resolve => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 0));
  else setTimeout(resolve, 0);
});

// ============================================================
// HTML TEMPLATE
// ============================================================

export const ImeiView = () => {
  return `
    <div id="tab-imei" class="tab-panel">

      <!-- AUTH GATE (shared with Commodity & Cari Penumpang) -->
      ${renderAccessGate({
        prefix: 'imei',
        title: 'Akses Terbatas — Data Pendaftaran IMEI',
        desc: 'Halaman ini mengelola data pendaftaran IMEI (DATA REKAM IMEI &amp; DATA PENETAPAN REGIM) yang memuat nomor paspor, nama penumpang, dan petugas pemeriksa. Masuk dengan akun internal untuk melanjutkan.',
        buttonLabel: 'Buka Halaman Data IMEI',
        ariaLabel: 'Autentikasi Akses Data IMEI',
      })}

      <!-- PROTECTED WORKSPACE -->
      <div id="imei-workspace" hidden>

        <!-- DATASET CONTROL BAR & ADMIN-ONLY UPLOAD PANEL -->
        <section class="section-box imei-upload-section" aria-label="Kontrol dan update data IMEI">
          <div class="filters-top-row imei-toolbar-row">
            <div class="lookup-session-meta">
              <span id="imei-status-badge" class="live-badge">Belum ada data lokal</span>
              <span class="lookup-user-pill">User: <strong id="imei-user-name">PabeanTerminal</strong></span>
              <span id="imei-period-pill" class="lookup-user-pill" hidden></span>
            </div>
            <div class="quick-export-group">
              <button type="button" class="btn btn-navy btn-sm" id="imei-admin-toggle-btn" title="Khusus Admin: Update data IMEI via file Excel">UPDATE</button>
              <button type="button" class="btn btn-secondary btn-sm" id="imei-sync-cloud-btn">Sinkron</button>
              <button type="button" class="btn btn-secondary btn-sm" id="imei-export-xlsx" disabled>Excel</button>
              <button type="button" class="btn btn-secondary btn-sm" id="imei-export-csv" disabled>CSV</button>
              <button type="button" class="btn btn-ghost btn-sm" id="imei-logout-btn">Kunci Halaman</button>
            </div>
          </div>

          <!-- ADMIN PASSWORD PROMPT (hidden until UPDATE clicked) -->
          <div id="imei-admin-prompt" class="imei-admin-prompt" hidden style="display:none;">
            <form id="imei-admin-form" class="imei-admin-form" autocomplete="off" novalidate>
              <div class="imei-admin-prompt-copy">
                <p class="imei-admin-prompt-title">Verifikasi Admin — Update Data IMEI</p>
                <p class="imei-admin-prompt-sub">Masukkan password admin untuk membuka kotak unggah file Excel &amp; pembaruan Google Sheet Live.</p>
              </div>
              <div class="imei-admin-form-controls">
                <div class="password-input-wrap imei-admin-pass-wrap">
                  <input type="password" id="imei-admin-password" class="filter-input" placeholder="Masukkan password update…" autocomplete="off" required />
                  <button type="button" class="password-toggle-btn" id="imei-admin-toggle-pass" aria-label="Tampilkan atau sembunyikan password admin" title="Tampilkan password">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                      <circle cx="12" cy="12" r="3"/>
                    </svg>
                  </button>
                </div>
                <button type="submit" class="btn btn-navy btn-sm" id="imei-admin-submit-btn">Buka Kotak Upload</button>
                <button type="button" class="btn btn-ghost btn-sm" id="imei-admin-cancel-btn">Batal</button>
              </div>
              <p id="imei-admin-error" class="lookup-error" role="alert" hidden></p>
            </form>
          </div>

          <!-- ADMIN UPLOAD BOX (hidden until admin password verified) -->
          <div id="imei-admin-panel" class="imei-admin-panel" hidden style="display:none;">
            <div class="imei-admin-panel-head">
              <span class="imei-admin-badge">Mode Admin Update Aktif</span>
              <div class="quick-export-group">
                <button type="button" class="btn btn-ghost btn-sm" id="imei-clear-btn" disabled>Hapus Cache Lokal</button>
                <button type="button" class="btn btn-ghost btn-sm" id="imei-admin-lock-btn">Kunci &amp; Tutup Update</button>
              </div>
            </div>

            <div class="imei-upload-grid">
              <div class="imei-dropzone" id="imei-dropzone" role="button" tabindex="0" aria-label="Unggah file Excel data pendaftaran IMEI">
                <input type="file" id="imei-file-input" accept=".xlsx,.xls,.csv" multiple hidden />
                <div class="imei-drop-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                    <polyline points="17 8 12 3 7 8"/>
                    <line x1="12" y1="3" x2="12" y2="15"/>
                  </svg>
                </div>
                <div class="imei-drop-copy">
                  <p class="imei-drop-title">Seret &amp; lepas file Excel IMEI di sini, atau <strong>klik untuk memilih file</strong></p>
                  <p class="imei-drop-sub">Mendukung <code>.xlsx</code> / <code>.xls</code> / <code>.csv</code> (otomatis deteksi sheet <strong>DATA REKAM IMEI</strong> &amp; <strong>DATA PENETAPAN REGIM</strong>). Data otomatis digabung tanpa duplikat ke <strong>TermiDash IMEI Live Database</strong> privat &amp; tersinkron di semua perangkat.</p>
                </div>
              </div>

              <div class="imei-upload-controls">
                <div class="filter-group">
                  <label for="imei-upload-mode">MODE UPLOAD PERIODE</label>
                  <select id="imei-upload-mode" class="filter-input">
                    <option value="merge">Gabung Periode (Merge tanpa duplikat)</option>
                    <option value="replace">Ganti Semua Data (Replace)</option>
                  </select>
                </div>
                <label class="imei-cloud-toggle" for="imei-cloud-save-toggle">
                  <input type="checkbox" id="imei-cloud-save-toggle" checked />
                  <span>Simpan permanen ke Google Sheet Live</span>
                </label>
                <button type="button" class="btn btn-navy" id="imei-pick-file-btn">Pilih File Excel (.xlsx)</button>
              </div>
            </div>
          </div>

          <p id="imei-upload-feedback" class="imei-upload-feedback" role="status" aria-live="polite" hidden></p>
        </section>

        <!-- LOADING STATE -->
        <section class="section-box td-loading-panel" id="imei-loading-state" role="status" aria-live="polite" hidden>
          <div class="td-loading-spinner" aria-hidden="true"></div>
          <p class="td-loading-title" id="imei-loading-title">Memproses Data IMEI…</p>
          <p class="td-loading-sub" id="imei-loading-sub">Membaca sheet DATA REKAM IMEI &amp; DATA PENETAPAN REGIM serta menyusun analitik…</p>
          <div class="td-progress-track" aria-hidden="true"><div class="td-progress-bar"></div></div>
          <div class="td-skel-grid" aria-hidden="true">
            <div class="td-skel-block td-skel-kpi"></div>
            <div class="td-skel-block td-skel-kpi"></div>
            <div class="td-skel-block td-skel-kpi"></div>
            <div class="td-skel-block td-skel-kpi"></div>
          </div>
        </section>

        <!-- EMPTY PROMPT (shown before any Excel/cloud data is loaded) -->
        <section class="section-box" id="imei-empty-state">
          <div class="lookup-empty-state">
            <p class="lookup-empty-title">Belum Ada Data Pendaftaran IMEI yang Dimuat</p>
            <p class="lookup-empty-sub">Klik <strong>Sinkron</strong> di atas untuk memuat data terbaru dari <strong>TermiDash IMEI Live Database</strong> — atau klik <strong>UPDATE</strong> (khusus Admin) untuk mengunggah file Excel periode baru.</p>
          </div>
        </section>

        <!-- DASHBOARD CONTENT (shown once data is loaded) -->
        <div id="imei-data-content" hidden>

          <!-- FILTER BAR -->
          <section class="filters-bar" aria-label="Filter periode dan status data IMEI">
            <div class="filters-top-row">
              <div class="preset-pills" id="imei-preset-pills">
                <button type="button" class="preset-pill" data-ipreset="today">Hari Terakhir</button>
                <button type="button" class="preset-pill" data-ipreset="7d">7 Hari</button>
                <button type="button" class="preset-pill" data-ipreset="30d">30 Hari</button>
                <button type="button" class="preset-pill" data-ipreset="month">Bulan Terakhir</button>
                <button type="button" class="preset-pill active" data-ipreset="all">Semua Periode</button>
              </div>
              <span id="imei-filter-summary" class="table-info" style="margin-left:0;">—</span>
            </div>

            <div class="filters-controls-row">
              <div class="filter-group">
                <label for="imei-date-from">TANGGAL MULAI</label>
                <input type="date" id="imei-date-from" class="filter-input" />
              </div>
              <div class="filter-group">
                <label for="imei-date-to">TANGGAL AKHIR</label>
                <input type="date" id="imei-date-to" class="filter-input" />
              </div>
              <div class="filter-group">
                <label for="imei-status-filter">STATUS</label>
                <select id="imei-status-filter" class="filter-input">
                  <option value="ALL">Semua Status</option>
                  <option value="PEMBEBASAN">PEMBEBASAN</option>
                  <option value="BILLING">BILLING</option>
                  <option value="BPPM">BPPM</option>
                  <option value="PENDING">Pending Penelitian</option>
                </select>
              </div>
              <div class="filter-group">
                <label for="imei-ref-filter">REFERENSI HARGA</label>
                <select id="imei-ref-filter" class="filter-input">
                  <option value="ALL">Semua Referensi</option>
                  <option value="SAMA DENGAN REFERENSI">Sama dengan Referensi</option>
                  <option value="LEBIH BESAR DARI REFERENSI">Lebih Besar dari Referensi</option>
                  <option value="LEBIH KECIL DARI REFERENSI">Lebih Kecil dari Referensi</option>
                  <option value="TIDAK ADA REFERENSI HARGA">Tidak Ada Referensi Harga</option>
                </select>
              </div>
              <div class="filter-group filter-group-search" style="flex: 1.4;">
                <label for="imei-search">CARI PASPOR / NAMA / QR / HKT / PETUGAS</label>
                <input type="search" id="imei-search" class="filter-input" placeholder="Paspor, nama, QR code, merk HP, flight, petugas…" />
              </div>
              <button type="button" class="btn btn-navy apply-btn" id="imei-apply-btn">Terapkan</button>
            </div>
          </section>

          <!-- EXECUTIVE KEY INSIGHTS STRIP -->
          <section class="insights-panel" aria-label="Key Insights Pendaftaran IMEI">
            <div class="insights-header">
              <div class="insights-title-wrap">
                <h2 class="insights-heading">Key Insights Pendaftaran IMEI</h2>
                <span class="insights-period-meta" id="imei-insights-meta">—</span>
              </div>
            </div>
            <div class="insights-grid" id="imei-insights-grid"></div>
          </section>

          <!-- KPI GRID (6 Cards) -->
          <section class="kpi-grid" aria-label="KPI Data IMEI">
            <div class="kpi-card primary">
              <div class="kpi-label">TOTAL PUNGUTAN IMEI (DEDUP PER QR)</div>
              <div class="kpi-value" id="imei-kpi-pungutan">—</div>
              <div class="kpi-sub" id="imei-kpi-pungutan-sub">—</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">TOTAL REGISTRASI / PENUMPANG</div>
              <div class="kpi-value" id="imei-kpi-reg">—</div>
              <div class="kpi-sub" id="imei-kpi-reg-sub">—</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">TOTAL UNIT HKT TERDAFTAR</div>
              <div class="kpi-value" id="imei-kpi-hkt">—</div>
              <div class="kpi-sub" id="imei-kpi-hkt-sub">—</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">CAKUPAN REFERENSI HARGA</div>
              <div class="kpi-value" id="imei-kpi-ref">—</div>
              <div class="kpi-sub" id="imei-kpi-ref-sub">—</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">PENYELESAIAN BILLING &amp; BPPM</div>
              <div class="kpi-value" id="imei-kpi-billing">—</div>
              <div class="kpi-sub" id="imei-kpi-billing-sub">—</div>
            </div>
            <div class="kpi-card accent">
              <div class="kpi-label">PEMBEBASAN PMI &amp; MEDIAN SLA</div>
              <div class="kpi-value" id="imei-kpi-pmi">—</div>
              <div class="kpi-sub" id="imei-kpi-pmi-sub">—</div>
            </div>
          </section>

          <!-- CHARTS ROW 1 -->
          <section class="charts-row">
            <div class="chart-box" style="flex: 2; min-width: 280px;">
              <div class="chart-header">
                <span class="chart-title">TREN HARIAN REGISTRASI HKT &amp; PUNGUTAN (RP)</span>
              </div>
              <div class="chart-canvas-wrap"><canvas id="imei-chart-trend"></canvas></div>
            </div>
            <div class="chart-box" style="flex: 1; min-width: 260px;">
              <div class="chart-header" style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                <span class="chart-title">DISTRIBUSI STATUS / REFERENSI</span>
                <select id="imei-donut-mode" class="filter-input" style="padding:4px 8px; font-size:12px; width:auto;">
                  <option value="ref">Referensi Harga</option>
                  <option value="status">Status Registrasi</option>
                </select>
              </div>
              <div class="chart-canvas-wrap"><canvas id="imei-chart-donut"></canvas></div>
            </div>
          </section>

          <!-- CHARTS ROW 2 -->
          <section class="charts-row">
            <div class="chart-box" style="flex: 1.2; min-width: 280px;">
              <div class="chart-header">
                <span class="chart-title">TOP 10 MERK / TIPE HKT TERBANYAK</span>
              </div>
              <div class="chart-canvas-wrap"><canvas id="imei-chart-devices"></canvas></div>
            </div>
            <div class="chart-box" style="flex: 1; min-width: 260px;">
              <div class="chart-header" style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                <span class="chart-title">TOP 10 PENERBANGAN / NEGARA</span>
                <select id="imei-origin-mode" class="filter-input" style="padding:4px 8px; font-size:12px; width:auto;">
                  <option value="voyage">No. Penerbangan (Voyage)</option>
                  <option value="country">Kode Negara</option>
                </select>
              </div>
              <div class="chart-canvas-wrap"><canvas id="imei-chart-origin"></canvas></div>
            </div>
          </section>

          <!-- SWITCHABLE DETAIL TABLES -->
          <section class="section-box" aria-label="Tabel rincian data IMEI">
            <div class="chart-header" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
              <div class="preset-pills" id="imei-subtab-pills">
                <button type="button" class="preset-pill active" data-subtab="penetapan">Penetapan REGIM</button>
                <button type="button" class="preset-pill" data-subtab="rekam">Data Rekam IMEI</button>
                <button type="button" class="preset-pill" data-subtab="officers">Kinerja Petugas</button>
              </div>
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <select id="imei-table-sort" class="filter-input" style="padding:4px 8px; font-size:12px; width:auto;">
                  <option value="date">Tanggal Terbaru</option>
                  <option value="pungutan">Pungutan Tertinggi</option>
                  <option value="usd">Harga USD Tertinggi</option>
                  <option value="underref">Prioritas Di Bawah Referensi</option>
                </select>
                <span id="imei-table-count" class="text-muted" style="font-size:12px;">—</span>
              </div>
            </div>

            <div class="table-scroll">
              <table class="detail-table">
                <thead id="imei-detail-thead"></thead>
                <tbody id="imei-detail-tbody"></tbody>
              </table>
            </div>
            <div class="pagination" id="imei-detail-pagination"></div>
          </section>

        </div>
      </div>
    </div>
  `;
};

// ============================================================
// CONTROLLER & STATE
// ============================================================

const imeiState = {
  wired: false,
  hydrated: false,
  loading: false,
  adminUnlocked: false,
  adminPromptOpen: false,
  adminPanelOpen: false,
  rekam: [],
  penetapan: [],
  filteredRekam: [],
  filteredPenetapan: [],
  analytics: null,
  meta: null,
  activeSubtab: 'penetapan',
  page: 1,
  charts: {
    trend: null,
    donut: null,
    devices: null,
    origin: null,
  },
};

const getThemeColors = () => {
  const cs = getComputedStyle(document.documentElement);
  return {
    text: cs.getPropertyValue('--text-dim').trim() || '#64748b',
    grid: cs.getPropertyValue('--chart-grid').trim() || '#e2e8f0',
    navy: cs.getPropertyValue('--navy').trim() || '#0f2942',
    accent: cs.getPropertyValue('--accent').trim() || '#b87612',
    green: cs.getPropertyValue('--green').trim() || '#059669',
    blue: cs.getPropertyValue('--blue').trim() || '#2563eb',
    red: cs.getPropertyValue('--red').trim() || '#dc2626',
  };
};

const destroyCharts = () => {
  Object.keys(imeiState.charts).forEach(k => {
    if (imeiState.charts[k]) {
      imeiState.charts[k].destroy();
      imeiState.charts[k] = null;
    }
  });
};

const setStatusBadge = (text, cls = '') => {
  const el = document.getElementById('imei-status-badge');
  if (el) {
    el.textContent = text;
    el.className = 'live-badge' + (cls ? ' ' + cls : '');
  }
};

const setFeedback = (text, isError = false) => {
  const el = document.getElementById('imei-upload-feedback');
  if (!el) return;
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.textContent = text;
  el.className = 'imei-upload-feedback' + (isError ? ' is-error' : '');
  el.hidden = false;
};

const setLoadingUi = (loading, title = 'Memproses Data IMEI…', sub = 'Mohon tunggu sejenak…') => {
  imeiState.loading = loading;
  const loader = document.getElementById('imei-loading-state');
  const empty = document.getElementById('imei-empty-state');
  const content = document.getElementById('imei-data-content');
  const tEl = document.getElementById('imei-loading-title');
  const sEl = document.getElementById('imei-loading-sub');
  if (tEl) tEl.textContent = title;
  if (sEl) sEl.textContent = sub;

  const hasData = imeiState.rekam.length > 0 || imeiState.penetapan.length > 0;
  if (loader) { loader.hidden = !loading; loader.style.display = loading ? '' : 'none'; }
  if (empty) { empty.hidden = loading || hasData; empty.style.display = (loading || hasData) ? 'none' : ''; }
  if (content) { content.hidden = loading || !hasData; content.style.display = (loading || !hasData) ? 'none' : ''; }

  ['imei-pick-file-btn', 'imei-sync-cloud-btn', 'imei-apply-btn'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = loading;
  });
  const expX = document.getElementById('imei-export-xlsx');
  const expC = document.getElementById('imei-export-csv');
  const clr = document.getElementById('imei-clear-btn');
  if (expX) expX.disabled = loading || !hasData;
  if (expC) expC.disabled = loading || !hasData;
  if (clr) clr.disabled = loading || !hasData;
};

const getDatasetDateBounds = () => {
  let minD = '';
  let maxD = '';
  const scan = (arr) => {
    for (const r of arr) {
      if (!r.dateStr) continue;
      if (!minD || r.dateStr < minD) minD = r.dateStr;
      if (!maxD || r.dateStr > maxD) maxD = r.dateStr;
    }
  };
  scan(imeiState.rekam);
  scan(imeiState.penetapan);
  return { minD, maxD };
};

const updateHeaderSummary = () => {
  const hasData = imeiState.rekam.length > 0 || imeiState.penetapan.length > 0;
  const pill = document.getElementById('imei-period-pill');
  if (!hasData) {
    setStatusBadge('Belum ada data lokal', '');
    if (pill) pill.hidden = true;
    return;
  }
  const { minD, maxD } = getDatasetDateBounds();
  const src = imeiState.meta?.source || 'Excel Lokal';
  setStatusBadge(`${src} · ${fmtNum(imeiState.rekam.length)} Rekam · ${fmtNum(imeiState.penetapan.length)} Penetapan`, 'ok');
  if (pill && minD && maxD) {
    pill.textContent = `Periode: ${fmtDateID(minD)} – ${fmtDateID(maxD)}`;
    pill.hidden = false;
  }
};

// ============================================================
// FILTERING & PRESETS
// ============================================================

const applyImeiPreset = (preset) => {
  const { minD, maxD } = getDatasetDateBounds();
  let from = minD;
  let to = maxD;
  if (maxD) {
    if (preset === 'today') from = maxD;
    else if (preset === '7d') from = shiftDateStr(maxD, -6);
    else if (preset === '30d') from = shiftDateStr(maxD, -29);
    else if (preset === 'month') from = maxD.slice(0, 7) + '-01';
  }
  const fEl = document.getElementById('imei-date-from');
  const tEl = document.getElementById('imei-date-to');
  if (fEl) fEl.value = from || '';
  if (tEl) tEl.value = to || '';
  document.querySelectorAll('#imei-preset-pills .preset-pill').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.ipreset === preset);
  });
  applyImeiFilters();
};

const applyImeiFilters = () => {
  const from = document.getElementById('imei-date-from')?.value || '';
  const to = document.getElementById('imei-date-to')?.value || '';
  const status = document.getElementById('imei-status-filter')?.value || 'ALL';
  const ref = document.getElementById('imei-ref-filter')?.value || 'ALL';
  const q = (document.getElementById('imei-search')?.value || '').trim().toLowerCase();

  imeiState.filteredRekam = imeiState.rekam.filter(r => {
    if (from && (!r.dateStr || r.dateStr < from)) return false;
    if (to && (!r.dateStr || r.dateStr > to)) return false;
    if (status !== 'ALL' && r.finalStatus !== status) return false;
    if (q && !r.searchBlob.includes(q)) return false;
    return true;
  });

  imeiState.filteredPenetapan = imeiState.penetapan.filter(p => {
    if (from && (!p.dateStr || p.dateStr < from)) return false;
    if (to && (!p.dateStr || p.dateStr > to)) return false;
    if (status !== 'ALL' && p.statusReg !== status) return false;
    if (ref !== 'ALL' && p.hargaRefStatus !== ref) return false;
    if (q && !p.searchBlob.includes(q)) return false;
    return true;
  });

  imeiState.analytics = computeImeiAnalytics(imeiState.filteredRekam, imeiState.filteredPenetapan);
  imeiState.page = 1;

  const fs = document.getElementById('imei-filter-summary');
  if (fs) {
    fs.textContent = `${fmtNum(imeiState.filteredRekam.length)} rekam · ${fmtNum(imeiState.filteredPenetapan.length)} item penetapan`;
  }

  renderImeiDashboard();
};

// ============================================================
// DASHBOARD RENDERERS (Insights, KPIs, Charts, Tables)
// ============================================================

const renderImeiDashboard = () => {
  const a = imeiState.analytics;
  if (!a) return;

  const from = document.getElementById('imei-date-from')?.value || '';
  const to = document.getElementById('imei-date-to')?.value || '';
  const metaEl = document.getElementById('imei-insights-meta');
  if (metaEl) {
    metaEl.textContent = (from && to) ? `${fmtDateID(from)} s.d. ${fmtDateID(to)}` : 'Seluruh periode tersimpan';
  }

  // 1. Key Insights Strip
  const totalStatusBase = a.regStatusCounts.PEMBEBASAN + a.regStatusCounts.BILLING + a.regStatusCounts.BPPM + a.regStatusCounts.PENDING;
  const paidHkt = a.regStatusCounts.BILLING + a.regStatusCounts.BPPM;
  const paidPct = totalStatusBase > 0 ? ((paidHkt / totalStatusBase) * 100).toFixed(1) : '0.0';
  const topDev = a.topDevices[0] || { name: '—', count: 0 };
  const topDevShare = a.totalHkt > 0 ? ((topDev.count / a.totalHkt) * 100).toFixed(1) : '0.0';

  const insGrid = document.getElementById('imei-insights-grid');
  if (insGrid) {
    insGrid.innerHTML = `
      <div class="insight-card tone-positive">
        <span class="insight-tag">RASIO BAYAR VS PEMBEBASAN</span>
        <div class="insight-metric">${paidPct}%</div>
        <div class="insight-title">${fmtNum(paidHkt)} unit Billing/BPPM dari ${fmtNum(totalStatusBase)} item</div>
        <div class="insight-detail">Bebas langsung: ${fmtNum(a.rekamFunnel.bebasLangsung)} · Pending penelitian: ${fmtNum(a.rekamFunnel.pending || a.regStatusCounts.PENDING)}</div>
      </div>
      <div class="insight-card ${a.refStatusCounts.LEBIH_KECIL > 0 ? 'tone-accent' : 'tone-info'}">
        <span class="insight-tag">KEPATUHAN REFERENSI HARGA</span>
        <div class="insight-metric">${a.hasRefPct.toFixed(1)}%</div>
        <div class="insight-title">${fmtNum(a.refStatusCounts.LEBIH_KECIL)} item di bawah referensi (${a.underRefPct.toFixed(1)}%)</div>
        <div class="insight-detail">Sama: ${fmtNum(a.refStatusCounts.SAMA)} · Lebih besar: ${fmtNum(a.refStatusCounts.LEBIH_BESAR)} · Tanpa ref: ${fmtNum(a.refStatusCounts.TIDAK_ADA)}</div>
      </div>
      <div class="insight-card tone-info">
        <span class="insight-tag">SLA PENETAPAN REGIM</span>
        <div class="insight-metric">${a.medianSla !== null ? a.medianSla + ' mnt' : '—'}</div>
        <div class="insight-title">Median durasi rekam → penetapan</div>
        <div class="insight-detail">Rata-rata: ${a.avgSla !== null ? a.avgSla + ' menit' : '—'} (${fmtNum(a.uniquePenetapanQr)} QR terhitung)</div>
      </div>
      <div class="insight-card tone-neutral">
        <span class="insight-tag">DOMINASI HKT &amp; PMI</span>
        <div class="insight-metric">${topDevShare}%</div>
        <div class="insight-title">${esc(topDev.name.slice(0, 28))} (${fmtNum(topDev.count)} unit)</div>
        <div class="insight-detail">Pembebasan PMI: ${fmtNum(a.pmiDevices)} unit (${fmtNum(a.pmiQrCount)} penumpang)</div>
      </div>
    `;
  }

  // 2. KPI Cards
  document.getElementById('imei-kpi-pungutan').textContent = fmtIDR(a.totalPungutan);
  document.getElementById('imei-kpi-pungutan-sub').textContent =
    `BM ${fmtIDR(a.totalBm)} · PPN ${fmtIDR(a.totalPpn)} · ${fmtNum(a.paidDocCount)} QR bayar`;

  document.getElementById('imei-kpi-reg').textContent = fmtNum(a.totalRegistrations);
  document.getElementById('imei-kpi-reg-sub').textContent =
    imeiState.filteredRekam.length > 0
      ? `Bebas langsung: ${fmtNum(a.rekamFunnel.bebasLangsung)} · Penelitian: ${fmtNum(a.rekamFunnel.penelitian)}`
      : `${fmtNum(a.uniquePenetapanQr)} QR unik penetapan REGIM`;

  const avgHkt = a.totalRegistrations > 0 ? (a.totalHkt / a.totalRegistrations).toFixed(2) : '0';
  document.getElementById('imei-kpi-hkt').textContent = fmtNum(a.totalHkt);
  document.getElementById('imei-kpi-hkt-sub').textContent =
    `Rata-rata ${avgHkt} unit/penumpang · ${fmtNum(a.totalPenetapanHkt)} item REGIM`;

  document.getElementById('imei-kpi-ref').textContent = `${a.hasRefPct.toFixed(1)}%`;
  document.getElementById('imei-kpi-ref-sub').textContent =
    `> USD 500: ${fmtNum(a.priceOver500)} · ≤ USD 500: ${fmtNum(a.priceUnderOrEq500)}`;

  document.getElementById('imei-kpi-billing').textContent = fmtNum(paidHkt);
  document.getElementById('imei-kpi-billing-sub').textContent =
    `Billing: ${fmtNum(a.regStatusCounts.BILLING)} · BPPM: ${fmtNum(a.regStatusCounts.BPPM)} · Bebas: ${fmtNum(a.regStatusCounts.PEMBEBASAN)}`;

  document.getElementById('imei-kpi-pmi').textContent = `${fmtNum(a.pmiDevices)} unit`;
  document.getElementById('imei-kpi-pmi-sub').textContent =
    `${fmtNum(a.pmiQrCount)} penumpang PMI · Median SLA ${a.medianSla !== null ? a.medianSla + ' mnt' : '—'}`;

  // 3. Charts
  renderImeiCharts(a);

  // 4. Active Detail Table
  renderImeiTable();
};

const renderImeiCharts = (a) => {
  const tc = getThemeColors();

  // Chart 1: Daily HKT & Pungutan Combo
  if (imeiState.charts.trend) imeiState.charts.trend.destroy();
  const trendCtx = document.getElementById('imei-chart-trend');
  if (trendCtx && a.dailySeries.length > 0) {
    imeiState.charts.trend = new Chart(trendCtx, {
      type: 'bar',
      data: {
        labels: a.dailySeries.map(d => d.date.slice(5)),
        datasets: [
          {
            type: 'bar',
            label: 'Unit HKT',
            data: a.dailySeries.map(d => d.hktCount),
            backgroundColor: tc.navy,
            borderRadius: 4,
            yAxisID: 'y',
            maxBarThickness: 28,
          },
          {
            type: 'line',
            label: 'Pungutan (Rp)',
            data: a.dailySeries.map(d => d.pungutan),
            borderColor: tc.accent,
            backgroundColor: tc.accent,
            tension: 0.28,
            pointRadius: 2.5,
            borderWidth: 2,
            yAxisID: 'y1',
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: { color: tc.text, boxWidth: 10, font: { size: 11 } } },
          tooltip: {
            callbacks: {
              label: (ctx) => ctx.datasetIndex === 1
                ? `Pungutan: ${fmtIDRFull(ctx.parsed.y)}`
                : `Unit HKT: ${fmtNum(ctx.parsed.y)}`,
            },
          },
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: tc.text, font: { size: 10 } } },
          y: { position: 'left', grid: { color: tc.grid }, ticks: { color: tc.text } },
          y1: {
            position: 'right',
            grid: { drawOnChartArea: false },
            ticks: { color: tc.accent, callback: (v) => fmtIDR(v) },
          },
        },
      },
    });
  }

  // Chart 2: Doughnut (Referensi Harga or Status Registrasi)
  const donutMode = document.getElementById('imei-donut-mode')?.value || 'ref';
  let dLabels, dVals, dColors;
  if (donutMode === 'status') {
    dLabels = ['Pembebasan', 'Billing', 'BPPM', 'Pending'];
    dVals = [a.regStatusCounts.PEMBEBASAN, a.regStatusCounts.BILLING, a.regStatusCounts.BPPM, a.regStatusCounts.PENDING];
    dColors = ['#059669', '#2563eb', '#d97706', '#94a3b8'];
  } else {
    dLabels = ['Sama Referensi', 'Tidak Ada Ref', 'Lebih Besar Ref', 'Lebih Kecil Ref'];
    dVals = [a.refStatusCounts.SAMA, a.refStatusCounts.TIDAK_ADA, a.refStatusCounts.LEBIH_BESAR, a.refStatusCounts.LEBIH_KECIL];
    dColors = ['#059669', '#94a3b8', '#2563eb', '#dc2626'];
  }
  if (imeiState.charts.donut) imeiState.charts.donut.destroy();
  const donutCtx = document.getElementById('imei-chart-donut');
  if (donutCtx) {
    imeiState.charts.donut = new Chart(donutCtx, {
      type: 'doughnut',
      data: {
        labels: dLabels,
        datasets: [{ data: dVals, backgroundColor: dColors, borderWidth: 0 }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '62%',
        plugins: {
          legend: {
            position: window.innerWidth <= 768 ? 'bottom' : 'right',
            labels: { color: tc.text, boxWidth: 10, padding: 10, font: { size: 11 } },
          },
        },
      },
    });
  }

  // Chart 3: Top 10 Devices (Horizontal Bar)
  if (imeiState.charts.devices) imeiState.charts.devices.destroy();
  const devCtx = document.getElementById('imei-chart-devices');
  if (devCtx) {
    imeiState.charts.devices = new Chart(devCtx, {
      type: 'bar',
      data: {
        labels: a.topDevices.map(d => d.name.slice(0, 26)),
        datasets: [{
          label: 'Unit',
          data: a.topDevices.map(d => d.count),
          backgroundColor: tc.navy,
          borderRadius: 4,
          maxBarThickness: 22,
        }],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { color: tc.grid }, ticks: { color: tc.text } },
          y: { grid: { display: false }, ticks: { color: tc.text, font: { size: 10.5 } } },
        },
      },
    });
  }

  // Chart 4: Top 10 Voyages or Countries (Horizontal Bar)
  const originMode = document.getElementById('imei-origin-mode')?.value || 'voyage';
  const originList = originMode === 'country' ? a.topCountries : a.topVoyages;
  if (imeiState.charts.origin) imeiState.charts.origin.destroy();
  const origCtx = document.getElementById('imei-chart-origin');
  if (origCtx) {
    imeiState.charts.origin = new Chart(origCtx, {
      type: 'bar',
      data: {
        labels: originList.map(d => d.name),
        datasets: [{
          label: 'Unit HKT',
          data: originList.map(d => d.count),
          backgroundColor: tc.accent,
          borderRadius: 4,
          maxBarThickness: 22,
        }],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { color: tc.grid }, ticks: { color: tc.text } },
          y: { grid: { display: false }, ticks: { color: tc.text, font: { size: 11 } } },
        },
      },
    });
  }
};

const renderPagination = (totalItems) => {
  const el = document.getElementById('imei-detail-pagination');
  if (!el) return;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  const page = Math.min(imeiState.page, totalPages);
  const start = totalItems === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const end = Math.min(totalItems, page * PAGE_SIZE);

  el.innerHTML = `
    <span class="table-info" style="margin-right:auto;margin-left:0;">Menampilkan ${fmtNum(start)}–${fmtNum(end)} dari ${fmtNum(totalItems)} baris</span>
    <button type="button" class="page-btn" data-idir="prev" ${page <= 1 ? 'disabled' : ''}>← Sebelumnya</button>
    <span class="table-info" style="margin:0 6px;">Hal ${fmtNum(page)} / ${fmtNum(totalPages)}</span>
    <button type="button" class="page-btn" data-idir="next" ${page >= totalPages ? 'disabled' : ''}>Berikutnya →</button>
  `;
  el.querySelector('[data-idir="prev"]')?.addEventListener('click', () => {
    if (imeiState.page > 1) { imeiState.page--; renderImeiTable(); }
  });
  el.querySelector('[data-idir="next"]')?.addEventListener('click', () => {
    if (imeiState.page < totalPages) { imeiState.page++; renderImeiTable(); }
  });
};

const statusBadgeHtml = (st) => {
  if (st === 'BILLING') return '<span class="doc-badge badge-CD">BILLING</span>';
  if (st === 'BPPM') return '<span class="doc-badge badge-IMEI">BPPM</span>';
  if (st === 'PEMBEBASAN') return '<span class="doc-badge badge-PIBK">PEMBEBASAN</span>';
  return `<span class="loc-pill">${esc(st || 'PENDING')}</span>`;
};

const refBadgeHtml = (ref) => {
  if (ref === 'LEBIH KECIL DARI REFERENSI') {
    return '<span class="doc-badge" style="background:var(--red-soft);color:var(--red);">DI BAWAH REF</span>';
  }
  if (ref === 'LEBIH BESAR DARI REFERENSI') {
    return '<span class="doc-badge badge-CD">DI ATAS REF</span>';
  }
  if (ref === 'SAMA DENGAN REFERENSI') {
    return '<span class="doc-badge badge-PIBK">SESUAI REF</span>';
  }
  return '<span class="loc-pill">TANPA REF</span>';
};

const renderImeiTable = () => {
  const thead = document.getElementById('imei-detail-thead');
  const tbody = document.getElementById('imei-detail-tbody');
  const cntEl = document.getElementById('imei-table-count');
  const sortMode = document.getElementById('imei-table-sort')?.value || 'date';
  if (!thead || !tbody) return;

  const subtab = imeiState.activeSubtab;

  if (subtab === 'penetapan') {
    thead.innerHTML = `
      <tr>
        <th>Tgl</th>
        <th>QR Code</th>
        <th>Identitas / Nama</th>
        <th>Flight</th>
        <th>Merk/Tipe HKT</th>
        <th>Status</th>
        <th>Harga (USD)</th>
        <th>Ref. Harga</th>
        <th>Total Pungutan</th>
        <th>Petugas</th>
      </tr>
    `;
    const list = imeiState.filteredPenetapan.slice().sort((a, b) => {
      if (sortMode === 'pungutan') return b.totalPungutan - a.totalPungutan || b.hargaPetugasUsd - a.hargaPetugasUsd;
      if (sortMode === 'usd') return b.hargaPetugasUsd - a.hargaPetugasUsd;
      if (sortMode === 'underref') {
        const ua = a.hargaRefStatus === 'LEBIH KECIL DARI REFERENSI' ? 1 : 0;
        const ub = b.hargaRefStatus === 'LEBIH KECIL DARI REFERENSI' ? 1 : 0;
        if (ub !== ua) return ub - ua;
        return b.hargaPetugasUsd - a.hargaPetugasUsd;
      }
      return (b.dateStr || '').localeCompare(a.dateStr || '') || b.totalPungutan - a.totalPungutan;
    });
    if (cntEl) cntEl.textContent = `${fmtNum(list.length)} item penetapan REGIM`;
    const start = (imeiState.page - 1) * PAGE_SIZE;
    const slice = list.slice(start, start + PAGE_SIZE);
    tbody.innerHTML = slice.length
      ? slice.map(p => `
        <tr>
          <td class="mono">${esc(p.dateStr || '—')}</td>
          <td class="mono">${esc(p.qrCode)}</td>
          <td><strong>${esc(p.nama)}</strong><div class="sub-muted mono">${esc(p.identitas)} · ${esc(p.kodeNegara)}</div></td>
          <td><span class="loc-pill">${esc(p.noVoyage)}</span></td>
          <td>${esc(p.merkTipe)}<div class="sub-muted">${esc(p.storage)}${p.isPmi ? ' · PMI' : ''}</div></td>
          <td>${statusBadgeHtml(p.statusReg)}</td>
          <td class="num mono">${p.hargaPetugasUsd > 0 ? '$' + fmtNum(Math.round(p.hargaPetugasUsd)) : '—'}</td>
          <td>${refBadgeHtml(p.hargaRefStatus)}</td>
          <td class="num" style="font-weight:700;">${p.totalPungutan > 0 ? fmtIDRFull(p.totalPungutan) : '—'}</td>
          <td>${esc(p.namaPetugas)}</td>
        </tr>
      `).join('')
      : '<tr><td colspan="10" class="text-muted" style="text-align:center;padding:24px;">Tidak ada data penetapan REGIM sesuai filter.</td></tr>';
    renderPagination(list.length);
    return;
  }

  if (subtab === 'rekam') {
    thead.innerHTML = `
      <tr>
        <th>Waktu Rekam</th>
        <th>No Dokumen</th>
        <th>QR Code</th>
        <th>Paspor</th>
        <th>HKT 1</th>
        <th>HKT 2</th>
        <th>Status Awal</th>
        <th>Status Penelitian</th>
        <th>Petugas</th>
      </tr>
    `;
    const list = imeiState.filteredRekam.slice().sort((a, b) => (b.dateStr || '').localeCompare(a.dateStr || ''));
    if (cntEl) cntEl.textContent = `${fmtNum(list.length)} registrasi rekam IMEI`;
    const start = (imeiState.page - 1) * PAGE_SIZE;
    const slice = list.slice(start, start + PAGE_SIZE);
    tbody.innerHTML = slice.length
      ? slice.map(r => `
        <tr>
          <td class="mono">${esc(r.waktuRekam || r.dateStr || '—')}</td>
          <td class="mono">${esc(r.noDok)}</td>
          <td class="mono">${esc(r.qrCode)}</td>
          <td class="mono">${esc(r.paspor)}</td>
          <td>${esc(r.hkt1)}</td>
          <td>${esc(r.hkt2 || '—')}</td>
          <td>${statusBadgeHtml(r.statusAwal)}</td>
          <td>${r.statusPenelitian ? statusBadgeHtml(r.statusPenelitian) : '<span class="loc-pill">—</span>'}</td>
          <td>${esc(r.namaPetugas)}</td>
        </tr>
      `).join('')
      : '<tr><td colspan="9" class="text-muted" style="text-align:center;padding:24px;">Tidak ada data rekam IMEI sesuai filter.</td></tr>';
    renderPagination(list.length);
    return;
  }

  // Subtab C: Kinerja Petugas
  thead.innerHTML = `
    <tr>
      <th>Nama Petugas</th>
      <th>NIP</th>
      <th>Rekam IMEI</th>
      <th>Penetapan (QR)</th>
      <th>Unit HKT</th>
      <th>Billing / BPPM</th>
      <th>Di Bawah Ref</th>
      <th>Median SLA</th>
      <th>Total Pungutan (Dedup)</th>
    </tr>
  `;
  const officers = (imeiState.analytics?.officers || []).slice().sort((a, b) => {
    if (sortMode === 'underref') return b.underRef - a.underRef || b.penQrCount - a.penQrCount;
    if (sortMode === 'pungutan') return b.pungutan - a.pungutan;
    return (b.penQrCount + b.rekamCount) - (a.penQrCount + a.rekamCount);
  });
  if (cntEl) cntEl.textContent = `${fmtNum(officers.length)} petugas pemeriksa`;
  const start = (imeiState.page - 1) * PAGE_SIZE;
  const slice = officers.slice(start, start + PAGE_SIZE);
  tbody.innerHTML = slice.length
    ? slice.map(o => `
      <tr>
        <td style="font-weight:600;">${esc(o.name)}</td>
        <td class="mono">${esc(o.nip)}</td>
        <td class="num">${fmtNum(o.rekamCount)}</td>
        <td class="num">${fmtNum(o.penQrCount)}</td>
        <td class="num">${fmtNum(o.penHkt)}</td>
        <td class="num">${fmtNum(o.billingCount)}</td>
        <td class="num" style="${o.underRef > 0 ? 'color:var(--red);font-weight:700;' : ''}">${fmtNum(o.underRef)}</td>
        <td class="num mono">${o.medianSla !== null ? o.medianSla + ' mnt' : '—'}</td>
        <td class="num" style="font-weight:700;color:var(--green);">${fmtIDRFull(o.pungutan)}</td>
      </tr>
    `).join('')
    : '<tr><td colspan="9" class="text-muted" style="text-align:center;padding:24px;">Tidak ada data petugas pada filter aktif.</td></tr>';
  renderPagination(officers.length);
};

// ============================================================
// EXCEL / CSV UPLOAD & PRIVATE IMEI LIVE DATABASE SYNC
// ============================================================

const uploadToImeiCloud = async (incomingRekam, incomingPenetapan, mode, fileNames) => {
  const rekamArrays = incomingRekam.map(rekamRowToSheetArray);
  const penArrays = incomingPenetapan.map(penetapanRowToSheetArray);

  const totalBatches =
    Math.ceil(rekamArrays.length / UPLOAD_CHUNK_ROWS) +
    Math.ceil(penArrays.length / UPLOAD_CHUNK_ROWS);

  const titleEl = document.getElementById('imei-loading-title');
  const subEl = document.getElementById('imei-loading-sub');
  if (titleEl) titleEl.textContent = 'Menyimpan ke TermiDash IMEI Live Database…';
  if (subEl) subEl.textContent = 'Membuka sesi upload aman ke Google Sheet privat…';
  await waitNextPaint();

  const startRes = await callImeiApi('upload_start', { mode, files: fileNames });
  const uploadId = startRes.uploadId;

  let sentBatches = 0;
  for (let i = 0; i < rekamArrays.length; i += UPLOAD_CHUNK_ROWS) {
    sentBatches++;
    if (subEl) {
      subEl.textContent = `Mengirim batch ${sentBatches}/${totalBatches} (DATA REKAM IMEI: ${fmtNum(Math.min(i + UPLOAD_CHUNK_ROWS, rekamArrays.length))}/${fmtNum(rekamArrays.length)} baris)…`;
    }
    await waitNextPaint();
    await callImeiApi('upload_chunk', {
      uploadId,
      kind: 'rekam',
      chunkIdx: Math.floor(i / UPLOAD_CHUNK_ROWS),
      rows: rekamArrays.slice(i, i + UPLOAD_CHUNK_ROWS),
    });
  }

  for (let i = 0; i < penArrays.length; i += UPLOAD_CHUNK_ROWS) {
    sentBatches++;
    if (subEl) {
      subEl.textContent = `Mengirim batch ${sentBatches}/${totalBatches} (DATA PENETAPAN REGIM: ${fmtNum(Math.min(i + UPLOAD_CHUNK_ROWS, penArrays.length))}/${fmtNum(penArrays.length)} baris)…`;
    }
    await waitNextPaint();
    await callImeiApi('upload_chunk', {
      uploadId,
      kind: 'penetapan',
      chunkIdx: Math.floor(i / UPLOAD_CHUNK_ROWS),
      rows: penArrays.slice(i, i + UPLOAD_CHUNK_ROWS),
    });
  }

  if (subEl) {
    subEl.textContent = 'Menggabungkan anti-duplikat di Google Sheet, menghitung REKAP & memperbarui Index Cepat…';
  }
  await waitNextPaint();

  const commitRes = await callImeiApi('upload_commit', { uploadId });
  if (commitRes.meta) setCachedImeiMeta(commitRes.meta);
  return commitRes;
};

const rowMonthKey = (row) => (row && row.dateStr && row.dateStr.length >= 7) ? row.dateStr.slice(0, 7) : 'unknown';

const fetchMonthRowsFromCloud = async (ym, part, subEl, labelPrefix) => {
  let all = [];
  let offset = 0;
  let hasMore = true;
  while (hasMore) {
    if (!isInternalUnlocked()) return null;
    const res = await callImeiApi('fetch_month', { ym, part, offset, limit: FETCH_CHUNK_ROWS });
    if (Array.isArray(res.rows) && res.rows.length) {
      all = all.concat(res.rows);
    }
    hasMore = Boolean(res.hasMore);
    offset += (res.rows ? res.rows.length : 0);
    if (subEl) {
      subEl.textContent = `${labelPrefix} (${ym} · ${part === 'rekam' ? 'Rekam' : 'REGIM'}): ${fmtNum(all.length)} / ${fmtNum(res.total || all.length)} baris…`;
    }
    if (!res.rows || !res.rows.length) break;
  }
  return all;
};

const syncFromImeiCloud = async (force = false, opts = {}) => {
  if (!isInternalUnlocked()) return false;
  const silent = Boolean(opts.silent);

  if (!isImeiApiConfigured()) {
    if (!silent) {
      setFeedback(
        'IMEI Private API belum ditautkan ke URL Web App Apps Script (IMEI_API_URL di js/auth.js). Anda tetap bisa unggah file .xlsx lokal sekarang; setelah URL Web App ditautkan, tombol Sinkron Live Database akan aktif.',
        true
      );
    }
    return false;
  }

  if (!getImeiToken()) {
    if (!silent) {
      setFeedback('Sesi cloud IMEI belum aktif. Klik "Kunci Halaman" lalu masuk kembali agar sinkronisasi Google Sheet IMEI aktif.', true);
    }
    return false;
  }

  if (!silent) setFeedback('');
  setStatusBadge('Memeriksa IMEI Live Database…', 'is-loading');

  try {
    let meta = (!force && getCachedImeiMeta()) ? getCachedImeiMeta() : null;
    if (!meta) {
      meta = await callImeiApi('meta');
      if (meta && meta.ok) setCachedImeiMeta(meta);
    }

    const hasLocal = imeiState.rekam.length > 0 || imeiState.penetapan.length > 0;
    const localVer = String(imeiState.meta?.dataVersion || '');
    const serverVer = String(meta?.dataVersion || '');
    const serverMonths = Array.isArray(meta?.months) ? meta.months : [];

    if (!force && hasLocal && localVer && serverVer && localVer === serverVer) {
      updateHeaderSummary();
      if (!silent) {
        setFeedback(`Data sudah sinkron dengan TermiDash IMEI Live Database (versi ${serverVer} · ${fmtNum(imeiState.rekam.length)} Rekam · ${fmtNum(imeiState.penetapan.length)} Penetapan).`);
      }
      return true;
    }

    setLoadingUi(true, 'Menyinkronkan TermiDash IMEI Live Database…', 'Memeriksa daftar bulan terbaru dari server privat…');
    await waitNextPaint();
    const subEl = document.getElementById('imei-loading-sub');

    // v2 Monthly-Sharded Incremental Sync (only downloads missing/updated months!)
    if (serverMonths.length > 0) {
      const localMonthVers = (!force && hasLocal && imeiState.meta?.monthVersions)
        ? { ...imeiState.meta.monthVersions }
        : {};
      const serverMonthSet = new Set(serverMonths.map(m => m.ym));
      const monthsToFetch = serverMonths.filter(m =>
        force || !hasLocal || !localMonthVers[m.ym] || String(localMonthVers[m.ym]) !== String(m.ver)
      );

      let nextRekam = (force || !hasLocal)
        ? []
        : imeiState.rekam.filter(r => {
          const ym = rowMonthKey(r);
          return serverMonthSet.has(ym) && !monthsToFetch.some(m => m.ym === ym);
        });
      let nextPen = (force || !hasLocal)
        ? []
        : imeiState.penetapan.filter(p => {
          const ym = rowMonthKey(p);
          return serverMonthSet.has(ym) && !monthsToFetch.some(m => m.ym === ym);
        });

      const updatedMonthVers = {};
      for (const m of serverMonths) {
        if (localMonthVers[m.ym]) updatedMonthVers[m.ym] = String(localMonthVers[m.ym]);
      }

      for (let idx = 0; idx < monthsToFetch.length; idx++) {
        const m = monthsToFetch[idx];
        const prefix = `Bulan ${idx + 1}/${monthsToFetch.length}`;
        const rArr = await fetchMonthRowsFromCloud(m.ym, 'rekam', subEl, prefix);
        if (rArr === null) return false;
        const pArr = await fetchMonthRowsFromCloud(m.ym, 'penetapan', subEl, prefix);
        if (pArr === null) return false;

        if (rArr.length) nextRekam = nextRekam.concat(normalizeRekamRows(sheetArraysToObjects(IMEI_REKAM_HEADERS, rArr)));
        if (pArr.length) nextPen = nextPen.concat(normalizePenetapanRows(sheetArraysToObjects(IMEI_PENETAPAN_HEADERS, pArr)));
        updatedMonthVers[m.ym] = String(m.ver);
      }

      if (!isInternalUnlocked()) return false;
      if (subEl) subEl.textContent = 'Menyusun analitik & menyimpan cache IndexedDB di browser…';
      await waitNextPaint();

      imeiState.rekam = nextRekam;
      imeiState.penetapan = nextPen;
      imeiState.meta = {
        source: 'IMEI Live Database',
        dataVersion: serverVer || '1',
        monthVersions: updatedMonthVers,
        updatedAt: meta?.updatedAt || new Date().toISOString(),
      };
    } else {
      // Legacy v1 monolithic fallback
      let allRekamArr = [];
      let offset = 0;
      let hasMore = true;
      let latestMeta = meta;
      while (hasMore) {
        if (!isInternalUnlocked()) return false;
        const res = await callImeiApi('fetch_bundle', { part: 'rekam', offset, limit: FETCH_CHUNK_ROWS });
        if (res.meta) latestMeta = res.meta;
        if (Array.isArray(res.rows) && res.rows.length) allRekamArr = allRekamArr.concat(res.rows);
        hasMore = Boolean(res.hasMore);
        offset += (res.rows ? res.rows.length : 0);
        if (subEl) subEl.textContent = `1/2 — Mengunduh DATA REKAM IMEI: ${fmtNum(allRekamArr.length)} / ${fmtNum(res.total || allRekamArr.length)} baris…`;
        if (!res.rows || !res.rows.length) break;
      }

      let allPenArr = [];
      offset = 0;
      hasMore = true;
      while (hasMore) {
        if (!isInternalUnlocked()) return false;
        const res = await callImeiApi('fetch_bundle', { part: 'penetapan', offset, limit: FETCH_CHUNK_ROWS });
        if (res.meta) latestMeta = res.meta;
        if (Array.isArray(res.rows) && res.rows.length) allPenArr = allPenArr.concat(res.rows);
        hasMore = Boolean(res.hasMore);
        offset += (res.rows ? res.rows.length : 0);
        if (subEl) subEl.textContent = `2/2 — Mengunduh DATA PENETAPAN REGIM: ${fmtNum(allPenArr.length)} / ${fmtNum(res.total || allPenArr.length)} baris…`;
        if (!res.rows || !res.rows.length) break;
      }

      if (!isInternalUnlocked()) return false;
      if (subEl) subEl.textContent = 'Menyusun analitik & menyimpan cache IndexedDB di browser…';
      await waitNextPaint();

      imeiState.rekam = normalizeRekamRows(sheetArraysToObjects(IMEI_REKAM_HEADERS, allRekamArr));
      imeiState.penetapan = normalizePenetapanRows(sheetArraysToObjects(IMEI_PENETAPAN_HEADERS, allPenArr));
      imeiState.meta = {
        source: 'IMEI Live Database',
        dataVersion: latestMeta?.dataVersion || serverVer || '1',
        updatedAt: latestMeta?.updatedAt || new Date().toISOString(),
      };
      if (latestMeta) setCachedImeiMeta(latestMeta);
    }

    try {
      await saveImeiDatasetToDb({
        rekam: imeiState.rekam,
        penetapan: imeiState.penetapan,
        meta: imeiState.meta,
      });
    } catch (_) {}

    setLoadingUi(false);
    updateHeaderSummary();
    applyImeiPreset('all');

    if (!opts.silentFeedback) {
      setFeedback(
        `Sinkronisasi Live Database berhasil (v${imeiState.meta.dataVersion}): ` +
        `${fmtNum(imeiState.rekam.length)} Rekam IMEI & ${fmtNum(imeiState.penetapan.length)} Penetapan REGIM.`
      );
    }
    return true;
  } catch (err) {
    console.error('Gagal sinkronisasi IMEI Live Database:', err);
    setLoadingUi(false);
    updateHeaderSummary();
    if (!silent) {
      setFeedback(`Gagal sinkronisasi Live Database: ${err?.message || err}`, true);
    }
    return false;
  }
};

const handleUploadedFiles = async (fileList) => {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  if (!window.XLSX) {
    setFeedback('Library SheetJS belum siap. Refresh halaman lalu coba lagi.', true);
    return;
  }

  const mode = document.getElementById('imei-upload-mode')?.value || 'merge';
  const wantCloudSave = document.getElementById('imei-cloud-save-toggle')?.checked !== false;
  setFeedback('');
  setStatusBadge('Memproses file Excel…', 'is-loading');
  setLoadingUi(true, `Membaca ${files.length} file Excel IMEI…`, 'Mendeteksi sheet DATA REKAM IMEI & DATA PENETAPAN REGIM secara otomatis…');
  await waitNextPaint();

  try {
    let incomingRekam = [];
    let incomingPenetapan = [];
    const detectedSheets = [];

    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const subEl = document.getElementById('imei-loading-sub');
      if (subEl) subEl.textContent = `Mengurai file (${i + 1}/${files.length}): ${f.name}…`;
      await waitNextPaint();

      const buf = await f.arrayBuffer();
      const wb = window.XLSX.read(buf, { type: 'array', raw: true });

      for (const sName of wb.SheetNames) {
        const ws = wb.Sheets[sName];
        const rawRows = window.XLSX.utils.sheet_to_json(ws, { defval: '' });
        if (!rawRows.length) continue;

        const kind = detectImeiSheetKind(sName, rawRows[0]);
        if (kind === 'rekam') {
          const parsed = normalizeRekamRows(rawRows);
          incomingRekam = incomingRekam.concat(parsed);
          detectedSheets.push(`${f.name} → ${sName} (${fmtNum(parsed.length)} Rekam)`);
        } else if (kind === 'penetapan') {
          const parsed = normalizePenetapanRows(rawRows);
          incomingPenetapan = incomingPenetapan.concat(parsed);
          detectedSheets.push(`${f.name} → ${sName} (${fmtNum(parsed.length)} Penetapan)`);
        }
      }
    }

    if (!incomingRekam.length && !incomingPenetapan.length) {
      setLoadingUi(false);
      updateHeaderSummary();
      setFeedback('Tidak ditemukan kolom DATA REKAM IMEI atau DATA PENETAPAN REGIM di file yang diunggah. Pastikan format header sesuai export REGIM/IMEI.', true);
      return;
    }

    // Local merge immediately for instant feedback & IndexedDB resilience
    const merged = mergeImeiDatasets(
      { rekam: imeiState.rekam, penetapan: imeiState.penetapan },
      { rekam: incomingRekam, penetapan: incomingPenetapan },
      mode
    );

    const prevMonthVersions = mode === 'replace' ? {} : { ...(imeiState.meta?.monthVersions || {}) };
    imeiState.rekam = merged.rekam;
    imeiState.penetapan = merged.penetapan;
    imeiState.meta = {
      source: 'Excel Lokal',
      dataVersion: imeiState.meta?.dataVersion || '',
      monthVersions: prevMonthVersions,
      updatedAt: new Date().toISOString(),
      files: files.map(f => f.name),
    };

    try {
      await saveImeiDatasetToDb({
        rekam: imeiState.rekam,
        penetapan: imeiState.penetapan,
        meta: imeiState.meta,
      });
    } catch (dbErr) {
      console.warn('IndexedDB save skipped:', dbErr);
    }

    // Cloud permanent merge into TermiDash IMEI Live Database (when configured & enabled)
    let cloudMsg = '';
    let cloudErrMsg = '';
    if (wantCloudSave && isImeiApiConfigured() && getImeiToken()) {
      try {
        const commitRes = await uploadToImeiCloud(
          incomingRekam,
          incomingPenetapan,
          mode,
          files.map(f => f.name)
        );
        const st = commitRes.stats || {};
        const cm = commitRes.meta || {};
        const nextMonthVersions = { ...prevMonthVersions };
        if (Array.isArray(cm.months)) {
          const touched = new Set(st.monthsTouched || []);
          for (const m of cm.months) {
            if (touched.has(m.ym) || mode === 'replace') {
              nextMonthVersions[m.ym] = String(m.ver);
            }
          }
        }

        imeiState.meta = {
          source: 'IMEI Live Database',
          dataVersion: cm.dataVersion || '',
          monthVersions: nextMonthVersions,
          updatedAt: cm.updatedAt || new Date().toISOString(),
          files: files.map(f => f.name),
        };

        // Only pull missing months if cloud has additional periods not yet cached locally
        const missingCloudMonth = Array.isArray(cm.months)
          ? cm.months.some(m => !nextMonthVersions[m.ym] || String(nextMonthVersions[m.ym]) !== String(m.ver))
          : ((Number(cm.rekamCount || 0) > imeiState.rekam.length) || (Number(cm.penetapanCount || 0) > imeiState.penetapan.length));

        if (missingCloudMonth) {
          await syncFromImeiCloud(false, { silentFeedback: true });
        } else {
          try {
            await saveImeiDatasetToDb({
              rekam: imeiState.rekam,
              penetapan: imeiState.penetapan,
              meta: imeiState.meta,
            });
          } catch (_) {}
        }

        const capNote = commitRes.sheetSynced === false && commitRes.sheetNote
          ? ` · Catatan: ${commitRes.sheetNote}`
          : '';
        cloudMsg =
          `Tersimpan permanen ke TermiDash IMEI Live Database (v${cm.dataVersion || '1'}): ` +
          `+${fmtNum(st.rekamAdded || 0)} rekam baru` +
          (st.rekamUpdated ? ` (${fmtNum(st.rekamUpdated)} diperbarui)` : '') +
          `, +${fmtNum(st.penetapanAdded || 0)} penetapan baru` +
          (st.penetapanUpdated ? ` (${fmtNum(st.penetapanUpdated)} diperbarui)` : '') +
          ` · Total database: ${fmtNum(st.rekamTotal ?? imeiState.rekam.length)} Rekam & ${fmtNum(st.penetapanTotal ?? imeiState.penetapan.length)} Penetapan.${capNote}`;
      } catch (cloudErr) {
        console.error('Upload ke Google Sheet IMEI gagal:', cloudErr);
        cloudErrMsg = `Data tersimpan lokal di browser, tetapi gagal sinkron ke Google Sheet Live: ${cloudErr?.message || cloudErr}`;
      }
    }

    setLoadingUi(false);
    updateHeaderSummary();
    applyImeiPreset('all');

    if (cloudMsg) {
      setFeedback(`${cloudMsg} Sumber: ${detectedSheets.join(' · ')}`);
    } else if (cloudErrMsg) {
      setFeedback(cloudErrMsg, true);
    } else {
      const modeLabel = mode === 'replace' ? 'Diganti (Lokal)' : 'Digabung lokal (anti-duplikat)';
      const cloudHint = wantCloudSave && !isImeiApiConfigured()
        ? ' · Catatan: URL Web App IMEI (IMEI_API_URL) belum ditautkan sehingga baru tersimpan di browser ini.'
        : '';
      setFeedback(
        `${modeLabel}: +${fmtNum(merged.stats.rekamAdded)} rekam baru` +
        (merged.stats.rekamUpdated ? ` (${fmtNum(merged.stats.rekamUpdated)} diperbarui)` : '') +
        `, +${fmtNum(merged.stats.penetapanAdded)} penetapan baru` +
        (merged.stats.penetapanUpdated ? ` (${fmtNum(merged.stats.penetapanUpdated)} diperbarui)` : '') +
        `. Sumber: ${detectedSheets.join(' · ')}${cloudHint}`
      );
    }
  } catch (err) {
    console.error('Gagal membaca file Excel IMEI:', err);
    setLoadingUi(false);
    updateHeaderSummary();
    setFeedback(`Gagal membaca file: ${err?.message || err}`, true);
  }
};

const exportImeiFiltered = (fmt) => {
  if (!window.XLSX) return;
  const wb = window.XLSX.utils.book_new();
  const from = document.getElementById('imei-date-from')?.value || 'all';
  const to = document.getElementById('imei-date-to')?.value || 'all';

  if (fmt === 'csv') {
    const isPen = imeiState.activeSubtab === 'penetapan' || imeiState.filteredRekam.length === 0;
    const rows = isPen
      ? imeiState.filteredPenetapan.map(p => ({
        'Tanggal': p.dateStr,
        'QR Code': p.qrCode,
        'Identitas': p.identitas,
        'Nama Lengkap': p.nama,
        'Negara': p.kodeNegara,
        'No Voyage': p.noVoyage,
        'Merk/Tipe HKT': p.merkTipe,
        'Storage': p.storage,
        'Status Registrasi': p.statusReg,
        'Harga Petugas (USD)': p.hargaPetugasUsd,
        'Referensi Harga': p.hargaRefStatus,
        'Jenis Pembebasan': p.jenisPembebasan,
        'BM (Rp)': p.bm,
        'PPN (Rp)': p.ppn,
        'PPh (Rp)': p.pph,
        'Total Pungutan (Rp)': p.totalPungutan,
        'Petugas': p.namaPetugas,
      }))
      : imeiState.filteredRekam.map(r => ({
        'Tanggal': r.dateStr,
        'Waktu Rekam': r.waktuRekam,
        'No Dokumen': r.noDok,
        'QR Code': r.qrCode,
        'Paspor': r.paspor,
        'HKT 1': r.hkt1,
        'HKT 2': r.hkt2,
        'Status Awal': r.statusAwal,
        'Status Penelitian': r.statusPenelitian,
        'Petugas': r.namaPetugas,
      }));
    const ws = window.XLSX.utils.json_to_sheet(rows);
    window.XLSX.utils.book_append_sheet(wb, ws, 'Data_IMEI');
    window.XLSX.writeFile(wb, `TermiDash_IMEI_${from}_sd_${to}.csv`, { bookType: 'csv' });
    return;
  }

  // Multi-sheet Excel export (Ringkasan + Penetapan + Rekam + Kinerja Petugas)
  const a = imeiState.analytics;
  if (a) {
    const summaryRows = [
      { Metrik: 'Total Registrasi / Penumpang', Nilai: a.totalRegistrations },
      { Metrik: 'Total Unit HKT', Nilai: a.totalHkt },
      { Metrik: 'Total Pungutan (Rp, Dedup per QR)', Nilai: a.totalPungutan },
      { Metrik: 'Total BM (Rp)', Nilai: a.totalBm },
      { Metrik: 'Total PPN (Rp)', Nilai: a.totalPpn },
      { Metrik: 'Total PPh (Rp)', Nilai: a.totalPph },
      { Metrik: 'Memiliki Referensi Harga (Item)', Nilai: a.hasRefCount },
      { Metrik: 'Belum Ada Referensi Harga (Item)', Nilai: a.refStatusCounts.TIDAK_ADA },
      { Metrik: 'Penetapan Di Bawah Referensi (Item)', Nilai: a.refStatusCounts.LEBIH_KECIL },
      { Metrik: 'Harga > USD 500 (Item)', Nilai: a.priceOver500 },
      { Metrik: 'Harga <= USD 500 (Item)', Nilai: a.priceUnderOrEq500 },
      { Metrik: 'Pembebasan PMI (Unit)', Nilai: a.pmiDevices },
      { Metrik: 'Median SLA Penetapan (Menit)', Nilai: a.medianSla ?? '-' },
    ];
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(summaryRows), 'RINGKASAN');
  }
  if (imeiState.filteredPenetapan.length) {
    window.XLSX.utils.book_append_sheet(
      wb,
      window.XLSX.utils.json_to_sheet(imeiState.filteredPenetapan.map(p => ({
        'Tanggal': p.dateStr, 'QR Code': p.qrCode, 'No Penyelesaian': p.noPenyelesaian,
        'Identitas': p.identitas, 'Nama Lengkap': p.nama, 'Negara': p.kodeNegara, 'No Voyage': p.noVoyage,
        'Merk/Tipe HKT': p.merkTipe, 'Storage': p.storage, 'Status Registrasi': p.statusReg,
        'Harga Petugas (USD)': p.hargaPetugasUsd, 'Referensi Harga': p.hargaRefStatus,
        'Jenis Pembebasan': p.jenisPembebasan, 'BM (Rp)': p.bm, 'PPN (Rp)': p.ppn, 'PPh (Rp)': p.pph,
        'Total Pungutan (Rp)': p.totalPungutan, 'SLA (Menit)': p.slaMinutes ?? '', 'Petugas': p.namaPetugas,
      }))),
      'PENETAPAN_REGIM'
    );
  }
  if (imeiState.filteredRekam.length) {
    window.XLSX.utils.book_append_sheet(
      wb,
      window.XLSX.utils.json_to_sheet(imeiState.filteredRekam.map(r => ({
        'Tanggal': r.dateStr, 'Waktu Rekam': r.waktuRekam, 'No Dokumen': r.noDok, 'QR Code': r.qrCode,
        'Paspor': r.paspor, 'HKT 1': r.hkt1, 'HKT 2': r.hkt2,
        'Status Awal': r.statusAwal, 'Status Penelitian': r.statusPenelitian, 'Petugas': r.namaPetugas,
      }))),
      'REKAM_IMEI'
    );
  }
  if (a?.officers?.length) {
    window.XLSX.utils.book_append_sheet(
      wb,
      window.XLSX.utils.json_to_sheet(a.officers.map(o => ({
        'Nama Petugas': o.name, 'NIP': o.nip, 'Rekam IMEI': o.rekamCount,
        'Penetapan (QR)': o.penQrCount, 'Unit HKT': o.penHkt, 'Billing/BPPM': o.billingCount,
        'Di Bawah Ref': o.underRef, 'Median SLA (Menit)': o.medianSla ?? '', 'Total Pungutan (Rp)': o.pungutan,
      }))),
      'KINERJA_PETUGAS'
    );
  }

  window.XLSX.writeFile(wb, `TermiDash_IMEI_${from}_sd_${to}.xlsx`, { bookType: 'xlsx' });
};

// ============================================================
// GATE SYNC, HYDRATION & EVENT WIRING
// ============================================================

const syncAdminUploadUi = () => {
  const promptEl = document.getElementById('imei-admin-prompt');
  const panelEl = document.getElementById('imei-admin-panel');
  const btnEl = document.getElementById('imei-admin-toggle-btn');

  const showPrompt = !imeiState.adminUnlocked && imeiState.adminPromptOpen;
  const showPanel = imeiState.adminUnlocked && imeiState.adminPanelOpen;

  if (promptEl) {
    promptEl.hidden = !showPrompt;
    promptEl.style.display = showPrompt ? '' : 'none';
  }
  if (panelEl) {
    panelEl.hidden = !showPanel;
    panelEl.style.display = showPanel ? '' : 'none';
  }
  if (btnEl) {
    btnEl.textContent = showPanel ? 'TUTUP UPDATE' : 'UPDATE';
    btnEl.setAttribute('aria-expanded', String(showPrompt || showPanel));
  }
};

const lockAdminUpdate = () => {
  imeiState.adminUnlocked = false;
  imeiState.adminPromptOpen = false;
  imeiState.adminPanelOpen = false;
  const passEl = document.getElementById('imei-admin-password');
  const errEl = document.getElementById('imei-admin-error');
  if (passEl) { passEl.value = ''; passEl.type = 'password'; }
  if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
  syncAdminUploadUi();
};

const clearImeiDom = () => {
  destroyCharts();
  imeiState.filteredRekam = [];
  imeiState.filteredPenetapan = [];
  imeiState.analytics = null;
  imeiState.syncedOnce = false;
  lockAdminUpdate();
  const tbody = document.getElementById('imei-detail-tbody');
  if (tbody) tbody.innerHTML = '';
  const ins = document.getElementById('imei-insights-grid');
  if (ins) ins.innerHTML = '';
  setFeedback('');
};

const hydrateFromIndexedDb = async () => {
  if (!isInternalUnlocked()) return;
  if (!imeiState.hydrated) {
    setLoadingUi(true, 'Memeriksa Penyimpanan Lokal IMEI…', 'Memuat dataset yang tersimpan di browser Anda…');
    await waitNextPaint();
    const saved = await loadImeiDatasetFromDb();
    imeiState.hydrated = true;

    if (saved && (saved.rekam?.length || saved.penetapan?.length)) {
      imeiState.rekam = saved.rekam || [];
      imeiState.penetapan = saved.penetapan || [];
      imeiState.meta = saved.meta || { source: 'Excel Lokal' };
      setLoadingUi(false);
      updateHeaderSummary();
      applyImeiPreset('all');
    } else {
      setLoadingUi(false);
      updateHeaderSummary();
    }
  } else {
    setLoadingUi(false);
    updateHeaderSummary();
    if (imeiState.rekam.length || imeiState.penetapan.length) {
      if (!imeiState.analytics) applyImeiPreset('all');
      else renderImeiDashboard();
    }
  }

  // Auto-sync version check with private TermiDash IMEI Live Database once per session
  if (!imeiState.syncedOnce && isImeiApiConfigured() && getImeiToken()) {
    imeiState.syncedOnce = true;
    const hasLocal = imeiState.rekam.length > 0 || imeiState.penetapan.length > 0;
    await syncFromImeiCloud(false, { silent: hasLocal });
  }
};

const applyImeiGateUi = (unlocked = isInternalUnlocked(), hydrateNow = false) => {
  const gate = document.getElementById('imei-gate');
  const workspace = document.getElementById('imei-workspace');
  if (gate) {
    gate.hidden = unlocked;
    gate.style.display = unlocked ? 'none' : '';
  }
  if (workspace) {
    workspace.hidden = !unlocked;
    workspace.style.display = unlocked ? '' : 'none';
  }
  const userEl = document.getElementById('imei-user-name');
  if (userEl && unlocked) userEl.textContent = getInternalUsername();
  if (!unlocked) {
    clearImeiDom();
  } else if (hydrateNow || document.getElementById('tab-imei')?.classList.contains('active')) {
    syncAdminUploadUi();
    hydrateFromIndexedDb();
  }
};

const wireImeiControls = () => {
  if (imeiState.wired) return;
  imeiState.wired = true;

  wireAccessGate('imei');

  document.getElementById('imei-logout-btn')?.addEventListener('click', () => {
    setInternalUnlocked(false);
  });

  onInternalAuthChange((unlocked) => {
    applyImeiGateUi(unlocked, false);
  });

  // Admin UPDATE gate & collapsible upload box
  document.getElementById('imei-admin-toggle-btn')?.addEventListener('click', () => {
    if (imeiState.adminUnlocked) {
      imeiState.adminPanelOpen = !imeiState.adminPanelOpen;
      syncAdminUploadUi();
      return;
    }
    imeiState.adminPromptOpen = !imeiState.adminPromptOpen;
    const errEl = document.getElementById('imei-admin-error');
    if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
    syncAdminUploadUi();
    if (imeiState.adminPromptOpen) {
      document.getElementById('imei-admin-password')?.focus();
    }
  });

  document.getElementById('imei-admin-cancel-btn')?.addEventListener('click', () => {
    imeiState.adminPromptOpen = false;
    const passEl = document.getElementById('imei-admin-password');
    const errEl = document.getElementById('imei-admin-error');
    if (passEl) { passEl.value = ''; passEl.type = 'password'; }
    if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
    syncAdminUploadUi();
  });

  document.getElementById('imei-admin-toggle-pass')?.addEventListener('click', () => {
    const passEl = document.getElementById('imei-admin-password');
    if (!passEl) return;
    passEl.type = passEl.type === 'password' ? 'text' : 'password';
  });

  document.getElementById('imei-admin-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const passEl = document.getElementById('imei-admin-password');
    const errEl = document.getElementById('imei-admin-error');
    if (errEl) { errEl.hidden = true; errEl.textContent = ''; }

    const ok = await verifyAdminUpdatePassword(passEl?.value || '');
    if (ok) {
      if (passEl) { passEl.value = ''; passEl.type = 'password'; }
      imeiState.adminUnlocked = true;
      imeiState.adminPromptOpen = false;
      imeiState.adminPanelOpen = true;
      syncAdminUploadUi();
    } else {
      if (errEl) {
        errEl.textContent = 'Password admin update tidak sesuai. Silakan periksa kembali.';
        errEl.hidden = false;
      }
      passEl?.focus();
      passEl?.select();
    }
  });

  document.getElementById('imei-admin-lock-btn')?.addEventListener('click', () => {
    lockAdminUpdate();
  });

  // File picker & drag-and-drop (admin-only)
  const fileInput = document.getElementById('imei-file-input');
  const dropzone = document.getElementById('imei-dropzone');
  const openPicker = () => {
    if (!imeiState.adminUnlocked || imeiState.loading || !fileInput) return;
    fileInput.value = '';
    fileInput.click();
  };

  document.getElementById('imei-pick-file-btn')?.addEventListener('click', openPicker);
  dropzone?.addEventListener('click', openPicker);
  dropzone?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPicker(); }
  });
  fileInput?.addEventListener('change', (e) => {
    if (!imeiState.adminUnlocked) return;
    handleUploadedFiles(e.target.files);
  });

  ['dragenter', 'dragover'].forEach(ev => {
    dropzone?.addEventListener(ev, (e) => {
      e.preventDefault();
      if (imeiState.adminUnlocked) dropzone.classList.add('is-dragover');
    });
  });
  ['dragleave', 'drop'].forEach(ev => {
    dropzone?.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
    });
  });
  dropzone?.addEventListener('drop', (e) => {
    if (!imeiState.adminUnlocked) return;
    const dtFiles = e.dataTransfer?.files;
    if (dtFiles?.length) handleUploadedFiles(dtFiles);
  });

  document.getElementById('imei-sync-cloud-btn')?.addEventListener('click', () => syncFromImeiCloud(true));

  document.getElementById('imei-clear-btn')?.addEventListener('click', async () => {
    await clearImeiDatasetFromDb();
    imeiState.rekam = [];
    imeiState.penetapan = [];
    imeiState.meta = null;
    imeiState.syncedOnce = false;
    destroyCharts();
    imeiState.filteredRekam = [];
    imeiState.filteredPenetapan = [];
    imeiState.analytics = null;
    const tbody = document.getElementById('imei-detail-tbody');
    if (tbody) tbody.innerHTML = '';
    const ins = document.getElementById('imei-insights-grid');
    if (ins) ins.innerHTML = '';
    setLoadingUi(false);
    updateHeaderSummary();
    setFeedback('Cache lokal IMEI di browser berhasil dihapus (data di Google Sheet Live tetap aman).');
  });

  // Presets & Filters
  document.querySelectorAll('#imei-preset-pills .preset-pill').forEach(btn => {
    btn.addEventListener('click', () => applyImeiPreset(btn.dataset.ipreset));
  });
  document.getElementById('imei-apply-btn')?.addEventListener('click', applyImeiFilters);
  ['imei-date-from', 'imei-date-to', 'imei-status-filter', 'imei-ref-filter'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', () => {
      if (id === 'imei-date-from' || id === 'imei-date-to') {
        document.querySelectorAll('#imei-preset-pills .preset-pill').forEach(b => b.classList.remove('active'));
      }
      applyImeiFilters();
    });
  });

  let searchTimer = null;
  document.getElementById('imei-search')?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(applyImeiFilters, 220);
  });

  // Chart toggles
  document.getElementById('imei-donut-mode')?.addEventListener('change', () => {
    if (imeiState.analytics) renderImeiCharts(imeiState.analytics);
  });
  document.getElementById('imei-origin-mode')?.addEventListener('change', () => {
    if (imeiState.analytics) renderImeiCharts(imeiState.analytics);
  });

  // Sub-table tabs & sort
  document.querySelectorAll('#imei-subtab-pills .preset-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      imeiState.activeSubtab = btn.dataset.subtab || 'penetapan';
      imeiState.page = 1;
      document.querySelectorAll('#imei-subtab-pills .preset-pill').forEach(b => b.classList.toggle('active', b === btn));
      renderImeiTable();
    });
  });
  document.getElementById('imei-table-sort')?.addEventListener('change', () => {
    imeiState.page = 1;
    renderImeiTable();
  });

  // Export
  document.getElementById('imei-export-xlsx')?.addEventListener('click', () => exportImeiFiltered('xlsx'));
  document.getElementById('imei-export-csv')?.addEventListener('click', () => exportImeiFiltered('csv'));
};

export const initImei = (appState) => {
  wireImeiControls();
  applyImeiGateUi(isInternalUnlocked(), false);
  if (appState) appState.reloadImeiIfActive = () => {
    if (isInternalUnlocked() && imeiState.analytics && document.getElementById('tab-imei')?.classList.contains('active')) {
      renderImeiCharts(imeiState.analytics);
    }
  };
};

export const openImeiView = () => {
  wireImeiControls();
  applyImeiGateUi(isInternalUnlocked(), true);
};
