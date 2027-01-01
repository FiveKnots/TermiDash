// ============================================================
// COMMODITY VIEW COMPONENT — Private PATOPS CD + PIBK API Proxy
// All filtering, aggregation, and pagination run server-side inside
// Google Apps Script against the Restricted Commodity spreadsheet.
// ============================================================
import { fmtIDR, fmtIDRFull, fmtNum } from '../utils.js';
import {
  isInternalUnlocked,
  getInternalUsername,
  setInternalUnlocked,
  onInternalAuthChange,
  callCommodityApi,
  renderAccessGate,
  wireAccessGate,
} from '../auth.js?v=20261228f';

const PAGE_SIZE = 20;
const CHUNK_PAGES = 5;

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const EYE_ICON_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';

const renderTruncatedDesc = (text, meta = '') => {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return '—';
  if (raw.length <= 25) return `<span class="comm-desc-short">${esc(raw)}</span>`;
  return `
    <span class="comm-desc-cell">
      <span class="comm-desc-short">${esc(raw.slice(0, 25))}…</span>
      <button type="button" class="comm-desc-eye-btn" data-full-desc="${esc(raw)}" data-desc-meta="${esc(meta)}" aria-label="Lihat uraian lengkap" title="Lihat uraian lengkap">${EYE_ICON_SVG}</button>
    </span>
  `;
};

