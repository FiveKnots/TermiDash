// ============================================================
// DATA IMEI VIEW (v3 — Zero-OOM Server-Side Query & Pagination)
// All multi-month filtering, QR-deduped revenue aggregation,
// charts, officer leaderboard, and pagination run server-side in
// ImeiApiProxy.gs v3 (~25 KB JSON per request, <5 MB mobile RAM).
// Admin-only Excel upload merges directly into monthly Drive
// shards + incremental Google Sheet append behind UPDATE gate.
// ============================================================
import { fmtIDR, fmtIDRFull, fmtNum, fmtDateID } from '../utils.js';
import {
  isInternalUnlocked,
  isImeiApiConfigured,
  getInternalUsername,
  getImeiToken,
  setCachedImeiMeta,
  setInternalUnlocked,
  onInternalAuthChange,
  callImeiApi,
  renderAccessGate,
  wireAccessGate,
} from '../auth.js?v=20261228f';
import {
  rekamRowToSheetArray,
  penetapanRowToSheetArray,
  detectImeiSheetKind,
  normalizeRekamRows,
  normalizePenetapanRows,
  clearImeiDatasetFromDb,
} from '../imeiParser.js?v=20261228f';

const PAGE_SIZE = 20;
const CHUNK_PAGES = 5; // 100 rows per server chunk
const UPLOAD_CHUNK_ROWS = 2500;
const ADMIN_UPDATE_SALT = 'td_imei_upd_v1';
const ADMIN_UPDATE_HASH = '562067ca453d9e4d4655df2171e20128c5bd317fc057328d1024d1b926115fd0';

