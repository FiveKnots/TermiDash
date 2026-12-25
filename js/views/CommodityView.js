// ============================================================
// COMMODITY VIEW COMPONENT — Live PATOPS CD + PIBK Database
// ============================================================
import { fetchGoogleSheetsData } from '../api.js?v=20261225e';
import { fmtIDR, fmtIDRFull, fmtNum, parseAmount, shiftDateStr } from '../utils.js';
import {
  isInternalUnlocked,
  setInternalUnlocked,
  onInternalAuthChange,
  renderAccessGate,
  wireAccessGate,
} from '../auth.js?v=20261225e';

export const COMMODITY_SHEET_ID = '1GeGoi9fRN2q2tYO6aU0V-ZfAbDBU00wLdTWgjO9ks-c';
export const COMMODITY_SHEET_URL = `https://docs.google.com/spreadsheets/d/${COMMODITY_SHEET_ID}/export?format=csv`;

const PAGE_SIZE = 20;

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const CommodityView = () => {
  return `
    <div id="tab-commodity" class="tab-panel">

      <!-- AUTH GATE (shown when locked) -->
      ${renderAccessGate({
        prefix: 'comm',
        title: 'Akses Terbatas — Commodity Intelligence',
        desc: 'Halaman ini memuat data detail komoditas serta identitas penumpang (Nama &amp; Nomor Paspor) dari PATOPS CD/PIBK. Masuk dengan akun internal untuk melanjutkan.',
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
              <span class="lookup-user-pill">User: <strong>PabeanTerminal</strong></span>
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
              <option value="ALL">Semua (CD & PIBK)</option>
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

      <!-- LOADING STATE (shown while fetching/parsing Commodity Live DB) -->
      <section class="section-box td-loading-panel" id="comm-loading-state" role="status" aria-live="polite" hidden>
        <div class="td-loading-spinner" aria-hidden="true"></div>
        <p class="td-loading-title">Memuat Commodity Live Database…</p>
        <p class="td-loading-sub" id="comm-loading-sub">Sedang mengunduh dan memproses data komoditas &amp; penumpang CD/PIBK dari Google Sheets. Mohon tunggu sejenak.</p>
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
          <span class="chart-title">PASSENGER & COMMODITY PROFILING (JASTIP INDICATORS)</span>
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
          <span class="chart-title">ITEM-LEVEL COMMODITY & VALUE BREAKDOWN</span>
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
    </div>
  `;
};

const commState = {
  loaded: false,
  loading: false,
  wired: false,
  items: [],
  filtered: [],
  profPage: 1,
  itemPage: 1,
  chartHsBar: null,
  chartOriginDoughnut: null,
};