export const CommodityView = () => {
  return `
    <div id="tab-commodity" class="tab-panel">

      <!-- AUTH GATE (shown when locked) -->
      ${renderAccessGate({
        prefix: 'comm',
        title: 'Akses Terbatas — Commodity Intelligence',
        desc: 'Halaman ini mengakses data detail komoditas serta identitas penumpang (Nama &amp; Nomor Paspor) melalui Private API Proxy. Masuk dengan akun internal untuk melanjutkan.',
        buttonLabel: 'Buka Halaman Commodity',
        ariaLabel: 'Autentikasi Akses Commodity Intelligence',
      })}

      <!-- PROTECTED WORKSPACE (hidden until unlocked) -->
      <div id="comm-workspace" hidden>

      <!-- STATUS & FILTER BAR -->
      <section class="filters-bar" aria-label="Filter data komoditas">
        <div class="filters-top-row">
          <div class="preset-pills" id="comm-preset-pills">
            <button type="button" class="preset-pill" data-cpreset="30d">30 Hari</button>
            <button type="button" class="preset-pill" data-cpreset="90d">90 Hari</button>
            <button type="button" class="preset-pill active" data-cpreset="2026">2026 YTD</button>
            <button type="button" class="preset-pill" data-cpreset="2025">2025</button>
            <button type="button" class="preset-pill" data-cpreset="all">Semua Tahun</button>
          </div>
          <div class="quick-export-group">
            <div class="lookup-session-meta comm-session-meta">
              <span id="comm-status-badge" class="live-badge">Menunggu dibuka…</span>
              <span class="lookup-user-pill">User: <strong id="comm-user-name">PabeanTerminal</strong></span>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="comm-export-xlsx">Excel</button>
            <button type="button" class="btn btn-secondary btn-sm" id="comm-export-csv">CSV</button>
            <button type="button" class="btn btn-ghost btn-sm" id="comm-reload-btn">Muat Ulang</button>
            <button type="button" class="btn btn-ghost btn-sm" id="comm-logout-btn">Kunci Halaman</button>
          </div>
        </div>

        <div class="filters-controls-row">
          <div class="filter-group">
            <label for="comm-date-from">TANGGAL MULAI</label>
            <input type="date" id="comm-date-from" class="filter-input" />
          </div>
          <div class="filter-group">
            <label for="comm-date-to">TANGGAL AKHIR</label>
            <input type="date" id="comm-date-to" class="filter-input" />
          </div>
          <div class="filter-group">
            <label for="comm-jenis">JENIS DOKUMEN</label>
            <select id="comm-jenis" class="filter-input">
              <option value="ALL">Semua (CD &amp; PIBK)</option>
              <option value="CD">CD (Customs Declaration)</option>
              <option value="PIBK">PIBK (BC 2.1)</option>
            </select>
          </div>
          <div class="filter-group filter-group-search" style="flex: 1.4;">
            <label for="comm-search">CARI KOMODITAS / HS / PENUMPANG</label>
            <input type="search" id="comm-search" class="filter-input" placeholder="HS code, uraian, asal, paspor, no dok…" />
          </div>
          <button type="button" class="btn btn-navy apply-btn" id="comm-apply-btn">Terapkan</button>
        </div>
      </section>

      <!-- LOADING STATE (shown while querying Private API Proxy) -->
      <section class="section-box td-loading-panel" id="comm-loading-state" role="status" aria-live="polite" hidden>
        <div class="td-loading-spinner" aria-hidden="true"></div>
        <p class="td-loading-title">Memuat Commodity Live Database…</p>
        <p class="td-loading-sub" id="comm-loading-sub">Menghubungi Private API Proxy untuk memproses ringkasan komoditas &amp; penumpang CD/PIBK. Mohon tunggu sejenak.</p>
        <div class="td-progress-track" aria-hidden="true"><div class="td-progress-bar"></div></div>
        <div class="td-skel-grid" aria-hidden="true">
          <div class="td-skel-block td-skel-kpi"></div>
          <div class="td-skel-block td-skel-kpi"></div>
          <div class="td-skel-block td-skel-kpi"></div>
          <div class="td-skel-block td-skel-kpi"></div>
        </div>
        <div class="td-skel-rows" aria-hidden="true">
          <div class="td-skel-block td-skel-row"></div>
          <div class="td-skel-block td-skel-row"></div>
        </div>
      </section>

      <!-- DATA CONTENT (hidden while loading) -->
      <div id="comm-data-content">

      <!-- KPI GRID -->
      <section class="kpi-grid" aria-label="KPI Komoditas">
        <div class="kpi-card primary">
          <div class="kpi-label">TOP HS CODE (VOLUME)</div>
          <div class="kpi-value" id="kpi-top-hs">—</div>
          <div class="kpi-sub" id="kpi-top-hs-desc">Memuat data komoditas…</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">TOP ORIGIN PORT</div>
          <div class="kpi-value" id="kpi-top-port">—</div>
          <div class="kpi-sub" id="kpi-top-port-vol">— item tercatat</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">AVG CUSTOMS VALUE / ITEM</div>
          <div class="kpi-value" id="kpi-avg-val">—</div>
          <div class="kpi-sub" id="kpi-comm-volume">— item · — dokumen</div>
        </div>
        <div class="kpi-card accent">
          <div class="kpi-label">HIGHEST SINGLE ITEM VALUE</div>
          <div class="kpi-value" id="kpi-high-val">—</div>
          <div class="kpi-sub" id="kpi-high-desc">—</div>
        </div>
      </section>

      <!-- CHARTS -->
      <section class="charts-row">
        <div class="chart-box" style="flex: 2; min-width: 280px;">
          <div class="chart-header">
            <span class="chart-title">TOP 8 HS CODES (BY ITEM FREQUENCY)</span>
          </div>
          <div class="chart-canvas-wrap"><canvas id="chart-hs-bar"></canvas></div>
        </div>
        <div class="chart-box" style="flex: 1; min-width: 260px;">
          <div class="chart-header">
            <span class="chart-title">TOP COMMODITY ORIGINS</span>
          </div>
          <div class="chart-canvas-wrap"><canvas id="chart-origin-doughnut"></canvas></div>
        </div>
      </section>

      <!-- SEBARAN PETUGAS PENETAPAN (PATOPS) -->
      <section class="section-box comm-officer-section" aria-label="Sebaran Petugas Penetapan PATOPS">
        <div class="comm-off-head">
          <div>
            <span class="chart-title">SEBARAN PETUGAS PENETAPAN DOKUMEN (PATOPS)</span>
            <p class="comm-off-sub" id="comm-off-subtitle">Distribusi dokumen CD &amp; PIBK unik per petugas penetapan pada periode filter aktif.</p>
          </div>
          <div class="comm-off-controls">
            <input type="search" id="comm-officer-search" class="filter-input comm-off-search" placeholder="Cari nama / NIP petugas…" autocomplete="off" />
            <select id="comm-officer-sort" class="filter-input comm-off-sort">
              <option value="total">Total Dokumen Tertinggi</option>
              <option value="cd">Dokumen CD Terbanyak</option>
              <option value="pibk">Dokumen PIBK Terbanyak</option>
              <option value="value">Nilai Pabean Tertinggi</option>
              <option value="bayar">Total Bayar Tertinggi</option>
              <option value="name">Nama Petugas (A–Z)</option>
            </select>
            <button type="button" class="btn btn-secondary btn-sm" id="comm-officer-export" disabled>Excel Petugas</button>
          </div>
        </div>

        <div class="comm-off-summary" id="comm-off-summary">
          <div class="comm-off-stat">
            <span class="comm-off-stat-lbl">Petugas Aktif</span>
            <span class="comm-off-stat-val mono" id="comm-off-total">—</span>
          </div>
          <div class="comm-off-stat">
            <span class="comm-off-stat-lbl">Dokumen Terpetakan</span>
            <span class="comm-off-stat-val mono" id="comm-off-assigned">—</span>
          </div>
          <div class="comm-off-stat">
            <span class="comm-off-stat-lbl">Rata-rata / Petugas</span>
            <span class="comm-off-stat-val mono" id="comm-off-avg">—</span>
          </div>
          <div class="comm-off-stat">
            <span class="comm-off-stat-lbl">Petugas Terbanyak</span>
            <span class="comm-off-stat-val" id="comm-off-top">—</span>
          </div>
        </div>

        <div id="comm-off-empty" class="comm-off-empty" hidden style="display:none;">
          <p class="comm-off-empty-title" id="comm-off-empty-title">Data Petugas Penetapan Belum Tersedia pada Rentang Ini</p>
          <p class="comm-off-empty-sub" id="comm-off-empty-sub">Perbarui Apps Script Commodity lalu jalankan menu <strong>TermiDash Commodity → Isi Petugas Penetapan (Backfill PATOPS)…</strong> sekali di Google Sheet agar data petugas penetapan CD &amp; PIBK langsung terisi.</p>
        </div>

        <div id="comm-off-body">
          <div class="comm-off-chart-wrap">
            <canvas id="chart-comm-officers"></canvas>
          </div>
          <div class="table-scroll">
            <table class="detail-table comm-off-table">
              <thead>
                <tr>
                  <th class="num">No</th>
                  <th>Nama Petugas Penetapan</th>
                  <th>NIP</th>
                  <th class="num">CD</th>
                  <th class="num">PIBK</th>
                  <th class="num">Total Dok</th>
                  <th>Porsi</th>
                  <th class="num">Terminal (T3 / 2F)</th>
                  <th class="num">Nilai Pabean</th>
                  <th class="num">Total Bayar</th>
                </tr>
              </thead>
              <tbody id="comm-officer-tbody"></tbody>
              <tfoot id="comm-officer-tfoot"></tfoot>
            </table>
          </div>
        </div>
      </section>

      <!-- JASTIP / PASSENGER PROFILING TABLE -->
      <section class="section-box">
        <div class="chart-header" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <span class="chart-title">PASSENGER &amp; COMMODITY PROFILING (JASTIP INDICATORS)</span>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <select id="comm-profile-mode" class="filter-input" style="padding:4px 8px; font-size:12px;">
              <option value="jastip">Prioritas Repeat / Indikasi Jastip</option>
              <option value="recent">Terbaru</option>
              <option value="qty">Qty Tertinggi</option>
            </select>
            <span id="comm-prof-count" class="text-muted" style="font-size:12px;">—</span>
          </div>
        </div>
        <div class="table-scroll">
          <table class="detail-table">
            <thead>
              <tr>
                <th>Nama Penumpang / Importir</th>
                <th>Identitas</th>
                <th>Freq</th>
                <th>Flight / Rute</th>
                <th>Uraian Barang</th>
                <th>Qty</th>
                <th>Satuan</th>
              </tr>
            </thead>
            <tbody id="profiling-tbody"></tbody>
          </table>
        </div>
        <div class="pagination" id="comm-prof-pagination"></div>
      </section>

      <!-- COMMODITY BREAKDOWN TABLE -->
      <section class="section-box">
        <div class="chart-header" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <span class="chart-title">ITEM-LEVEL COMMODITY &amp; VALUE BREAKDOWN</span>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <select id="comm-item-sort" class="filter-input" style="padding:4px 8px; font-size:12px;">
              <option value="value">Nilai Pabean Tertinggi</option>
              <option value="date">Tanggal Terbaru</option>
              <option value="bm">Estimasi BM Tertinggi</option>
            </select>
            <span id="comm-item-count" class="text-muted" style="font-size:12px;">—</span>
          </div>
        </div>
        <div class="table-scroll">
          <table class="detail-table">
            <thead>
              <tr>
                <th>Tanggal</th>
                <th>Jenis</th>
                <th>No Dokumen</th>
                <th>HS Code</th>
                <th>Uraian Barang</th>
                <th>Nilai Pabean</th>
                <th>Pembebasan (USD)</th>
                <th>Tarif BM</th>
                <th>Estimasi BM</th>
                <th>Petugas Penetapan</th>
              </tr>
            </thead>
            <tbody id="commodity-breakdown-tbody"></tbody>
          </table>
        </div>
        <div class="pagination" id="comm-item-pagination"></div>
      </section>

      </div>
      </div>

      <!-- FULL DESCRIPTION POPUP MODAL -->
      <div id="comm-desc-modal" class="comm-desc-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="comm-desc-modal-title" hidden style="display:none;">
        <div class="comm-desc-modal-card">
          <div class="comm-desc-modal-head">
            <div>
              <h3 class="comm-desc-modal-title" id="comm-desc-modal-title">Uraian Barang Lengkap</h3>
              <p class="comm-desc-modal-meta mono" id="comm-desc-modal-meta"></p>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="comm-desc-modal-close" aria-label="Tutup popup">Tutup</button>
          </div>
          <div class="comm-desc-modal-body" id="comm-desc-modal-body"></div>
          <div class="comm-desc-modal-foot">
            <span id="comm-desc-copy-status" class="copy-feedback"></span>
            <button type="button" class="btn btn-secondary btn-sm" id="comm-desc-modal-copy">Salin Teks</button>
          </div>
        </div>
      </div>
    </div>
  `;
};

