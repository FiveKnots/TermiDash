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
  lastData: null,
  cache: new Map(),
  reqSeq: 0,
  chartHsBar: null,
  chartOriginDoughnut: null,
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
    const pt = document.getElementById('profiling-tbody');
    if (pt) pt.innerHTML = '<tr><td colspan="7" class="text-muted" style="text-align:center;padding:24px;">Tidak ada data sesuai filter.</td></tr>';
    const bt = document.getElementById('commodity-breakdown-tbody');
    if (bt) bt.innerHTML = '<tr><td colspan="9" class="text-muted" style="text-align:center;padding:24px;">Tidak ada data sesuai filter.</td></tr>';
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

  // Profiling & item tables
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
  ['kpi-top-hs', 'kpi-top-port', 'kpi-avg-val', 'kpi-high-val'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.textContent = '—';
  });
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