const parseCommodityRows = (rawRows) => {
  const out = [];
  for (const r of rawRows) {
    const jenis = String(r['Jenis Dokumen'] || '').trim().toUpperCase();
    const noDok = String(r['No Dokumen'] || '-').trim();
    const tgl = String(r['Tanggal'] || '').trim().slice(0, 10);
    if (!jenis && !noDok) continue;

    const nama = String(r['Nama'] || '-').trim();
    const identitas = String(r['Identitas'] || '-').trim();
    const airline = String(r['Airline'] || '').trim();
    const flight = String(r['No Flight'] || '-').trim();
    const originPort = String(r['Pelabuhan Asal'] || '-').trim();
    const originCode = String(r['Kode Asal'] || '-').trim();
    const hsCode = String(r['HS Code'] || '-').trim();
    const desc = String(r['Uraian Barang'] || '-').trim();
    const qty = Number(String(r['Qty'] || '0').replace(',', '.')) || 0;
    const unit = String(r['Satuan'] || 'PK').trim();
    const customsValue = parseAmount(r['Nilai Pabean']);
    const exemptionUsd = Number(String(r['Pembebasan (USD)'] || '0').replace(',', '.')) || 0;
    const bmTariff = Number(String(r['BM Tarif (%)'] || '0').replace(',', '.')) || 0;
    const totalBayar = parseAmount(r['Total Bayar']);

    const routeParts = [airline && airline !== '-' ? airline : '', flight && flight !== '-' ? flight : ''].filter(Boolean);
    const route = `${routeParts.join(' ') || '-'} (${originCode})`;
    const estimasiBm = Math.round(Math.max(0, customsValue) * (bmTariff / 100));

    out.push({
      jenis,
      noDok,
      dateStr: /^\d{4}-\d{2}-\d{2}$/.test(tgl) ? tgl : '',
      lokasi: String(r['Lokasi'] || '-').trim(),
      passengerName: nama,
      passport: identitas,
      nationality: String(r['Kebangsaan'] || '-').trim(),
      flight,
      airline,
      originPort,
      originCode,
      destPort: String(r['Pelabuhan Tujuan'] || '-').trim(),
      arrivalDate: String(r['Tgl Kedatangan'] || '-').trim(),
      status: String(r['Status Akhir'] || '-').trim(),
      bppm: String(r['No BPPM'] || '-').trim(),
      route,
      hsCode,
      desc,
      qty,
      unit,
      customsValue,
      exemptionUsd,
      bmTariff,
      estimasiBm,
      totalBayar,
      searchBlob: `${jenis} ${noDok} ${nama} ${identitas} ${flight} ${originPort} ${originCode} ${hsCode} ${desc}`.toLowerCase(),
    });
  }
  return out;
};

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