const commState = {
  loaded: false,
  loading: false,
  wired: false,
  activePreset: '2026',
  profPage: 1,
  itemPage: 1,
  officerSearch: '',
  officerSort: 'total',
  lastData: null,
  cache: new Map(),
  reqSeq: 0,
  chartHsBar: null,
  chartOriginDoughnut: null,
  chartOfficers: null,
};

const waitNextPaint = () => new Promise(resolve => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 0));
  else setTimeout(resolve, 0);
});

const getThemeColors = () => {
  const cs = getComputedStyle(document.documentElement);
  return {
    text: cs.getPropertyValue('--text-dim').trim() || '#64748b',
    grid: cs.getPropertyValue('--chart-grid').trim() || '#e2e8f0',
    accent: cs.getPropertyValue('--navy').trim() || '#0f2942',
    gold: cs.getPropertyValue('--accent').trim() || '#b87612',
  };
};

const setCommBadge = (text, cls = '') => {
  const el = document.getElementById('comm-status-badge');
  if (el) {
    el.textContent = text;
    el.className = 'live-badge' + (cls ? ' ' + cls : '');
  }
};

const renderPagination = (containerId, page, totalItems, onPage) => {
  const el = document.getElementById(containerId);
  if (!el) return;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  const start = totalItems === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const end = Math.min(totalItems, page * PAGE_SIZE);

  el.innerHTML = `
    <span class="table-info" style="margin-right:auto;margin-left:0;">Menampilkan ${fmtNum(start)}–${fmtNum(end)} dari ${fmtNum(totalItems)} baris</span>
    <button type="button" class="page-btn" data-dir="prev" ${page <= 1 ? 'disabled' : ''}>← Sebelumnya</button>
    <span class="table-info" style="margin:0 6px;">Hal ${fmtNum(page)} / ${fmtNum(totalPages)}</span>
    <button type="button" class="page-btn" data-dir="next" ${page >= totalPages ? 'disabled' : ''}>Berikutnya →</button>
  `;
  el.querySelector('[data-dir="prev"]')?.addEventListener('click', () => {
    if (page > 1) onPage(page - 1);
  });
  el.querySelector('[data-dir="next"]')?.addEventListener('click', () => {
    if (page < totalPages) onPage(page + 1);
  });
};

const getFilteredSortedOfficers = (data) => {
  const raw = Array.isArray(data?.officerStats) ? data.officerStats : [];
  const q = (commState.officerSearch || '').trim().toLowerCase();
  const list = q
    ? raw.filter(o =>
        String(o.name || '').toLowerCase().includes(q) ||
        String(o.nip || '').toLowerCase().includes(q)
      )
    : raw.slice();

  const sortMode = commState.officerSort || 'total';
  list.sort((a, b) => {
    if (sortMode === 'cd') return (b.cdDocs - a.cdDocs) || (b.totalDocs - a.totalDocs);
    if (sortMode === 'pibk') return (b.pibkDocs - a.pibkDocs) || (b.totalDocs - a.totalDocs);
    if (sortMode === 'value') return (b.totalValue - a.totalValue) || (b.totalDocs - a.totalDocs);
    if (sortMode === 'bayar') return (b.totalBayar - a.totalBayar) || (b.totalDocs - a.totalDocs);
    if (sortMode === 'name') return String(a.name || '').localeCompare(String(b.name || ''));
    return (b.totalDocs - a.totalDocs) || (b.totalValue - a.totalValue) || String(a.name || '').localeCompare(String(b.name || ''));
  });
  return list;
};