const sha256Hex = async (text) => {
  const bytes = new TextEncoder().encode(String(text));
  if (globalThis.crypto && globalThis.crypto.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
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
              <span id="imei-status-badge" class="live-badge">Menunggu dibuka…</span>
              <span class="lookup-user-pill">User: <strong id="imei-user-name">PabeanTerminal</strong></span>
              <span id="imei-period-pill" class="lookup-user-pill" hidden></span>
            </div>
            <div class="quick-export-group">
              <button type="button" class="btn btn-navy btn-sm" id="imei-admin-toggle-btn" title="Khusus Admin: Update data IMEI via file Excel">UPDATE</button>
              <button type="button" class="btn btn-secondary btn-sm" id="imei-sync-cloud-btn">Muat Ulang</button>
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
                  <p class="imei-drop-sub">Mendukung <code>.xlsx</code> / <code>.xls</code> / <code>.csv</code> (otomatis deteksi sheet <strong>DATA REKAM IMEI</strong> &amp; <strong>DATA PENETAPAN REGIM</strong>). Data digabung anti-duplikat per bulan langsung ke server privat &amp; langsung tampil ringan di semua HP/laptop.</p>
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
                <button type="button" class="btn btn-navy" id="imei-pick-file-btn">Pilih File Excel (.xlsx)</button>
              </div>
            </div>
          </div>

          <p id="imei-upload-feedback" class="imei-upload-feedback" role="status" aria-live="polite" hidden></p>
        </section>

        <!-- FILTER BAR (always visible when workspace unlocked) -->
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

        <!-- LOADING STATE -->
        <section class="section-box td-loading-panel" id="imei-loading-state" role="status" aria-live="polite" hidden>
          <div class="td-loading-spinner" aria-hidden="true"></div>
          <p class="td-loading-title" id="imei-loading-title">Memuat Data IMEI…</p>
          <p class="td-loading-sub" id="imei-loading-sub">Menghubungi Private API v3 untuk memuat ringkasan KPI &amp; grafik secara ringan…</p>
          <div class="td-progress-track" aria-hidden="true"><div class="td-progress-bar"></div></div>
          <div class="td-skel-grid" aria-hidden="true">
            <div class="td-skel-block td-skel-kpi"></div>
            <div class="td-skel-block td-skel-kpi"></div>
            <div class="td-skel-block td-skel-kpi"></div>
            <div class="td-skel-block td-skel-kpi"></div>
          </div>
        </section>

        <!-- EMPTY PROMPT -->
        <section class="section-box" id="imei-empty-state" hidden>
          <div class="lookup-empty-state">
            <p class="lookup-empty-title">Belum Ada Data Pendaftaran IMEI</p>
            <p class="lookup-empty-sub">Klik <strong>Muat Ulang</strong> untuk memuat data dari <strong>TermiDash IMEI Live Database</strong> — atau klik <strong>UPDATE</strong> (khusus Admin) untuk mengunggah file Excel periode baru.</p>
          </div>
        </section>

        <!-- DASHBOARD CONTENT -->
        <div id="imei-data-content" hidden>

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
// CONTROLLER & LIGHTWEIGHT STATE (~25 KB in RAM — Zero OOM!)
// ============================================================

const imeiState = {
  wired: false,
  loaded: false,
  loading: false,
  legacyPurged: false,
  adminUnlocked: false,
  adminPromptOpen: false,
  adminPanelOpen: false,
  activePreset: 'all',
  activeSubtab: 'penetapan',
  page: 1,
  lastData: null,
  cache: new Map(),
  reqSeq: 0,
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

const setLoadingUi = (loading, fullLoader = true, title = 'Memuat Data IMEI…', sub = 'Menghubungi Private API v3 secara ringan…') => {
  imeiState.loading = loading;
  const loader = document.getElementById('imei-loading-state');
  const empty = document.getElementById('imei-empty-state');
  const content = document.getElementById('imei-data-content');
  const tEl = document.getElementById('imei-loading-title');
  const sEl = document.getElementById('imei-loading-sub');
  if (tEl) tEl.textContent = title;
  if (sEl) sEl.textContent = sub;

  const hasData = Boolean(imeiState.lastData && !imeiState.lastData.empty && imeiState.lastData.analytics);

  if (fullLoader) {
    if (loader) { loader.hidden = !loading; loader.style.display = loading ? '' : 'none'; }
    if (empty) { empty.hidden = loading || hasData; empty.style.display = (loading || hasData) ? 'none' : ''; }
    if (content) { content.hidden = loading || !hasData; content.style.display = (loading || !hasData) ? 'none' : ''; }
  } else if (!loading) {
    if (loader) { loader.hidden = true; loader.style.display = 'none'; }
    if (empty) { empty.hidden = hasData; empty.style.display = hasData ? 'none' : ''; }
    if (content) { content.hidden = !hasData; content.style.display = hasData ? '' : 'none'; }
  }

  ['imei-pick-file-btn', 'imei-sync-cloud-btn', 'imei-apply-btn'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = loading;
  });
  const expX = document.getElementById('imei-export-xlsx');
  const expC = document.getElementById('imei-export-csv');
  if (expX) expX.disabled = loading || !hasData;
  if (expC) expC.disabled = loading || !hasData;
};

const updateHeaderFromMeta = (meta) => {
  const pill = document.getElementById('imei-period-pill');
  if (!meta || (!meta.rekamCount && !meta.penetapanCount)) {
    setStatusBadge('Belum ada data', '');
    if (pill) pill.hidden = true;
    return;
  }
  const monthsTxt = Array.isArray(meta.months) && meta.months.length ? ` · ${meta.months.length} bln` : '';
  setStatusBadge(`PRIVATE API v3 · ${fmtNum(meta.rekamCount)} Rekam · ${fmtNum(meta.penetapanCount)} REGIM${monthsTxt}`, 'ok');
  if (pill && meta.minDate && meta.maxDate) {
    pill.textContent = `Periode: ${fmtDateID(meta.minDate)} – ${fmtDateID(meta.maxDate)}`;
    pill.hidden = false;
  }
};

// ============================================================
// SERVER-SIDE QUERY & CHUNKED PAGINATION (~25 KB per request)
// ============================================================

const buildQueryPayload = (usePreset) => {
  const from = document.getElementById('imei-date-from')?.value || '';
  const to = document.getElementById('imei-date-to')?.value || '';
  const status = document.getElementById('imei-status-filter')?.value || 'ALL';
  const ref = document.getElementById('imei-ref-filter')?.value || 'ALL';
  const search = (document.getElementById('imei-search')?.value || '').trim();
  const sort = document.getElementById('imei-table-sort')?.value || 'date';
  const chunkIdx = Math.floor((imeiState.page - 1) / CHUNK_PAGES);

  return {
    preset: usePreset ? (imeiState.activePreset || 'all') : '',
    dateFrom: usePreset ? '' : from,
    dateTo: usePreset ? '' : to,
    status,
    ref,
    search,
    subtab: imeiState.activeSubtab,
    sort,
    page: chunkIdx * CHUNK_PAGES + 1,
  };
};

const sliceChunkPage = (rows, chunkStart, page) => {
  const list = rows || [];
  const start = Number(chunkStart || 0);
  const offset = (page - 1) * PAGE_SIZE - start;
  if (offset < 0 || offset >= list.length) return [];
  return list.slice(offset, offset + PAGE_SIZE);
};

const isPageInChunk = (rows, chunkStart, page) => {
  if (chunkStart === undefined || chunkStart === null) return false;
  const idx = (page - 1) * PAGE_SIZE;
  return idx >= chunkStart && idx < chunkStart + (rows || []).length;
};

const fetchImeiView = async ({ usePreset = true, fullLoader = true, force = false } = {}) => {
  if (!isInternalUnlocked()) return;
  if (!isImeiApiConfigured()) {
    setLoadingUi(false, true);
    setFeedback('IMEI Private API belum dikonfigurasi (IMEI_API_URL kosong di js/auth.js).', true);
    return;
  }
  if (!getImeiToken()) {
    setLoadingUi(false, true);
    setFeedback('Sesi cloud IMEI belum aktif. Klik "Kunci Halaman" lalu masuk kembali.', true);
    return;
  }

  const payload = buildQueryPayload(usePreset);
  const cacheKey = JSON.stringify(payload);
  if (!force && imeiState.cache.has(cacheKey)) {
    const cached = imeiState.cache.get(cacheKey);
    imeiState.lastData = cached;
    imeiState.loaded = true;
    setLoadingUi(false, true);
    renderImeiResponse(cached);
    return;
  }

  const seq = ++imeiState.reqSeq;
  setStatusBadge('Memuat IMEI Private API…', 'is-loading');
  setLoadingUi(
    true,
    fullLoader,
    'Memuat Analitik Data IMEI…',
    'Memproses filter & KPI di server privat (mode ringan anti-crash mobile)…'
  );
  await waitNextPaint();

  try {
    const res = await callImeiApi('query_imei', payload);
    if (seq !== imeiState.reqSeq || !isInternalUnlocked()) return;

    if (res.meta) setCachedImeiMeta(res.meta);
    imeiState.lastData = res;
    imeiState.loaded = true;

    if (imeiState.cache.size >= 28) {
      const firstKey = imeiState.cache.keys().next().value;
      imeiState.cache.delete(firstKey);
    }
    imeiState.cache.set(cacheKey, res);

    setLoadingUi(false, true);
    renderImeiResponse(res);
  } catch (err) {
    if (seq !== imeiState.reqSeq) return;
    console.error('Gagal query IMEI Private API:', err);
    setLoadingUi(false, true);
    updateHeaderFromMeta(imeiState.lastData?.meta);

    if (err?.code === 'BAD_ACTION') {
      setFeedback(
        'Apps Script IMEI masih versi lama (v2). Salin kode terbaru apps-script-imei/ImeiApiProxy.gs (v3) ke Apps Script lalu Deploy → Manage deployments → Edit → New version agar Data IMEI instan & ringan di HP.',
        true
      );
    } else {
      setFeedback(`Gagal memuat Data IMEI: ${err?.message || err}`, true);
    }
  }
};

// ============================================================
// DASHBOARD RENDERERS (Insights, KPIs, Charts, Tables)
// ============================================================

const renderImeiResponse = (res) => {
  if (!res) return;
  updateHeaderFromMeta(res.meta);

  if (res.resolvedFrom) {
    const fEl = document.getElementById('imei-date-from');
    if (fEl) fEl.value = res.resolvedFrom;
  }
  if (res.resolvedTo) {
    const tEl = document.getElementById('imei-date-to');
    if (tEl) tEl.value = res.resolvedTo;
  }

  if (res.empty || !res.analytics) {
    setLoadingUi(false, true);
    return;
  }

  const a = res.analytics;
  const fs = document.getElementById('imei-filter-summary');
  if (fs) {
    fs.textContent = `${fmtNum(res.filteredRekamCount || 0)} rekam · ${fmtNum(res.filteredPenetapanCount || 0)} item penetapan`;
  }

  const from = res.resolvedFrom || document.getElementById('imei-date-from')?.value || '';
  const to = res.resolvedTo || document.getElementById('imei-date-to')?.value || '';
  const metaEl = document.getElementById('imei-insights-meta');
  if (metaEl) {
    metaEl.textContent = (from && to) ? `${fmtDateID(from)} s.d. ${fmtDateID(to)}` : 'Seluruh periode tersimpan';
  }

  // 1. Key Insights Strip
  const regSt = a.regStatusCounts || { PEMBEBASAN: 0, BILLING: 0, BPPM: 0, PENDING: 0 };
  const refSt = a.refStatusCounts || { SAMA: 0, LEBIH_BESAR: 0, LEBIH_KECIL: 0, TIDAK_ADA: 0 };
  const funnel = a.rekamFunnel || { bebasLangsung: 0, penelitian: 0, pending: 0 };
  const totalStatusBase = regSt.PEMBEBASAN + regSt.BILLING + regSt.BPPM + regSt.PENDING;
  const paidHkt = regSt.BILLING + regSt.BPPM;
  const paidPct = totalStatusBase > 0 ? ((paidHkt / totalStatusBase) * 100).toFixed(1) : '0.0';
  const topDev = (a.topDevices && a.topDevices[0]) || { name: '—', count: 0 };
  const topDevShare = a.totalHkt > 0 ? ((topDev.count / a.totalHkt) * 100).toFixed(1) : '0.0';

  const insGrid = document.getElementById('imei-insights-grid');
  if (insGrid) {
    insGrid.innerHTML = `
      <div class="insight-card tone-positive">
        <span class="insight-tag">RASIO BAYAR VS PEMBEBASAN</span>
        <div class="insight-metric">${paidPct}%</div>
        <div class="insight-title">${fmtNum(paidHkt)} unit Billing/BPPM dari ${fmtNum(totalStatusBase)} item</div>
        <div class="insight-detail">Bebas langsung: ${fmtNum(funnel.bebasLangsung)} · Pending penelitian: ${fmtNum(funnel.pending || regSt.PENDING)}</div>
      </div>
      <div class="insight-card ${refSt.LEBIH_KECIL > 0 ? 'tone-accent' : 'tone-info'}">
        <span class="insight-tag">KEPATUHAN REFERENSI HARGA</span>
        <div class="insight-metric">${Number(a.hasRefPct || 0).toFixed(1)}%</div>
        <div class="insight-title">${fmtNum(refSt.LEBIH_KECIL)} item di bawah referensi (${Number(a.underRefPct || 0).toFixed(1)}%)</div>
        <div class="insight-detail">Sama: ${fmtNum(refSt.SAMA)} · Lebih besar: ${fmtNum(refSt.LEBIH_BESAR)} · Tanpa ref: ${fmtNum(refSt.TIDAK_ADA)}</div>
      </div>
      <div class="insight-card tone-info">
        <span class="insight-tag">SLA PENETAPAN REGIM</span>
        <div class="insight-metric">${a.medianSla !== null && a.medianSla !== undefined ? a.medianSla + ' mnt' : '—'}</div>
        <div class="insight-title">Median durasi rekam → penetapan</div>
        <div class="insight-detail">Rata-rata: ${a.avgSla !== null && a.avgSla !== undefined ? a.avgSla + ' menit' : '—'} (${fmtNum(a.uniquePenetapanQr || 0)} QR terhitung)</div>
      </div>
      <div class="insight-card tone-neutral">
        <span class="insight-tag">DOMINASI HKT &amp; PMI</span>
        <div class="insight-metric">${topDevShare}%</div>
        <div class="insight-title">${esc(String(topDev.name || '—').slice(0, 28))} (${fmtNum(topDev.count)} unit)</div>
        <div class="insight-detail">Pembebasan PMI: ${fmtNum(a.pmiDevices || 0)} unit (${fmtNum(a.pmiQrCount || 0)} penumpang)</div>
      </div>
    `;
  }

  // 2. KPI Cards
  document.getElementById('imei-kpi-pungutan').textContent = fmtIDR(a.totalPungutan || 0);
  document.getElementById('imei-kpi-pungutan-sub').textContent =
    `BM ${fmtIDR(a.totalBm || 0)} · PPN ${fmtIDR(a.totalPpn || 0)} · ${fmtNum(a.paidDocCount || 0)} QR bayar`;

  document.getElementById('imei-kpi-reg').textContent = fmtNum(a.totalRegistrations || 0);
  document.getElementById('imei-kpi-reg-sub').textContent =
    (res.filteredRekamCount || 0) > 0
      ? `Bebas langsung: ${fmtNum(funnel.bebasLangsung)} · Penelitian: ${fmtNum(funnel.penelitian)}`
      : `${fmtNum(a.uniquePenetapanQr || 0)} QR unik penetapan REGIM`;

  const avgHkt = (a.totalRegistrations || 0) > 0 ? ((a.totalHkt || 0) / a.totalRegistrations).toFixed(2) : '0';
  document.getElementById('imei-kpi-hkt').textContent = fmtNum(a.totalHkt || 0);
  document.getElementById('imei-kpi-hkt-sub').textContent =
    `Rata-rata ${avgHkt} unit/penumpang · ${fmtNum(a.totalPenetapanHkt || 0)} item REGIM`;

  document.getElementById('imei-kpi-ref').textContent = `${Number(a.hasRefPct || 0).toFixed(1)}%`;
  document.getElementById('imei-kpi-ref-sub').textContent =
    `> USD 500: ${fmtNum(a.priceOver500 || 0)} · ≤ USD 500: ${fmtNum(a.priceUnderOrEq500 || 0)}`;

  document.getElementById('imei-kpi-billing').textContent = fmtNum(paidHkt);
  document.getElementById('imei-kpi-billing-sub').textContent =
    `Billing: ${fmtNum(regSt.BILLING)} · BPPM: ${fmtNum(regSt.BPPM)} · Bebas: ${fmtNum(regSt.PEMBEBASAN)}`;

  document.getElementById('imei-kpi-pmi').textContent = `${fmtNum(a.pmiDevices || 0)} unit`;
  document.getElementById('imei-kpi-pmi-sub').textContent =
    `${fmtNum(a.pmiQrCount || 0)} penumpang PMI · Median SLA ${a.medianSla !== null && a.medianSla !== undefined ? a.medianSla + ' mnt' : '—'}`;

  // 3. Charts
  renderImeiCharts(a);

  // 4. Table
  renderImeiTable(res);
};

const renderImeiCharts = (a) => {
  const tc = getThemeColors();
  const daily = a.dailySeries || [];

  // Chart 1: Daily HKT & Pungutan Combo
  if (imeiState.charts.trend) imeiState.charts.trend.destroy();
  const trendCtx = document.getElementById('imei-chart-trend');
  if (trendCtx && daily.length > 0) {
    imeiState.charts.trend = new Chart(trendCtx, {
      type: 'bar',
      data: {
        labels: daily.map(d => d.date.slice(5)),
        datasets: [
          {
            type: 'bar',
            label: 'Unit HKT',
            data: daily.map(d => d.hktCount),
            backgroundColor: tc.navy,
            borderRadius: 4,
            yAxisID: 'y',
            maxBarThickness: 28,
          },
          {
            type: 'line',
            label: 'Pungutan (Rp)',
            data: daily.map(d => d.pungutan),
            borderColor: tc.accent,
            backgroundColor: tc.accent,
            tension: 0.28,
            pointRadius: daily.length > 60 ? 0 : 2.2,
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
          x: { grid: { display: false }, ticks: { color: tc.text, font: { size: 10 }, maxTicksLimit: 14 } },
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
  const regSt = a.regStatusCounts || { PEMBEBASAN: 0, BILLING: 0, BPPM: 0, PENDING: 0 };
  const refSt = a.refStatusCounts || { SAMA: 0, LEBIH_BESAR: 0, LEBIH_KECIL: 0, TIDAK_ADA: 0 };
  let dLabels, dVals, dColors;
  if (donutMode === 'status') {
    dLabels = ['Pembebasan', 'Billing', 'BPPM', 'Pending'];
    dVals = [regSt.PEMBEBASAN, regSt.BILLING, regSt.BPPM, regSt.PENDING];
    dColors = ['#059669', '#2563eb', '#d97706', '#94a3b8'];
  } else {
    dLabels = ['Sama Referensi', 'Tidak Ada Ref', 'Lebih Besar Ref', 'Lebih Kecil Ref'];
    dVals = [refSt.SAMA, refSt.TIDAK_ADA, refSt.LEBIH_BESAR, refSt.LEBIH_KECIL];
    dColors = ['#059669', '#94a3b8', '#2563eb', '#dc2626'];
  }
  if (imeiState.charts.donut) imeiState.charts.donut.destroy();
  const donutCtx = document.getElementById('imei-chart-donut');
  if (donutCtx) {
    imeiState.charts.donut = new Chart(donutCtx, {
      type: 'doughnut',
      data: { labels: dLabels, datasets: [{ data: dVals, backgroundColor: dColors, borderWidth: 0 }] },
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

  // Chart 3: Top 10 Devices
  const topDevs = a.topDevices || [];
  if (imeiState.charts.devices) imeiState.charts.devices.destroy();
  const devCtx = document.getElementById('imei-chart-devices');
  if (devCtx) {
    imeiState.charts.devices = new Chart(devCtx, {
      type: 'bar',
      data: {
        labels: topDevs.map(d => String(d.name || '').slice(0, 26)),
        datasets: [{ label: 'Unit', data: topDevs.map(d => d.count), backgroundColor: tc.navy, borderRadius: 4, maxBarThickness: 22 }],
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

  // Chart 4: Top 10 Voyages or Countries
  const originMode = document.getElementById('imei-origin-mode')?.value || 'voyage';
  const originList = originMode === 'country' ? (a.topCountries || []) : (a.topVoyages || []);
  if (imeiState.charts.origin) imeiState.charts.origin.destroy();
  const origCtx = document.getElementById('imei-chart-origin');
  if (origCtx) {
    imeiState.charts.origin = new Chart(origCtx, {
      type: 'bar',
      data: {
        labels: originList.map(d => d.name),
        datasets: [{ label: 'Unit HKT', data: originList.map(d => d.count), backgroundColor: tc.accent, borderRadius: 4, maxBarThickness: 22 }],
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

const statusBadgeHtml = (st) => {
  if (st === 'BILLING') return '<span class="doc-badge badge-CD">BILLING</span>';
  if (st === 'BPPM') return '<span class="doc-badge badge-IMEI">BPPM</span>';
  if (st === 'PEMBEBASAN') return '<span class="doc-badge badge-PIBK">PEMBEBASAN</span>';
  return `<span class="loc-pill">${esc(st || 'PENDING')}</span>`;
};

const refBadgeHtml = (ref) => {
  if (ref === 'LEBIH KECIL DARI REFERENSI') return '<span class="doc-badge" style="background:var(--red-soft);color:var(--red);">DI BAWAH REF</span>';
  if (ref === 'LEBIH BESAR DARI REFERENSI') return '<span class="doc-badge badge-CD">DI ATAS REF</span>';
  if (ref === 'SAMA DENGAN REFERENSI') return '<span class="doc-badge badge-PIBK">SESUAI REF</span>';
  return '<span class="loc-pill">TANPA REF</span>';
};

const renderPagination = (totalItems, res) => {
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

  const goPage = (nextP) => {
    imeiState.page = nextP;
    if (isPageInChunk(res.tableRows, res.chunkStart, nextP)) {
      renderImeiTable(res);
    } else {
      fetchImeiView({ usePreset: Boolean(imeiState.activePreset), fullLoader: false });
    }
  };

  el.querySelector('[data-idir="prev"]')?.addEventListener('click', () => {
    if (imeiState.page > 1) goPage(imeiState.page - 1);
  });
  el.querySelector('[data-idir="next"]')?.addEventListener('click', () => {
    if (imeiState.page < totalPages) goPage(imeiState.page + 1);
  });
};

const renderImeiTable = (res) => {
  const thead = document.getElementById('imei-detail-thead');
  const tbody = document.getElementById('imei-detail-tbody');
  const cntEl = document.getElementById('imei-table-count');
  if (!thead || !tbody || !res) return;

  const subtab = res.subtab || imeiState.activeSubtab;
  const totalItems = Number(res.tableTotal || 0);
  const slice = sliceChunkPage(res.tableRows, res.chunkStart, imeiState.page);

  if (subtab === 'penetapan') {
    thead.innerHTML = `
      <tr>
        <th>Tgl</th><th>QR Code</th><th>Identitas / Nama</th><th>Flight</th>
        <th>Merk/Tipe HKT</th><th>Status</th><th>Harga (USD)</th><th>Ref. Harga</th>
        <th>Total Pungutan</th><th>Petugas</th>
      </tr>
    `;
    if (cntEl) cntEl.textContent = `${fmtNum(totalItems)} item penetapan REGIM`;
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
    renderPagination(totalItems, res);
    return;
  }

  if (subtab === 'rekam') {
    thead.innerHTML = `
      <tr>
        <th>Waktu Rekam</th><th>No Dokumen</th><th>QR Code</th><th>Paspor</th>
        <th>HKT 1</th><th>HKT 2</th><th>Status Awal</th><th>Status Penelitian</th><th>Petugas</th>
      </tr>
    `;
    if (cntEl) cntEl.textContent = `${fmtNum(totalItems)} registrasi rekam IMEI`;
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
    renderPagination(totalItems, res);
    return;
  }

  // Subtab C: Kinerja Petugas
  thead.innerHTML = `
    <tr>
      <th>Nama Petugas</th><th>NIP</th><th>Rekam IMEI</th><th>Penetapan (QR)</th>
      <th>Unit HKT</th><th>Billing / BPPM</th><th>Di Bawah Ref</th><th>Rata-rata SLA</th><th>Total Pungutan (Dedup)</th>
    </tr>
  `;
  if (cntEl) cntEl.textContent = `${fmtNum(totalItems)} petugas pemeriksa`;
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
        <td class="num mono">${o.medianSla !== null && o.medianSla !== undefined ? o.medianSla + ' mnt' : '—'}</td>
        <td class="num" style="font-weight:700;color:var(--green);">${fmtIDRFull(o.pungutan)}</td>
      </tr>
    `).join('')
    : '<tr><td colspan="9" class="text-muted" style="text-align:center;padding:24px;">Tidak ada data petugas pada filter aktif.</td></tr>';
  renderPagination(totalItems, res);
};

// ============================================================
// ADMIN EXCEL UPLOAD -> MONTHLY SHARDS + SHEET APPEND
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
  if (subEl) subEl.textContent = 'Membuka sesi upload aman ke server privat…';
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
    subEl.textContent = 'Menggabungkan anti-duplikat ke shard bulanan, memperbarui REKAP & Summary Index v3…';
  }
  await waitNextPaint();

  const commitRes = await callImeiApi('upload_commit', { uploadId });
  if (commitRes.meta) setCachedImeiMeta(commitRes.meta);
  return commitRes;
};

const handleUploadedFiles = async (fileList) => {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  if (!window.XLSX) {
    setFeedback('Library SheetJS belum siap. Refresh halaman lalu coba lagi.', true);
    return;
  }

  const mode = document.getElementById('imei-upload-mode')?.value || 'merge';
  setFeedback('');
  setStatusBadge('Mengunggah file Excel IMEI…', 'is-loading');
  setLoadingUi(true, true, `Membaca ${files.length} file Excel IMEI…`, 'Mendeteksi sheet DATA REKAM IMEI & DATA PENETAPAN REGIM secara otomatis…');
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
      setLoadingUi(false, true);
      updateHeaderFromMeta(imeiState.lastData?.meta);
      setFeedback('Tidak ditemukan kolom DATA REKAM IMEI atau DATA PENETAPAN REGIM di file yang diunggah.', true);
      return;
    }

    const commitRes = await uploadToImeiCloud(incomingRekam, incomingPenetapan, mode, files.map(f => f.name));
    const st = commitRes.stats || {};
    const cm = commitRes.meta || {};
    const capNote = commitRes.sheetSynced === false && commitRes.sheetNote ? ` · Catatan: ${commitRes.sheetNote}` : '';

    // Clear query cache & pull lightweight ~25 KB refreshed dashboard
    imeiState.cache.clear();
    imeiState.page = 1;
    await fetchImeiView({ usePreset: true, fullLoader: true, force: true });

    setFeedback(
      `Tersimpan permanen ke TermiDash IMEI Live Database (v${cm.dataVersion || '1'}): ` +
      `+${fmtNum(st.rekamAdded || 0)} rekam baru` +
      (st.rekamUpdated ? ` (${fmtNum(st.rekamUpdated)} diperbarui)` : '') +
      `, +${fmtNum(st.penetapanAdded || 0)} penetapan baru` +
      (st.penetapanUpdated ? ` (${fmtNum(st.penetapanUpdated)} diperbarui)` : '') +
      ` · Total database: ${fmtNum(st.rekamTotal || 0)} Rekam & ${fmtNum(st.penetapanTotal || 0)} REGIM.${capNote} Sumber: ${detectedSheets.join(' · ')}`
    );
  } catch (err) {
    console.error('Upload file Excel IMEI gagal:', err);
    setLoadingUi(false, true);
    updateHeaderFromMeta(imeiState.lastData?.meta);
    setFeedback(`Gagal menyimpan ke Google Sheet Live: ${err?.message || err}`, true);
  }
};

// ============================================================
// ON-DEMAND EXPORT (Excel / CSV via Server Export Endpoint)
// ============================================================

const exportImeiFiltered = async (fmt) => {
  if (!window.XLSX || !imeiState.lastData?.analytics) return;
  const subtab = imeiState.activeSubtab === 'rekam' ? 'rekam' : 'penetapan';
  const btnId = fmt === 'csv' ? 'imei-export-csv' : 'imei-export-xlsx';
  const btn = document.getElementById(btnId);
  const origLabel = btn?.textContent || '';
  if (btn) { btn.disabled = true; btn.textContent = 'Menyiapkan…'; }

  try {
    const payload = buildQueryPayload(Boolean(imeiState.activePreset));
    const res = await callImeiApi('export_imei', { ...payload, subtab, limit: 10000 });
    const rows = res.rows || [];
    const from = res.resolvedFrom || 'all';
    const to = res.resolvedTo || 'all';
    const wb = window.XLSX.utils.book_new();

    const mapped = subtab === 'rekam'
      ? rows.map(r => ({
        'Tanggal': r.dateStr, 'Waktu Rekam': r.waktuRekam, 'No Dokumen': r.noDok,
        'QR Code': r.qrCode, 'Paspor': r.paspor, 'HKT 1': r.hkt1, 'HKT 2': r.hkt2,
        'Status Awal': r.statusAwal, 'Status Penelitian': r.statusPenelitian, 'Petugas': r.namaPetugas,
      }))
      : rows.map(p => ({
        'Tanggal': p.dateStr, 'QR Code': p.qrCode, 'No Penyelesaian': p.noPenyelesaian,
        'Identitas': p.identitas, 'Nama Lengkap': p.nama, 'Negara': p.kodeNegara,
        'No Voyage': p.noVoyage, 'Merk/Tipe HKT': p.merkTipe, 'Storage': p.storage,
        'Status Registrasi': p.statusReg, 'Harga Petugas (USD)': p.hargaPetugasUsd,
        'Referensi Harga': p.hargaRefStatus, 'Jenis Pembebasan': p.jenisPembebasan,
        'BM (Rp)': p.bm, 'PPN (Rp)': p.ppn, 'PPh (Rp)': p.pph,
        'Total Pungutan (Rp)': p.totalPungutan, 'SLA (Menit)': p.slaMinutes ?? '', 'Petugas': p.namaPetugas,
      }));

    if (fmt === 'csv') {
      window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(mapped), 'Data_IMEI');
      window.XLSX.writeFile(wb, `TermiDash_IMEI_${from}_sd_${to}.csv`, { bookType: 'csv' });
    } else {
      const a = imeiState.lastData.analytics;
      const summaryRows = [
        { Metrik: 'Total Registrasi / Penumpang', Nilai: a.totalRegistrations },
        { Metrik: 'Total Unit HKT', Nilai: a.totalHkt },
        { Metrik: 'Total Pungutan (Rp, Dedup per QR)', Nilai: a.totalPungutan },
        { Metrik: 'Total BM (Rp)', Nilai: a.totalBm },
        { Metrik: 'Total PPN (Rp)', Nilai: a.totalPpn },
        { Metrik: 'Total PPh (Rp)', Nilai: a.totalPph },
        { Metrik: 'Memiliki Referensi Harga (Item)', Nilai: a.hasRefCount },
        { Metrik: 'Di Bawah Referensi Harga (Item)', Nilai: a.refStatusCounts?.LEBIH_KECIL || 0 },
        { Metrik: 'Pembebasan PMI (Unit)', Nilai: a.pmiDevices },
        { Metrik: 'Median SLA Penetapan (Menit)', Nilai: a.medianSla ?? '-' },
      ];
      window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(summaryRows), 'RINGKASAN');
      window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(mapped), subtab === 'rekam' ? 'REKAM_IMEI' : 'PENETAPAN_REGIM');
      window.XLSX.writeFile(wb, `TermiDash_IMEI_${from}_sd_${to}.xlsx`, { bookType: 'xlsx' });
    }

    if (res.truncated) {
      setFeedback(`Ekspor selesai (dibatasi ${fmtNum(rows.length)} baris terbaru agar ringan di perangkat — persempit filter tanggal untuk ekspor penuh periode tertentu).`);
    }
  } catch (err) {
    setFeedback(`Gagal mengekspor Data IMEI: ${err?.message || err}`, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = origLabel; }
  }
};

// ============================================================
// GATE SYNC, ADMIN UPDATE CONTROLS & EVENT WIRING
// ============================================================

const syncAdminUploadUi = () => {
  const promptEl = document.getElementById('imei-admin-prompt');
  const panelEl = document.getElementById('imei-admin-panel');
  const btnEl = document.getElementById('imei-admin-toggle-btn');

  const showPrompt = !imeiState.adminUnlocked && imeiState.adminPromptOpen;
  const showPanel = imeiState.adminUnlocked && imeiState.adminPanelOpen;

  if (promptEl) { promptEl.hidden = !showPrompt; promptEl.style.display = showPrompt ? '' : 'none'; }
  if (panelEl) { panelEl.hidden = !showPanel; panelEl.style.display = showPanel ? '' : 'none'; }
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
  imeiState.loaded = false;
  imeiState.lastData = null;
  imeiState.cache.clear();
  lockAdminUpdate();
  const tbody = document.getElementById('imei-detail-tbody');
  if (tbody) tbody.innerHTML = '';
  const ins = document.getElementById('imei-insights-grid');
  if (ins) ins.innerHTML = '';
  setFeedback('');
};

const applyImeiGateUi = (unlocked = isInternalUnlocked(), loadNow = false) => {
  const gate = document.getElementById('imei-gate');
  const workspace = document.getElementById('imei-workspace');
  if (gate) { gate.hidden = unlocked; gate.style.display = unlocked ? 'none' : ''; }
  if (workspace) { workspace.hidden = !unlocked; workspace.style.display = unlocked ? '' : 'none'; }
  const userEl = document.getElementById('imei-user-name');
  if (userEl && unlocked) userEl.textContent = getInternalUsername();

  if (!unlocked) {
    clearImeiDom();
  } else {
    syncAdminUploadUi();
    // Free any bloated legacy v1/v2 IndexedDB cache so mobile devices reclaim RAM/storage immediately
    if (!imeiState.legacyPurged) {
      imeiState.legacyPurged = true;
      clearImeiDatasetFromDb().catch(() => {});
    }
    if (loadNow || document.getElementById('tab-imei')?.classList.contains('active')) {
      if (imeiState.loaded && imeiState.lastData) {
        setLoadingUi(false, true);
        renderImeiResponse(imeiState.lastData);
      } else {
        fetchImeiView({ usePreset: true, fullLoader: true });
      }
    }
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
    if (imeiState.adminPromptOpen) document.getElementById('imei-admin-password')?.focus();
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
    if (passEl) passEl.type = passEl.type === 'password' ? 'text' : 'password';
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
      if (errEl) { errEl.textContent = 'Password admin update tidak sesuai. Silakan periksa kembali.'; errEl.hidden = false; }
      passEl?.focus();
      passEl?.select();
    }
  });

  document.getElementById('imei-admin-lock-btn')?.addEventListener('click', lockAdminUpdate);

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

  // Reload button (clears query cache & pulls fresh ~25 KB view)
  document.getElementById('imei-sync-cloud-btn')?.addEventListener('click', () => {
    imeiState.cache.clear();
    setFeedback('');
    fetchImeiView({ usePreset: Boolean(imeiState.activePreset), fullLoader: true, force: true });
  });

  // Presets & Filters (server-side query)
  document.querySelectorAll('#imei-preset-pills .preset-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      imeiState.activePreset = btn.dataset.ipreset || 'all';
      imeiState.page = 1;
      document.querySelectorAll('#imei-preset-pills .preset-pill').forEach(b => b.classList.toggle('active', b === btn));
      fetchImeiView({ usePreset: true, fullLoader: true });
    });
  });

  const triggerManualFilter = () => {
    imeiState.activePreset = '';
    imeiState.page = 1;
    document.querySelectorAll('#imei-preset-pills .preset-pill').forEach(b => b.classList.remove('active'));
    fetchImeiView({ usePreset: false, fullLoader: true });
  };

  document.getElementById('imei-apply-btn')?.addEventListener('click', triggerManualFilter);
  ['imei-status-filter', 'imei-ref-filter'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', () => {
      imeiState.page = 1;
      fetchImeiView({ usePreset: Boolean(imeiState.activePreset), fullLoader: true });
    });
  });
  document.getElementById('imei-search')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); triggerManualFilter(); }
  });

  // Chart toggles (instant client-side redraw from already-loaded analytics)
  document.getElementById('imei-donut-mode')?.addEventListener('change', () => {
    if (imeiState.lastData?.analytics) renderImeiCharts(imeiState.lastData.analytics);
  });
  document.getElementById('imei-origin-mode')?.addEventListener('change', () => {
    if (imeiState.lastData?.analytics) renderImeiCharts(imeiState.lastData.analytics);
  });

  // Subtab & Sort (lightweight table refresh without hiding KPIs/charts)
  document.querySelectorAll('#imei-subtab-pills .preset-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      imeiState.activeSubtab = btn.dataset.subtab || 'penetapan';
      imeiState.page = 1;
      document.querySelectorAll('#imei-subtab-pills .preset-pill').forEach(b => b.classList.toggle('active', b === btn));
      fetchImeiView({ usePreset: Boolean(imeiState.activePreset), fullLoader: false });
    });
  });
  document.getElementById('imei-table-sort')?.addEventListener('change', () => {
    imeiState.page = 1;
    fetchImeiView({ usePreset: Boolean(imeiState.activePreset), fullLoader: false });
  });

  // Export
  document.getElementById('imei-export-xlsx')?.addEventListener('click', () => exportImeiFiltered('xlsx'));
  document.getElementById('imei-export-csv')?.addEventListener('click', () => exportImeiFiltered('csv'));
};

export const initImei = (appState) => {
  wireImeiControls();
  applyImeiGateUi(isInternalUnlocked(), false);
  if (appState) appState.reloadImeiIfActive = () => {
    if (isInternalUnlocked() && imeiState.lastData?.analytics && document.getElementById('tab-imei')?.classList.contains('active')) {
      renderImeiCharts(imeiState.lastData.analytics);
    }
  };
};

export const openImeiView = () => {
  wireImeiControls();
  applyImeiGateUi(isInternalUnlocked(), true);
};