const renderCommodityDashboard = () => {
  const items = commState.filtered;
  const uniqueDocs = new Set(items.map(i => `${i.jenis}|${i.noDok}`)).size;

  if (items.length === 0) {
    ['kpi-top-hs', 'kpi-top-port', 'kpi-avg-val', 'kpi-high-val'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.textContent = '—';
    });
    const sub = document.getElementById('kpi-top-hs-desc');
    if (sub) sub.textContent = 'Tidak ada data pada filter aktif';
    const vol = document.getElementById('kpi-comm-volume');
    if (vol) vol.textContent = '0 item · 0 dokumen';
    const pt = document.getElementById('profiling-tbody');
    if (pt) pt.innerHTML = '<tr><td colspan="7" class="text-muted" style="text-align:center;padding:24px;">Tidak ada data sesuai filter.</td></tr>';
    const bt = document.getElementById('commodity-breakdown-tbody');
    if (bt) bt.innerHTML = '<tr><td colspan="9" class="text-muted" style="text-align:center;padding:24px;">Tidak ada data sesuai filter.</td></tr>';
    renderPagination('comm-prof-pagination', 1, 0, () => {});
    renderPagination('comm-item-pagination', 1, 0, () => {});
    return;
  }

  // Group HS Codes & Origin Ports in one pass
  const hsMap = new Map();
  const portMap = new Map();
  const idDocMap = new Map(); // passport -> Set of docs (for Jastip frequency)
  let totalValue = 0;
  let valueCount = 0;
  let highestItem = items[0];

  for (const it of items) {
    if (it.hsCode && it.hsCode !== '-') {
      let h = hsMap.get(it.hsCode);
      if (!h) { h = { code: it.hsCode, count: 0, qty: 0, val: 0, desc: it.desc }; hsMap.set(it.hsCode, h); }
      h.count++;
      h.qty += it.qty;
      h.val += it.customsValue;
      if (h.desc === '-' && it.desc !== '-') h.desc = it.desc;
    }

    if (it.originPort && it.originPort !== '-') {
      let p = portMap.get(it.originPort);
      if (!p) { p = { name: it.originPort, code: it.originCode, count: 0 }; portMap.set(it.originPort, p); }
      p.count++;
    }

    if (it.passport && it.passport !== '-' && it.passport.length >= 4) {
      let s = idDocMap.get(it.passport);
      if (!s) { s = new Set(); idDocMap.set(it.passport, s); }
      s.add(`${it.jenis}|${it.noDok}`);
    }

    if (it.customsValue > 0) {
      totalValue += it.customsValue;
      valueCount++;
    }
    if (it.customsValue > highestItem.customsValue) highestItem = it;
  }

  const hsSorted = Array.from(hsMap.values()).sort((a, b) => b.count - a.count);
  const topHs = hsSorted[0] || { code: '—', count: 0, qty: 0, desc: '—' };
  document.getElementById('kpi-top-hs').textContent = topHs.code;
  document.getElementById('kpi-top-hs-desc').textContent = `${topHs.desc.slice(0, 42)} (${fmtNum(topHs.count)} item · ${fmtNum(topHs.qty)} unit)`;

  const portSorted = Array.from(portMap.values()).sort((a, b) => b.count - a.count);
  const topPort = portSorted[0] || { name: '—', count: 0 };
  document.getElementById('kpi-top-port').textContent = topPort.name;
  document.getElementById('kpi-top-port-vol').textContent = `${fmtNum(topPort.count)} item tercatat`;

  document.getElementById('kpi-avg-val').textContent = valueCount > 0 ? fmtIDR(totalValue / valueCount) : '—';
  document.getElementById('kpi-comm-volume').textContent = `${fmtNum(items.length)} item · ${fmtNum(uniqueDocs)} dokumen`;

  document.getElementById('kpi-high-val').textContent = fmtIDR(highestItem.customsValue);
  document.getElementById('kpi-high-desc').textContent = `${highestItem.desc.slice(0, 42)} (${highestItem.jenis} ${highestItem.noDok})`;

  // Render Charts (theme-aware)
  const tc = getThemeColors();
  const top8Hs = hsSorted.slice(0, 8);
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
                return `${h.desc.slice(0, 45)}\nTotal Qty: ${fmtNum(h.qty)} | Nilai: ${fmtIDR(h.val)}`;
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

  const top6Ports = portSorted.slice(0, 6);
  const otherPortsCount = portSorted.slice(6).reduce((s, p) => s + p.count, 0);
  const donutLabels = top6Ports.map(p => p.name);
  const donutVals = top6Ports.map(p => p.count);
  if (otherPortsCount > 0) { donutLabels.push('Lainnya'); donutVals.push(otherPortsCount); }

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

  // Render Paginated Profiling Table
  const renderProfiling = () => {
    const mode = document.getElementById('comm-profile-mode')?.value || 'jastip';
    const sorted = items.slice().sort((a, b) => {
      const fa = idDocMap.get(a.passport)?.size || 1;
      const fb = idDocMap.get(b.passport)?.size || 1;
      if (mode === 'jastip') {
        if (fb !== fa) return fb - fa;
        if (b.qty !== a.qty) return b.qty - a.qty;
        return b.dateStr.localeCompare(a.dateStr);
      }
      if (mode === 'qty') return b.qty - a.qty || b.customsValue - a.customsValue;
      return b.dateStr.localeCompare(a.dateStr);
    });

    const repeatCount = Array.from(idDocMap.values()).filter(s => s.size >= 3).length;
    const profCountEl = document.getElementById('comm-prof-count');
    if (profCountEl) profCountEl.textContent = `${fmtNum(repeatCount)} identitas ≥3× kedatangan`;

    const start = (commState.profPage - 1) * PAGE_SIZE;
    const slice = sorted.slice(start, start + PAGE_SIZE);
    const tbody = document.getElementById('profiling-tbody');
    if (tbody) {
      tbody.innerHTML = slice.map(item => {
        const freq = idDocMap.get(item.passport)?.size || 1;
        const badgeStyle = freq >= 5
          ? 'background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;'
          : freq >= 3
            ? 'background:#fffbeb;color:#b45309;border:1px solid #fde68a;'
            : 'background:var(--bg-subtle);color:var(--text-secondary);border:1px solid var(--border);';
        return `
          <tr>
            <td style="font-weight:600;">${esc(item.passengerName)}</td>
            <td class="mono">${esc(item.passport)}</td>
            <td><span class="doc-badge" style="${badgeStyle}">${freq}×</span></td>
            <td><span class="loc-pill">${esc(item.route)}</span></td>
            <td>${esc(item.desc)}</td>
            <td class="num" style="font-weight:700;">${fmtNum(item.qty)}</td>
            <td>${esc(item.unit)}</td>
          </tr>
        `;
      }).join('');
    }
    renderPagination('comm-prof-pagination', commState.profPage, sorted.length, (nextP) => {
      commState.profPage = nextP;
      renderProfiling();
    });
  };

  // Render Paginated Item-Level Breakdown Table
  const renderBreakdown = () => {
    const sortBy = document.getElementById('comm-item-sort')?.value || 'value';
    const sorted = items.slice().sort((a, b) => {
      if (sortBy === 'date') return b.dateStr.localeCompare(a.dateStr) || b.customsValue - a.customsValue;
      if (sortBy === 'bm') return b.estimasiBm - a.estimasiBm || b.customsValue - a.customsValue;
      return b.customsValue - a.customsValue;
    });

    const itemCountEl = document.getElementById('comm-item-count');
    if (itemCountEl) itemCountEl.textContent = `Total Nilai Pabean: ${fmtIDR(totalValue)}`;

    const start = (commState.itemPage - 1) * PAGE_SIZE;
    const slice = sorted.slice(start, start + PAGE_SIZE);
    const tbody = document.getElementById('commodity-breakdown-tbody');
    if (tbody) {
      tbody.innerHTML = slice.map(item => `
        <tr>
          <td class="mono">${esc(item.dateStr || '—')}</td>
          <td><span class="doc-badge badge-${esc(item.jenis)}">${esc(item.jenis)}</span></td>
          <td class="mono">${esc(item.noDok)}</td>
          <td class="mono">${esc(item.hsCode)}</td>
          <td>${esc(item.desc)}</td>
          <td class="num">${fmtIDRFull(item.customsValue)}</td>
          <td class="num">${item.exemptionUsd > 0 ? '$' + fmtNum(item.exemptionUsd) : '—'}</td>
          <td class="num">${item.bmTariff}%</td>
          <td class="num" style="font-weight:700; color:var(--green, #059669);">${fmtIDRFull(item.estimasiBm)}</td>
        </tr>
      `).join('');
    }
    renderPagination('comm-item-pagination', commState.itemPage, sorted.length, (nextP) => {
      commState.itemPage = nextP;
      renderBreakdown();
    });
  };

  renderProfiling();
  renderBreakdown();
};