const renderOfficerDistribution = (data) => {
  const emptyEl = document.getElementById('comm-off-empty');
  const bodyEl = document.getElementById('comm-off-body');
  const exportBtn = document.getElementById('comm-officer-export');
  const tbody = document.getElementById('comm-officer-tbody');
  const tfoot = document.getElementById('comm-officer-tfoot');

  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  const rawStats = Array.isArray(data?.officerStats) ? data.officerStats : [];
  const summary = data?.officerSummary || {
    totalOfficers: rawStats.length,
    assignedDocs: rawStats.reduce((s, o) => s + (o.totalDocs || 0), 0),
    unassignedDocs: Math.max(0, (data?.uniqueDocs || 0) - rawStats.reduce((s, o) => s + (o.totalDocs || 0), 0)),
    totalDocs: data?.uniqueDocs || 0,
  };

  const pctMapped = summary.totalDocs > 0 ? Math.round((summary.assignedDocs / summary.totalDocs) * 1000) / 10 : 0;
  const avgDocs = summary.totalOfficers > 0 ? Math.round((summary.assignedDocs / summary.totalOfficers) * 10) / 10 : 0;
  const topOff = rawStats[0];

  setTxt('comm-off-total', summary.totalOfficers > 0 ? `${fmtNum(summary.totalOfficers)} petugas` : '0');
  setTxt('comm-off-assigned', summary.totalDocs > 0 ? `${fmtNum(summary.assignedDocs)} / ${fmtNum(summary.totalDocs)} (${pctMapped}%)` : '—');
  setTxt('comm-off-avg', summary.totalOfficers > 0 ? `${avgDocs.toLocaleString('id-ID')} dok` : '—');
  setTxt('comm-off-top', topOff ? `${topOff.name} (${fmtNum(topOff.totalDocs)} dok)` : '—');

  if (rawStats.length === 0) {
    if (commState.chartOfficers) { commState.chartOfficers.destroy(); commState.chartOfficers = null; }
    if (emptyEl) { emptyEl.hidden = false; emptyEl.style.display = 'block'; }
    if (bodyEl) { bodyEl.hidden = true; bodyEl.style.display = 'none'; }
    if (exportBtn) exportBtn.disabled = true;
    const titleEl = document.getElementById('comm-off-empty-title');
    const subEl = document.getElementById('comm-off-empty-sub');
    if (titleEl && subEl) {
      if (!data?.filteredCount) {
        titleEl.textContent = 'Tidak Ada Dokumen pada Filter Aktif';
        subEl.textContent = 'Ubah rentang tanggal atau filter pencarian di atas untuk melihat sebaran petugas penetapan.';
      } else {
        titleEl.textContent = 'Kolom Petugas Penetapan Belum Terisi pada Rentang Ini';
        subEl.innerHTML = `Sebanyak <strong>${fmtNum(summary.totalDocs)} dokumen</strong> pada rentang ini berasal dari data sebelum kolom Petugas Penetapan ditambahkan. Perbarui Apps Script Commodity lalu klik menu <strong>TermiDash Commodity → Isi Petugas Penetapan (Backfill PATOPS)…</strong> di Google Sheet (atau tunggu sync 2 jam berikutnya).`;
      }
    }
    if (tbody) tbody.innerHTML = '';
    if (tfoot) tfoot.innerHTML = '';
    return;
  }

  if (emptyEl) { emptyEl.hidden = true; emptyEl.style.display = 'none'; }
  if (bodyEl) { bodyEl.hidden = false; bodyEl.style.display = ''; }

  const list = getFilteredSortedOfficers(data);
  if (exportBtn) exportBtn.disabled = list.length === 0;

  const subNote = summary.unassignedDocs > 0
    ? `Menampilkan ${fmtNum(list.length)} petugas (${fmtNum(summary.assignedDocs)} dok terpetakan · ${fmtNum(summary.unassignedDocs)} dok lama tanpa nama petugas).`
    : `Menampilkan ${fmtNum(list.length)} petugas penetapan aktif (${fmtNum(summary.assignedDocs)} dokumen unik).`;
  setTxt('comm-off-subtitle', subNote);

  // Horizontal stacked bar chart (Top 12 officers by current sort)
  const tc = getThemeColors();
  const top12 = list.slice(0, 12);
  if (commState.chartOfficers) { commState.chartOfficers.destroy(); commState.chartOfficers = null; }
  const offCtx = document.getElementById('chart-comm-officers');
  if (offCtx && top12.length > 0) {
    commState.chartOfficers = new Chart(offCtx, {
      type: 'bar',
      data: {
        labels: top12.map(o => o.name.length > 24 ? o.name.slice(0, 23) + '…' : o.name),
        datasets: [
          {
            label: 'CD',
            data: top12.map(o => o.cdDocs || 0),
            backgroundColor: '#2563eb',
            borderRadius: 4,
            maxBarThickness: 22,
          },
          {
            label: 'PIBK',
            data: top12.map(o => o.pibkDocs || 0),
            backgroundColor: '#059669',
            borderRadius: 4,
            maxBarThickness: 22,
          },
        ],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            position: 'top',
            align: 'end',
            labels: { color: tc.text, boxWidth: 10, padding: 10, font: { size: 11 } },
          },
          tooltip: {
            callbacks: {
              afterBody: (items) => {
                const idx = items[0]?.dataIndex;
                const o = top12[idx];
                if (!o) return '';
                return `Total: ${fmtNum(o.totalDocs)} dok (${o.sharePct}%)\nNIP: ${o.nip}\nNilai Pabean: ${fmtIDR(o.totalValue)}`;
              },
            },
          },
        },
        scales: {
          x: { stacked: true, grid: { color: tc.grid }, ticks: { color: tc.text, precision: 0 } },
          y: { stacked: true, grid: { display: false }, ticks: { color: tc.text, font: { size: 11 } } },
        },
      },
    });
  }

  // Officer leaderboard table
  if (tbody) {
    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="10" class="text-muted" style="text-align:center;padding:20px;">Tidak ada petugas cocok dengan "${esc(commState.officerSearch)}".</td></tr>`;
    } else {
      const maxDocs = Math.max(1, ...list.map(o => o.totalDocs || 0));
      tbody.innerHTML = list.map((o, idx) => {
        const barW = Math.max(4, Math.round(((o.totalDocs || 0) / maxDocs) * 100));
        const locStr = `T3: ${fmtNum(o.t3Docs || 0)} · 2F: ${fmtNum(o.t2fDocs || 0)}` + (o.otherLocDocs > 0 ? ` · Lain: ${fmtNum(o.otherLocDocs)}` : '');
        return `
          <tr>
            <td class="num mono">${idx + 1}</td>
            <td style="font-weight:600; white-space:nowrap;">${esc(o.name)}</td>
            <td class="mono" style="white-space:nowrap;">${esc(o.nip || '-')}</td>
            <td class="num mono">${fmtNum(o.cdDocs || 0)}</td>
            <td class="num mono">${fmtNum(o.pibkDocs || 0)}</td>
            <td class="num mono" style="font-weight:700;">${fmtNum(o.totalDocs || 0)}</td>
            <td class="comm-off-share-cell">
              <div class="comm-off-share-wrap">
                <div class="comm-off-share-track"><div class="comm-off-share-fill" style="width:${barW}%"></div></div>
                <span class="mono comm-off-share-pct">${o.sharePct}%</span>
              </div>
            </td>
            <td class="num mono" style="white-space:nowrap; font-size:11.5px;">${locStr}</td>
            <td class="num mono">${fmtIDR(o.totalValue || 0)}</td>
            <td class="num mono" style="font-weight:600; color:var(--green, #059669);">${o.totalBayar > 0 ? fmtIDR(o.totalBayar) : '—'}</td>
          </tr>
        `;
      }).join('');
    }
  }

  if (tfoot) {
    if (list.length === 0) {
      tfoot.innerHTML = '';
    } else {
      const sumCd = list.reduce((s, o) => s + (o.cdDocs || 0), 0);
      const sumPibk = list.reduce((s, o) => s + (o.pibkDocs || 0), 0);
      const sumDocs = list.reduce((s, o) => s + (o.totalDocs || 0), 0);
      const sumT3 = list.reduce((s, o) => s + (o.t3Docs || 0), 0);
      const sumT2f = list.reduce((s, o) => s + (o.t2fDocs || 0), 0);
      const sumVal = list.reduce((s, o) => s + (o.totalValue || 0), 0);
      const sumBayar = list.reduce((s, o) => s + (o.totalBayar || 0), 0);
      tfoot.innerHTML = `
        <tr class="comm-off-foot">
          <td colspan="3">Grand Total (${fmtNum(list.length)} Petugas)</td>
          <td class="num mono">${fmtNum(sumCd)}</td>
          <td class="num mono">${fmtNum(sumPibk)}</td>
          <td class="num mono">${fmtNum(sumDocs)}</td>
          <td class="mono">100%</td>
          <td class="num mono">T3: ${fmtNum(sumT3)} · 2F: ${fmtNum(sumT2f)}</td>
          <td class="num mono">${fmtIDR(sumVal)}</td>
          <td class="num mono">${sumBayar > 0 ? fmtIDR(sumBayar) : '—'}</td>
        </tr>
      `;
    }
  }
};

const exportOfficerExcel = () => {
  if (!window.XLSX || !commState.lastData) return;
  const list = getFilteredSortedOfficers(commState.lastData);
  if (!list.length) return;
  const XLSX = window.XLSX;
  const aoa = [
    ['No', 'Nama Petugas Penetapan', 'NIP Petugas', 'Dokumen CD', 'Dokumen PIBK', 'Total Dokumen', 'Porsi (%)', 'Terminal 3', 'Terminal 2F', 'Lokasi Lain', 'Total Item', 'Nilai Pabean (IDR)', 'Total Bayar (IDR)'],
  ];
  list.forEach((o, i) => {
    aoa.push([
      i + 1,
      o.name || '-',
      String(o.nip || '-'),
      o.cdDocs || 0,
      o.pibkDocs || 0,
      o.totalDocs || 0,
      o.sharePct || 0,
      o.t3Docs || 0,
      o.t2fDocs || 0,
      o.otherLocDocs || 0,
      o.itemCount || 0,
      o.totalValue || 0,
      o.totalBayar || 0,
    ]);
  });
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  // Keep 18-digit NIP as text string
  for (let r = 1; r <= list.length; r++) {
    const addr = XLSX.utils.encode_cell({ r, c: 2 });
    if (ws[addr]) { ws[addr].t = 's'; ws[addr].z = '@'; }
  }
  ws['!cols'] = [
    { wch: 5 }, { wch: 28 }, { wch: 21 }, { wch: 12 }, { wch: 12 },
    { wch: 14 }, { wch: 10 }, { wch: 11 }, { wch: 11 }, { wch: 11 },
    { wch: 11 }, { wch: 18 }, { wch: 18 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sebaran_Petugas');
  const from = document.getElementById('comm-date-from')?.value || 'all';
  const to = document.getElementById('comm-date-to')?.value || 'all';
  XLSX.writeFile(wb, `TermiDash_Sebaran_Petugas_PATOPS_${from}_sd_${to}.xlsx`);
};

const renderCommodityResponse = (data) => {
  if (!data) return;
  commState.lastData = data;

  if (data.resolvedFrom) {
    const fEl = document.getElementById('comm-date-from');
    if (fEl) fEl.value = data.resolvedFrom;
  }
  if (data.resolvedTo) {
    const tEl = document.getElementById('comm-date-to');
    if (tEl) tEl.value = data.resolvedTo;
  }

  if (!data.filteredCount) {
    ['kpi-top-hs', 'kpi-top-port', 'kpi-avg-val', 'kpi-high-val'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.textContent = '—';
    });
    const sub = document.getElementById('kpi-top-hs-desc');
    if (sub) sub.textContent = 'Tidak ada data pada filter aktif';
    const portVol = document.getElementById('kpi-top-port-vol');
    if (portVol) portVol.textContent = '0 item tercatat';
    const vol = document.getElementById('kpi-comm-volume');
    if (vol) vol.textContent = '0 item · 0 dokumen';
    const hd = document.getElementById('kpi-high-desc');
    if (hd) hd.textContent = '—';
    if (commState.chartHsBar) { commState.chartHsBar.destroy(); commState.chartHsBar = null; }
    if (commState.chartOriginDoughnut) { commState.chartOriginDoughnut.destroy(); commState.chartOriginDoughnut = null; }
    renderOfficerDistribution(data);
    const pt = document.getElementById('profiling-tbody');
    if (pt) pt.innerHTML = '<tr><td colspan="7" class="text-muted" style="text-align:center;padding:24px;">Tidak ada data sesuai filter.</td></tr>';
    const bt = document.getElementById('commodity-breakdown-tbody');
    if (bt) bt.innerHTML = '<tr><td colspan="10" class="text-muted" style="text-align:center;padding:24px;">Tidak ada data sesuai filter.</td></tr>';
    renderPagination('comm-prof-pagination', 1, 0, () => {});
    renderPagination('comm-item-pagination', 1, 0, () => {});
    return;
  }

  const topHs = data.topHs || { code: '—', count: 0, qty: 0, desc: '—' };
  document.getElementById('kpi-top-hs').textContent = topHs.code;
  document.getElementById('kpi-top-hs-desc').textContent = `${String(topHs.desc || '—').slice(0, 42)} (${fmtNum(topHs.count)} item · ${fmtNum(topHs.qty)} unit)`;

  const topPort = data.topPort || { name: '—', count: 0 };
  document.getElementById('kpi-top-port').textContent = topPort.name;
  document.getElementById('kpi-top-port-vol').textContent = `${fmtNum(topPort.count)} item tercatat`;

  document.getElementById('kpi-avg-val').textContent = data.avgValue > 0 ? fmtIDR(data.avgValue) : '—';
  document.getElementById('kpi-comm-volume').textContent = `${fmtNum(data.filteredCount)} item · ${fmtNum(data.uniqueDocs)} dokumen`;

  const hi = data.highestItem || { customsValue: 0, desc: '—', jenis: '', noDok: '' };
  document.getElementById('kpi-high-val').textContent = fmtIDR(hi.customsValue);
  document.getElementById('kpi-high-desc').textContent = `${String(hi.desc || '—').slice(0, 42)} (${hi.jenis} ${hi.noDok})`;

  // Render Charts (theme-aware)
  const tc = getThemeColors();
  const top8Hs = data.top8Hs || [];
  if (commState.chartHsBar) commState.chartHsBar.destroy();
  const barCtx = document.getElementById('chart-hs-bar');
  if (barCtx) {
    commState.chartHsBar = new Chart(barCtx, {
      type: 'bar',
      data: {
        labels: top8Hs.map(d => d.code),
        datasets: [{
          label: 'Jumlah Item',
          data: top8Hs.map(d => d.count),
          backgroundColor: tc.accent,
          borderRadius: 6,
          maxBarThickness: 42,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              afterLabel: (ctx) => {
                const h = top8Hs[ctx.dataIndex];
                return `${String(h.desc || '').slice(0, 45)}\nTotal Qty: ${fmtNum(h.qty)} | Nilai: ${fmtIDR(h.val)}`;
              },
            },
          },
        },
        scales: {
          y: { grid: { color: tc.grid }, ticks: { color: tc.text } },
          x: { grid: { display: false }, ticks: { color: tc.text } },
        },
      },
    });
  }

  const originPorts = data.originPorts || [];
  const donutLabels = originPorts.map(p => p.name);
  const donutVals = originPorts.map(p => p.count);
  if (data.otherPortsCount > 0) { donutLabels.push('Lainnya'); donutVals.push(data.otherPortsCount); }

  if (commState.chartOriginDoughnut) commState.chartOriginDoughnut.destroy();
  const doughCtx = document.getElementById('chart-origin-doughnut');
  if (doughCtx) {
    commState.chartOriginDoughnut = new Chart(doughCtx, {
      type: 'doughnut',
      data: {
        labels: donutLabels,
        datasets: [{
          data: donutVals,
          backgroundColor: ['#1e3a5f', '#2563eb', '#059669', '#d97706', '#0891b2', '#7c3aed', '#94a3b8'],
          borderWidth: 0,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '64%',
        plugins: {
          legend: {
            position: window.innerWidth <= 768 ? 'bottom' : 'right',
            labels: { color: tc.text, boxWidth: 10, padding: 10, font: { size: 11 } },
          },
        },
      },
    });
  }

const sliceChunkPage = (rows, chunkStart, page) => {
  const list = rows || [];
  if (chunkStart === undefined || chunkStart === null) return list;
  const offset = (page - 1) * PAGE_SIZE - chunkStart;
  if (offset < 0 || offset >= list.length) return [];
  return list.slice(offset, offset + PAGE_SIZE);
};

const isPageInChunk = (rows, chunkStart, page) => {
  if (chunkStart === undefined || chunkStart === null) return false;
  const startIdx = (page - 1) * PAGE_SIZE;
  return startIdx >= chunkStart && startIdx < chunkStart + (rows || []).length;
};

const renderCommodityTables = (data) => {
  if (!data) return;
  const profPage = commState.profPage || data.profPage || 1;
  const itemPage = commState.itemPage || data.itemPage || 1;

  // Profiling table
  const profCountEl = document.getElementById('comm-prof-count');
  if (profCountEl) profCountEl.textContent = `${fmtNum(data.repeatCount || 0)} identitas ≥3× kedatangan`;

  const profSlice = sliceChunkPage(data.profRows, data.profChunkStart, profPage);
  const profTbody = document.getElementById('profiling-tbody');
  if (profTbody) {
    profTbody.innerHTML = profSlice.map(item => {
      const freq = item.freq || 1;
      const badgeStyle = freq >= 5
        ? 'background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;'
        : freq >= 3
          ? 'background:#fffbeb;color:#b45309;border:1px solid #fde68a;'
          : 'background:var(--surface-2);color:var(--text-2);border:1px solid var(--border);';
      return `
        <tr>
          <td style="font-weight:600;">${esc(item.passengerName)}</td>
          <td class="mono">${esc(item.passport)}</td>
          <td><span class="doc-badge" style="${badgeStyle}">${freq}×</span></td>
          <td><span class="loc-pill">${esc(item.route)}</span></td>
          <td>${renderTruncatedDesc(item.desc, `${item.passengerName || '-'} · ${item.passport || '-'} · ${item.route || '-'}`)}</td>
          <td class="num" style="font-weight:700;">${fmtNum(item.qty)}</td>
          <td>${esc(item.unit)}</td>
        </tr>
      `;
    }).join('');
  }
  renderPagination('comm-prof-pagination', profPage, data.profTotal || 0, (nextP) => {
    commState.profPage = nextP;
    if (isPageInChunk(data.profRows, data.profChunkStart, nextP)) {
      renderCommodityTables(data);
    } else {
      fetchCommodityView({ usePreset: false, logAudit: false, fullLoader: false });
    }
  });

  // Item breakdown table
  const itemCountEl = document.getElementById('comm-item-count');
  if (itemCountEl) itemCountEl.textContent = `Total Nilai Pabean: ${fmtIDR(data.totalValue || 0)}`;

  const itemSlice = sliceChunkPage(data.itemRows, data.itemChunkStart, itemPage);
  const itemTbody = document.getElementById('commodity-breakdown-tbody');
  if (itemTbody) {
    itemTbody.innerHTML = itemSlice.map(item => `
      <tr>
        <td class="mono">${esc(item.dateStr || '—')}</td>
        <td><span class="doc-badge badge-${esc(item.jenis)}">${esc(item.jenis)}</span></td>
        <td class="mono">${esc(item.noDok)}</td>
        <td class="mono">${esc(item.hsCode)}</td>
        <td>${renderTruncatedDesc(item.desc, `${item.jenis || ''} ${item.noDok || ''} · HS ${item.hsCode || '-'}`.trim())}</td>
        <td class="num">${fmtIDRFull(item.customsValue)}</td>
        <td class="num">${item.exemptionUsd > 0 ? '$' + fmtNum(item.exemptionUsd) : '—'}</td>
        <td class="num">${item.bmTariff}%</td>
        <td class="num" style="font-weight:700; color:var(--green, #059669);">${fmtIDRFull(item.estimasiBm)}</td>
        <td style="white-space:nowrap;" title="${esc(item.officerNip && item.officerNip !== '-' ? 'NIP ' + item.officerNip : '')}">${esc(item.officerName || '-')}</td>
      </tr>
    `).join('');
  }
  renderPagination('comm-item-pagination', itemPage, data.itemTotal || 0, (nextP) => {
    commState.itemPage = nextP;
    if (isPageInChunk(data.itemRows, data.itemChunkStart, nextP)) {
      renderCommodityTables(data);
    } else {
      fetchCommodityView({ usePreset: false, logAudit: false, fullLoader: false });
    }
  });
};

  // Sebaran Petugas Penetapan + Profiling & item tables
  renderOfficerDistribution(data);
  renderCommodityTables(data);
};

const setCommodityLoadingUi = (loading, fullLoader = true) => {
  const loader = document.getElementById('comm-loading-state');
  const content = document.getElementById('comm-data-content');
  if (fullLoader) {
    if (loader) {
      loader.hidden = !loading;
      loader.style.display = loading ? '' : 'none';
    }
    if (content) {
      content.hidden = loading;
      content.style.display = loading ? 'none' : '';
    }
  } else if (!loading) {
    if (loader) { loader.hidden = true; loader.style.display = 'none'; }
    if (content) { content.hidden = false; content.style.display = ''; }
  }
  ['comm-reload-btn', 'comm-apply-btn', 'comm-export-xlsx', 'comm-export-csv'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = loading;
  });
  const reloadBtn = document.getElementById('comm-reload-btn');
  if (reloadBtn) reloadBtn.textContent = loading ? 'Memuat…' : 'Muat Ulang';
};

const clearCommodityDom = () => {
  setCommodityLoadingUi(false, true);
  commState.loaded = false;
  commState.lastData = null;
  commState.cache.clear();
  if (commState.chartHsBar) { commState.chartHsBar.destroy(); commState.chartHsBar = null; }
  if (commState.chartOriginDoughnut) { commState.chartOriginDoughnut.destroy(); commState.chartOriginDoughnut = null; }
  if (commState.chartOfficers) { commState.chartOfficers.destroy(); commState.chartOfficers = null; }
  ['kpi-top-hs', 'kpi-top-port', 'kpi-avg-val', 'kpi-high-val', 'comm-off-total', 'comm-off-assigned', 'comm-off-avg', 'comm-off-top'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.textContent = '—';
  });
  const ot = document.getElementById('comm-officer-tbody');
  if (ot) ot.innerHTML = '';
  const of = document.getElementById('comm-officer-tfoot');
  if (of) of.innerHTML = '';
  const os = document.getElementById('comm-officer-search');
  if (os) os.value = '';
  commState.officerSearch = '';
  const pt = document.getElementById('profiling-tbody');
  if (pt) pt.innerHTML = '';
  const bt = document.getElementById('commodity-breakdown-tbody');
  if (bt) bt.innerHTML = '';
  const pp = document.getElementById('comm-prof-pagination');
  if (pp) pp.innerHTML = '';
  const bp = document.getElementById('comm-item-pagination');
  if (bp) bp.innerHTML = '';
  const sEl = document.getElementById('comm-search');
  if (sEl) sEl.value = '';
};

const applyCommodityGateUi = (unlocked = isInternalUnlocked()) => {
  const gate = document.getElementById('comm-gate');
  const workspace = document.getElementById('comm-workspace');
  if (gate) {
    gate.hidden = unlocked;
    gate.style.display = unlocked ? 'none' : '';
  }
  if (workspace) {
    workspace.hidden = !unlocked;
    workspace.style.display = unlocked ? '' : 'none';
  }
  const userEl = document.getElementById('comm-user-name');
  if (userEl && unlocked) userEl.textContent = getInternalUsername();
  if (!unlocked) {
    clearCommodityDom();
  }
};

const buildCommCacheKey = (payload) => {
  const pChunk = Math.floor(((payload.profPage || 1) - 1) / CHUNK_PAGES);
  const iChunk = Math.floor(((payload.itemPage || 1) - 1) / CHUNK_PAGES);
  return [
    payload.preset, payload.dateFrom, payload.dateTo,
    payload.jenis, payload.search, payload.profMode, pChunk,
    payload.itemSort, iChunk,
  ].join('|');
};

const fetchCommodityView = async ({ usePreset = false, logAudit = true, fullLoader = true, force = false } = {}) => {
  if (!isInternalUnlocked()) {
    applyCommodityGateUi(false);
    return;
  }

  const payload = {
    preset: usePreset ? commState.activePreset : '',
    dateFrom: usePreset ? '' : (document.getElementById('comm-date-from')?.value || ''),
    dateTo: usePreset ? '' : (document.getElementById('comm-date-to')?.value || ''),
    jenis: document.getElementById('comm-jenis')?.value || 'ALL',
    search: (document.getElementById('comm-search')?.value || '').trim(),
    profMode: document.getElementById('comm-profile-mode')?.value || 'jastip',
    profPage: commState.profPage,
    itemSort: document.getElementById('comm-item-sort')?.value || 'value',
    itemPage: commState.itemPage,
    pageSize: PAGE_SIZE,
    logAudit,
    force,
  };

  const cKey = buildCommCacheKey(payload);
  if (!force && commState.cache.has(cKey)) {
    const cached = commState.cache.get(cKey);
    commState.loaded = true;
    setCommodityLoadingUi(false, true);
    setCommBadge(`PRIVATE API (${fmtNum(cached.datasetTotalItems || 0)} item)`, 'ok');
    renderCommodityResponse(cached);
    return;
  }

  const seq = ++commState.reqSeq;
  commState.loading = true;
  setCommBadge('Memuat Private API…', 'is-loading');
  setCommodityLoadingUi(true, fullLoader);

  const loadSubEl = document.getElementById('comm-loading-sub');
  if (loadSubEl) {
    loadSubEl.textContent = 'Menghubungi Private API Proxy untuk memproses ringkasan komoditas & penumpang CD/PIBK…';
  }

  await waitNextPaint();

  try {
    const data = await callCommodityApi('commodity', payload);
    if (seq !== commState.reqSeq || !isInternalUnlocked()) return;

    commState.cache.set(cKey, data);
    if (commState.cache.size > 20) {
      const oldest = commState.cache.keys().next().value;
      commState.cache.delete(oldest);
    }

    commState.loaded = true;
    setCommodityLoadingUi(false, true);
    setCommBadge(`PRIVATE API (${fmtNum(data.datasetTotalItems || 0)} item)`, 'ok');
    renderCommodityResponse(data);
  } catch (err) {
    if (seq !== commState.reqSeq) return;
    console.error('Gagal memuat Commodity Private API:', err);
    setCommodityLoadingUi(false, true);
    if (!isInternalUnlocked()) return;
    setCommBadge('Gagal Memuat', 'err');
    const topHsEl = document.getElementById('kpi-top-hs');
    const subEl = document.getElementById('kpi-top-hs-desc');
    if (topHsEl) topHsEl.textContent = 'API Error';
    if (subEl) subEl.textContent = err?.message || 'Gagal mengambil data dari Private API Proxy.';
  } finally {
    if (seq === commState.reqSeq) commState.loading = false;
  }
};

const exportCommodityFile = async (fmt) => {
  if (!isInternalUnlocked() || !window.XLSX) return;
  const btnId = fmt === 'xlsx' ? 'comm-export-xlsx' : 'comm-export-csv';
  const btn = document.getElementById(btnId);
  const origText = btn?.textContent || fmt.toUpperCase();
  if (btn) { btn.disabled = true; btn.textContent = 'Mengekspor…'; }
  setCommBadge('Menyiapkan ekspor…', 'is-loading');

  try {
    const res = await callCommodityApi('commodity_export', {
      dateFrom: document.getElementById('comm-date-from')?.value || '',
      dateTo: document.getElementById('comm-date-to')?.value || '',
      jenis: document.getElementById('comm-jenis')?.value || 'ALL',
      search: (document.getElementById('comm-search')?.value || '').trim(),
      format: fmt,
    });

    const rows = res.rows || [];
    if (!rows.length) {
      setCommBadge('Tidak ada data untuk diekspor', 'err');
      return;
    }

    const ws = window.XLSX.utils.json_to_sheet(rows);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, 'Commodity');
    const from = document.getElementById('comm-date-from')?.value || 'all';
    const to = document.getElementById('comm-date-to')?.value || 'all';
    window.XLSX.writeFile(wb, `TermiDash_Commodity_${from}_sd_${to}.${fmt}`, { bookType: fmt });

    const note = res.truncated ? ` (dibatasi ${fmtNum(rows.length)} baris)` : '';
    setCommBadge(`PRIVATE API (${fmtNum(commState.lastData?.datasetTotalItems || rows.length)} item)${note}`, 'ok');
  } catch (err) {
    console.error('Gagal ekspor Commodity:', err);
    if (isInternalUnlocked()) setCommBadge('Gagal Ekspor', 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = origText; }
  }
};

const wireCommodityControls = () => {
  if (commState.wired) return;
  commState.wired = true;

  wireAccessGate('comm');

  document.getElementById('comm-logout-btn')?.addEventListener('click', () => {
    setInternalUnlocked(false);
  });

  onInternalAuthChange((unlocked) => {
    applyCommodityGateUi(unlocked);
    if (unlocked && document.getElementById('tab-commodity')?.classList.contains('active')) {
      loadCommodityData(false);
    }
  });

  document.querySelectorAll('#comm-preset-pills .preset-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      commState.activePreset = btn.dataset.cpreset || '2026';
      commState.profPage = 1;
      commState.itemPage = 1;
      document.querySelectorAll('#comm-preset-pills .preset-pill').forEach(b => {
        b.classList.toggle('active', b === btn);
      });
      fetchCommodityView({ usePreset: true, logAudit: true, fullLoader: true });
    });
  });

  const triggerManualFilter = () => {
    commState.activePreset = '';
    commState.profPage = 1;
    commState.itemPage = 1;
    document.querySelectorAll('#comm-preset-pills .preset-pill').forEach(b => b.classList.remove('active'));
    fetchCommodityView({ usePreset: false, logAudit: true, fullLoader: true });
  };

  document.getElementById('comm-apply-btn')?.addEventListener('click', triggerManualFilter);
  document.getElementById('comm-jenis')?.addEventListener('change', triggerManualFilter);
  document.getElementById('comm-search')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      triggerManualFilter();
    }
  });

  document.getElementById('comm-profile-mode')?.addEventListener('change', () => {
    commState.profPage = 1;
    fetchCommodityView({ usePreset: false, logAudit: false, fullLoader: false });
  });
  document.getElementById('comm-item-sort')?.addEventListener('change', () => {
    commState.itemPage = 1;
    fetchCommodityView({ usePreset: false, logAudit: false, fullLoader: false });
  });

  document.getElementById('comm-officer-search')?.addEventListener('input', (e) => {
    commState.officerSearch = e.target.value || '';
    if (commState.lastData) renderOfficerDistribution(commState.lastData);
  });
  document.getElementById('comm-officer-sort')?.addEventListener('change', (e) => {
    commState.officerSort = e.target.value || 'total';
    if (commState.lastData) renderOfficerDistribution(commState.lastData);
  });
  document.getElementById('comm-officer-export')?.addEventListener('click', exportOfficerExcel);

  document.getElementById('comm-export-csv')?.addEventListener('click', () => exportCommodityFile('csv'));
  document.getElementById('comm-export-xlsx')?.addEventListener('click', () => exportCommodityFile('xlsx'));
  document.getElementById('comm-reload-btn')?.addEventListener('click', () => {
    commState.cache.clear();
    commState.profPage = 1;
    commState.itemPage = 1;
    fetchCommodityView({ usePreset: Boolean(commState.activePreset), logAudit: true, fullLoader: true, force: true });
  });

  // Full description popup modal (delegated for eye buttons across pagination)
  const modalEl = document.getElementById('comm-desc-modal');
  const modalBody = document.getElementById('comm-desc-modal-body');
  const modalMeta = document.getElementById('comm-desc-modal-meta');
  const copyStatus = document.getElementById('comm-desc-copy-status');

  const openDescModal = (fullText, metaText) => {
    if (!modalEl) return;
    if (modalBody) modalBody.textContent = fullText || '';
    if (modalMeta) modalMeta.textContent = metaText || '';
    if (copyStatus) copyStatus.textContent = '';
    modalEl.hidden = false;
    modalEl.style.display = 'flex';
    document.getElementById('comm-desc-modal-close')?.focus();
  };

  const closeDescModal = () => {
    if (!modalEl) return;
    modalEl.hidden = true;
    modalEl.style.display = 'none';
  };

  document.getElementById('tab-commodity')?.addEventListener('click', (e) => {
    const eyeBtn = e.target.closest('.comm-desc-eye-btn');
    if (!eyeBtn) return;
    openDescModal(eyeBtn.getAttribute('data-full-desc') || '', eyeBtn.getAttribute('data-desc-meta') || '');
  });

  document.getElementById('comm-desc-modal-close')?.addEventListener('click', closeDescModal);
  modalEl?.addEventListener('click', (e) => {
    if (e.target === modalEl) closeDescModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modalEl && !modalEl.hidden) closeDescModal();
  });

  document.getElementById('comm-desc-modal-copy')?.addEventListener('click', async () => {
    const txt = modalBody?.textContent || '';
    if (!txt) return;
    try {
      await navigator.clipboard.writeText(txt);
      if (copyStatus) copyStatus.textContent = 'Tersalin!';
    } catch (_) {
      if (copyStatus) copyStatus.textContent = 'Gagal menyalin';
    }
  });
};

export const loadCommodityData = async (force = false) => {
  wireCommodityControls();
  if (!isInternalUnlocked()) {
    applyCommodityGateUi(false);
    return;
  }
  applyCommodityGateUi(true);
  if (commState.loading) return;
  if (commState.loaded && commState.lastData && !force) {
    setCommodityLoadingUi(false, true);
    setCommBadge(`PRIVATE API (${fmtNum(commState.lastData.datasetTotalItems || 0)} item)`, 'ok');
    renderCommodityResponse(commState.lastData);
    return;
  }
  await fetchCommodityView({ usePreset: Boolean(commState.activePreset || '2026'), logAudit: true, fullLoader: true });
};

export const initCommodity = (appState) => {
  wireCommodityControls();
  applyCommodityGateUi(isInternalUnlocked());
  if (appState) appState.reloadCommodityIfActive = () => {
    if (isInternalUnlocked() && commState.lastData && document.getElementById('tab-commodity')?.classList.contains('active')) {
      renderCommodityResponse(commState.lastData);
    }
  };
};