const applyCommodityFilters = () => {
  const from = document.getElementById('comm-date-from')?.value || '';
  const to = document.getElementById('comm-date-to')?.value || '';
  const jenis = document.getElementById('comm-jenis')?.value || 'ALL';
  const q = (document.getElementById('comm-search')?.value || '').trim().toLowerCase();

  commState.filtered = commState.items.filter(it => {
    if (jenis !== 'ALL' && it.jenis !== jenis) return false;
    if (from && (!it.dateStr || it.dateStr < from)) return false;
    if (to && (!it.dateStr || it.dateStr > to)) return false;
    if (q && !it.searchBlob.includes(q)) return false;
    return true;
  });

  commState.profPage = 1;
  commState.itemPage = 1;
  renderCommodityDashboard();
};

const applyCommodityPreset = (preset) => {
  const validDates = commState.items.map(i => i.dateStr).filter(d => d && d >= '2020-01-01').sort();
  const minDate = validDates[0] || '2020-09-01';
  const maxDate = validDates[validDates.length - 1] || '2026-12-21';

  let from = minDate;
  let to = maxDate;
  if (preset === '30d') from = shiftDateStr(maxDate, -29);
  else if (preset === '90d') from = shiftDateStr(maxDate, -89);
  else if (preset === '2026') { from = '2026-01-01'; to = maxDate; }
  else if (preset === '2025') { from = '2025-01-01'; to = '2025-12-31'; }

  const fEl = document.getElementById('comm-date-from');
  const tEl = document.getElementById('comm-date-to');
  if (fEl) fEl.value = from;
  if (tEl) tEl.value = to;

  document.querySelectorAll('#comm-preset-pills .preset-pill').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.cpreset === preset);
  });
  applyCommodityFilters();
};

const exportCommodityFile = (fmt) => {
  if (!commState.filtered.length || !window.XLSX) return;
  const rows = commState.filtered.map(i => ({
    'Jenis Dokumen': i.jenis,
    'No Dokumen': i.noDok,
    'Tanggal': i.dateStr,
    'Lokasi': i.lokasi,
    'Nama': i.passengerName,
    'Identitas': i.passport,
    'Kebangsaan': i.nationality,
    'No Flight': i.flight,
    'Pelabuhan Asal': i.originPort,
    'Kode Asal': i.originCode,
    'Status Akhir': i.status,
    'No BPPM': i.bppm,
    'HS Code': i.hsCode,
    'Uraian Barang': i.desc,
    'Qty': i.qty,
    'Satuan': i.unit,
    'Nilai Pabean (IDR)': i.customsValue,
    'Pembebasan (USD)': i.exemptionUsd,
    'BM Tarif (%)': i.bmTariff,
    'Estimasi BM (IDR)': i.estimasiBm,
  }));
  const ws = window.XLSX.utils.json_to_sheet(rows);
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, 'Commodity');
  const from = document.getElementById('comm-date-from')?.value || 'all';
  const to = document.getElementById('comm-date-to')?.value || 'all';
  const fname = `TermiDash_Commodity_${from}_sd_${to}.${fmt}`;
  window.XLSX.writeFile(wb, fname, { bookType: fmt });
};

const setCommodityLoadingUi = (loading) => {
  const loader = document.getElementById('comm-loading-state');
  const content = document.getElementById('comm-data-content');
  if (loader) {
    loader.hidden = !loading;
    loader.style.display = loading ? '' : 'none';
  }
  if (content) {
    content.hidden = loading;
    content.style.display = loading ? 'none' : '';
  }
  ['comm-reload-btn', 'comm-apply-btn', 'comm-export-xlsx', 'comm-export-csv'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = loading;
  });
  const reloadBtn = document.getElementById('comm-reload-btn');
  if (reloadBtn) reloadBtn.textContent = loading ? 'Memuat…' : 'Muat Ulang';
};

const clearCommodityDom = () => {
  setCommodityLoadingUi(false);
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
  if (!unlocked) {
    clearCommodityDom();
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
    btn.addEventListener('click', () => applyCommodityPreset(btn.dataset.cpreset));
  });
  document.getElementById('comm-apply-btn')?.addEventListener('click', applyCommodityFilters);
  document.getElementById('comm-jenis')?.addEventListener('change', applyCommodityFilters);
  document.getElementById('comm-profile-mode')?.addEventListener('change', () => {
    commState.profPage = 1;
    renderCommodityDashboard();
  });
  document.getElementById('comm-item-sort')?.addEventListener('change', () => {
    commState.itemPage = 1;
    renderCommodityDashboard();
  });

  let searchTimer = null;
  document.getElementById('comm-search')?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(applyCommodityFilters, 220);
  });

  document.getElementById('comm-export-csv')?.addEventListener('click', () => exportCommodityFile('csv'));
  document.getElementById('comm-export-xlsx')?.addEventListener('click', () => exportCommodityFile('xlsx'));
  document.getElementById('comm-reload-btn')?.addEventListener('click', () => loadCommodityData(true));
};

let commodityFetchPromise = null;
const progressListeners = new Set();

const notifyCommodityProgress = (info) => {
  progressListeners.forEach(fn => {
    try { fn(info); } catch (_) {}
  });
};

const formatProgressLabel = ({ stage, rows }) => {
  if (stage === 'downloading') return 'Mengunduh data CD & PIBK dari Google Sheets…';
  if (stage === 'parsing') return rows > 0
    ? `Memproses ${fmtNum(rows)} baris data komoditas & penumpang…`
    : 'Membaca struktur data CSV…';
  if (stage === 'parsed') return `Menyusun ${fmtNum(rows)} baris data…`;
  return 'Menyiapkan tampilan data…';
};

const waitNextPaint = () => new Promise(resolve => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 0));
  else setTimeout(resolve, 0);
});

/**
 * Shared loader so CommodityView and PassengerLookupView reuse the same
 * parsed Commodity Live Database without downloading the CSV twice.
 */
export const ensureCommodityItems = async (force = false, onProgress = null) => {
  if (!isInternalUnlocked()) {
    throw new Error('Akses Commodity Live Database memerlukan autentikasi internal.');
  }
  if (commState.loaded && !force) return commState.items;

  if (typeof onProgress === 'function') progressListeners.add(onProgress);

  let createdHere = false;
  try {
    if (!commodityFetchPromise || force) {
      createdHere = true;
      commodityFetchPromise = (async () => {
        const rawRows = await fetchGoogleSheetsData(COMMODITY_SHEET_URL, notifyCommodityProgress);
        notifyCommodityProgress({ stage: 'indexing', rows: rawRows.length });
        await waitNextPaint();
        commState.items = parseCommodityRows(rawRows);
        commState.loaded = true;
        return commState.items;
      })();
    }
    return await commodityFetchPromise;
  } finally {
    if (typeof onProgress === 'function') progressListeners.delete(onProgress);
    if (createdHere) commodityFetchPromise = null;
  }
};

export const loadCommodityData = async (force = false) => {
  wireCommodityControls();
  if (!isInternalUnlocked()) {
    applyCommodityGateUi(false);
    return;
  }
  applyCommodityGateUi(true);
  if (commState.loading) return;
  if (commState.loaded && !force) {
    setCommodityLoadingUi(false);
    setCommBadge(`LIVE (${fmtNum(commState.items.length)} item)`, 'ok');
    if (commState.filtered.length === 0 && commState.items.length > 0) {
      applyCommodityPreset('2026');
    } else {
      renderCommodityDashboard();
    }
    return;
  }

  commState.loading = true;
  setCommBadge('Memuat Live Commodity…', 'is-loading');
  setCommodityLoadingUi(true);
  const loadSubEl = document.getElementById('comm-loading-sub');
  const setLoadSub = (msg) => { if (loadSubEl) loadSubEl.textContent = msg; };
  setLoadSub('Menghubungkan & mengunduh data CD/PIBK dari Google Sheets…');

  // Ensure the browser paints the animated loader before network/parse starts
  await waitNextPaint();

  try {
    await ensureCommodityItems(force, (info) => {
      const msg = formatProgressLabel(info);
      setLoadSub(msg);
      if (info.stage === 'parsing' && info.rows > 0) {
        setCommBadge(`Memproses ${fmtNum(info.rows)} baris…`, 'is-loading');
      }
    });
    if (!isInternalUnlocked()) return;
    setCommodityLoadingUi(false);
    setCommBadge(`LIVE (${fmtNum(commState.items.length)} item)`, 'ok');
    applyCommodityPreset('2026');
  } catch (err) {
    console.error('Gagal memuat Commodity Live Database:', err);
    setCommodityLoadingUi(false);
    setCommBadge('Gagal Memuat', 'err');
    const topHsEl = document.getElementById('kpi-top-hs');
    const subEl = document.getElementById('kpi-top-hs-desc');
    if (topHsEl) topHsEl.textContent = 'Data Error';
    if (subEl) subEl.textContent = 'Pastikan TermiDash Commodity Live Database sudah diatur ke "Anyone with the link → Viewer".';
  } finally {
    commState.loading = false;
  }
};

export const initCommodity = (appState) => {
  wireCommodityControls();
  applyCommodityGateUi(isInternalUnlocked());
  if (appState) appState.reloadCommodityIfActive = () => {
    if (isInternalUnlocked() && commState.loaded && document.getElementById('tab-commodity')?.classList.contains('active')) {
      renderCommodityDashboard();
    }
  };
};
