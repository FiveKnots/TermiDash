import {
  fmtIDR,
  fmtIDRFull,
  fmtNum,
  fmtDateID,
  fmtMonthID,
  sum,
  groupBy,
  today,
  pctChange,
  shiftDateStr,
  computeKeyInsights,
} from '../utils.js';
import { renderDonutChart, renderTrendChart } from '../charts.js';
import { generatePDFReport, exportDataToCSV, exportDataToXLSX } from '../reports.js';
import { activateTab } from '../components/Navigation.js';
import { initReports } from './ReportsView.js';

// ============================================================
// HTML TEMPLATE
// ============================================================
export const DashboardView = () => {
  return `
    <div id="tab-dashboard" class="tab-panel active">

      <!-- CONTROL & FILTER BAR -->
      <section class="filters-bar" aria-label="Filter dan ekspor cepat">
        <div class="filters-top-row">
          <div class="preset-pills" id="dash-preset-pills">
            <button type="button" class="preset-pill" data-preset="today">Hari Terakhir</button>
            <button type="button" class="preset-pill" data-preset="7d">7 Hari</button>
            <button type="button" class="preset-pill" data-preset="30d">30 Hari</button>
            <button type="button" class="preset-pill" data-preset="month">Bulan Terakhir</button>
            <button type="button" class="preset-pill" data-preset="smt1">SMT 1</button>
            <button type="button" class="preset-pill" data-preset="smt2">SMT 2</button>
            <button type="button" class="preset-pill active" data-preset="ytd" id="dash-ytd-pill">YTD</button>
            <button type="button" class="preset-pill" data-preset="2026">2026</button>
            <button type="button" class="preset-pill" data-preset="all">Semua</button>
          </div>
          <div class="quick-export-group">
            <button type="button" class="btn btn-primary btn-sm" id="dash-quick-pdf">PDF Eksekutif</button>
            <button type="button" class="btn btn-secondary btn-sm" id="dash-quick-xlsx">Excel</button>
            <button type="button" class="btn btn-secondary btn-sm" id="dash-quick-csv">CSV</button>
            <button type="button" class="btn btn-ghost btn-sm" id="dash-open-reports">
              <span>6 Template</span>
              <svg class="ui-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>
            </button>
          </div>
        </div>

        <div class="filters-controls-row">
          <div class="filter-group">
            <label for="date-from">TANGGAL MULAI</label>
            <input type="date" id="date-from" class="filter-input" />
          </div>
          <div class="filter-group">
            <label for="date-to">TANGGAL AKHIR</label>
            <input type="date" id="date-to" class="filter-input" />
          </div>
          <div class="filter-group">
            <label for="location-filter">TERMINAL</label>
            <select id="location-filter" class="filter-input">
              <option value="ALL">Semua (T3 &amp; T2)</option>
              <option value="T3">Terminal 3 (T3)</option>
              <option value="T2">Terminal 2F (T2)</option>
            </select>
          </div>
          <div class="filter-group filter-group-types">
            <label>JENIS DOKUMEN</label>
            <div class="chip-group">
              <label class="chip-check"><input type="checkbox" class="doc-filter" value="IMEI" checked /><span>IMEI</span></label>
              <label class="chip-check"><input type="checkbox" class="doc-filter" value="PIBK" checked /><span>PIBK</span></label>
              <label class="chip-check"><input type="checkbox" class="doc-filter" value="CD" checked /><span>CD</span></label>
              <label class="chip-check"><input type="checkbox" class="doc-filter" value="EKSPOR" checked /><span>EKSPOR</span></label>
            </div>
          </div>
          <button type="button" class="btn btn-navy apply-btn" id="apply-filters">Terapkan</button>
        </div>
      </section>

      <!-- PROMINENT EXECUTIVE KEY INSIGHTS -->
      <section class="insights-panel" id="key-insights-section" aria-label="Key Insights Eksekutif">
        <div class="insights-header">
          <div class="insights-title-wrap">
            <h2 class="insights-heading">Key Insights Eksekutif</h2>
            <span class="insights-period-meta" id="insights-period-label">Ringkasan otomatis periode aktif</span>
          </div>
          <div class="insights-actions">
            <button type="button" class="btn btn-ghost btn-xs" id="toggle-narrative-btn">Lihat Ringkasan Naratif</button>
            <button type="button" class="btn btn-secondary btn-xs" id="copy-insights-btn">Salin Insights</button>
            <span id="insights-feedback" class="copy-feedback"></span>
          </div>
        </div>
        <div class="insights-grid" id="insights-cards-grid"></div>
        <div class="insights-narrative" id="insights-narrative" hidden>
          <ol class="insights-narrative-list" id="insights-narrative-list"></ol>
        </div>
      </section>

      <!-- KPI CARDS -->
      <section class="kpi-grid" aria-label="Indikator kinerja utama">
        <div class="kpi-card primary">
          <div class="kpi-label">TOTAL PENERIMAAN</div>
          <div class="kpi-value" id="kpi-total-revenue">—</div>
          <div class="kpi-sub" id="kpi-total-docs">— dokumen</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">BULAN BERJALAN</div>
          <div class="kpi-value" id="kpi-month-total">—</div>
          <div class="kpi-sub" id="kpi-month-docs">—</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">TAHUN BERJALAN</div>
          <div class="kpi-value" id="kpi-year-total">—</div>
          <div class="kpi-sub" id="kpi-year-docs">—</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">RATA-RATA / DOKUMEN</div>
          <div class="kpi-value" id="kpi-avg-doc">—</div>
          <div class="kpi-sub">Nilai penerimaan per dok</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">RATA-RATA / HARI</div>
          <div class="kpi-value" id="kpi-avg-day">—</div>
          <div class="kpi-sub" id="kpi-active-days">— hari operasional</div>
        </div>
      </section>

      <!-- CHARTS ROW -->
      <section class="charts-row">
        <div class="chart-box donut-box">
          <div class="chart-header">
            <span class="chart-title">PROPORSI PER JENIS DOKUMEN</span>
          </div>
          <div class="donut-wrap">
            <div class="donut-chart-container">
              <canvas id="chart-donut"></canvas>
            </div>
            <div class="donut-legend" id="donut-legend"></div>
          </div>
        </div>
        <div class="chart-box trend-box">
          <div class="chart-header">
            <span class="chart-title">TREN PENERIMAAN — 14 HARI TERAKHIR DALAM RANGE</span>
          </div>
          <div class="chart-canvas-wrap">
            <canvas id="chart-trend"></canvas>
          </div>
        </div>
      </section>

      <!-- BREAKDOWN TABLE -->
      <section class="section-box">
        <div class="chart-header">
          <span class="chart-title">BREAKDOWN PER JENIS DOKUMEN</span>
        </div>
        <div class="mobile-scroll">
          <table class="breakdown-table">
            <thead>
              <tr>
                <th>Jenis Dokumen</th>
                <th>Jumlah Dok.</th>
                <th>Total BM</th>
                <th>Total PPN</th>
                <th>Total PPH</th>
                <th>Total BK</th>
                <th>Avg / Dok</th>
                <th>Total Penerimaan</th>
                <th>% Share</th>
              </tr>
            </thead>
            <tbody id="breakdown-tbody"></tbody>
            <tfoot id="breakdown-tfoot"></tfoot>
          </table>
        </div>
      </section>

      <!-- DAILY WHATSAPP REPORT BAR -->
      <section class="report-bar" aria-label="Laporan harian WhatsApp">
        <div class="report-bar-left">
          <div class="report-bar-title-group">
            <span class="report-bar-label">LAPORAN HARIAN CEPAT (WHATSAPP)</span>
            <span class="report-bar-hint">Salin format laporan harian resmi untuk grup pimpinan</span>
          </div>
          <div class="report-date-group">
            <label class="report-date-label" for="report-date">Tanggal:</label>
            <input type="date" id="report-date" class="filter-input report-date-input" />
          </div>
        </div>
        <div class="report-bar-actions">
          <button type="button" class="btn btn-primary" id="copy-report-btn">Copy Laporan Harian</button>
          <span id="copy-feedback" class="copy-feedback"></span>
        </div>
      </section>

      <!-- DETAIL DATA TABLE -->
      <section class="section-box">
        <div class="chart-header detail-header">
          <div>
            <span class="chart-title">DETAIL TRANSAKSI</span>
            <span id="table-info" class="table-info"></span>
          </div>
          <div class="table-controls">
            <input type="text" id="search-input" class="search-input" placeholder="Cari no. dokumen, BPPM, bank, petugas, lokasi…" />
          </div>
        </div>
        <div class="table-scroll">
          <table class="detail-table">
            <thead>
              <tr>
                <th>Tanggal</th>
                <th>No. Dokumen</th>
                <th>Jenis</th>
                <th>Lokasi</th>
                <th>BM</th>
                <th>PPN</th>
                <th>PPH</th>
                <th>Jumlah</th>
                <th>Kanal</th>
                <th>Bank</th>
                <th>Petugas</th>
              </tr>
            </thead>
            <tbody id="detail-tbody"></tbody>
          </table>
        </div>
        <div class="pagination" id="pagination"></div>
      </section>

    </div>
  `;
};

// ============================================================
// VIEW LOGIC
// ============================================================

let dashboardBound = false;

export const initDashboard = (appState) => {
  if (appState.rawData && appState.rawData.length > 0) {
    const dates = [...new Set(appState.rawData.map(r => r.dateStr))].sort();
    const activeYear = (dates[dates.length - 1] || '').slice(0, 4);
    const ytdBtn = document.getElementById('dash-ytd-pill');
    if (ytdBtn && activeYear) ytdBtn.textContent = `YTD ${activeYear}`;
  }

  if (!dashboardBound) {
    dashboardBound = true;

    // Apply button & direct select/date/checkbox updates
    document.getElementById('apply-filters')?.addEventListener('click', () => applyFilters(appState));
    ['date-from', 'date-to', 'location-filter'].forEach(id => {
      document.getElementById(id)?.addEventListener('change', () => {
        if (id === 'date-from' || id === 'date-to') {
          document.querySelectorAll('#dash-preset-pills .preset-pill').forEach(p => p.classList.remove('active'));
        }
        applyFilters(appState);
      });
    });
    document.querySelectorAll('.doc-filter').forEach(cb => {
      cb.addEventListener('change', () => applyFilters(appState));
    });

    // Quick Date Presets
    document.getElementById('dash-preset-pills')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.preset-pill');
      if (!btn || appState.rawData.length === 0) return;
      document.querySelectorAll('#dash-preset-pills .preset-pill').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');

      const dates = [...new Set(appState.rawData.map(r => r.dateStr))].sort();
      const dMin = dates[0];
      const dMax = dates[dates.length - 1];
      const activeYear = dMax.slice(0, 4);
      const fromEl = document.getElementById('date-from');
      const toEl = document.getElementById('date-to');
      const preset = btn.dataset.preset;

      if (preset === 'today') {
        fromEl.value = dMax;
        toEl.value = dMax;
      } else if (preset === '7d') {
        fromEl.value = shiftDateStr(dMax, -6);
        toEl.value = dMax;
      } else if (preset === '30d') {
        fromEl.value = shiftDateStr(dMax, -29);
        toEl.value = dMax;
      } else if (preset === 'month') {
        fromEl.value = dMax.slice(0, 7) + '-01';
        toEl.value = dMax;
      } else if (preset === 'smt1') {
        fromEl.value = `${activeYear}-01-01`;
        toEl.value = `${activeYear}-06-30`;
      } else if (preset === 'smt2') {
        fromEl.value = `${activeYear}-07-01`;
        toEl.value = dMax >= `${activeYear}-07-01` ? dMax : `${activeYear}-12-31`;
      } else if (preset === 'ytd') {
        const ytdStart = `${activeYear}-01-01`;
        fromEl.value = dMin > ytdStart ? dMin : ytdStart;
        toEl.value = dMax;
      } else if (preset === '2026') {
        fromEl.value = '2026-01-01';
        toEl.value = '2026-12-31';
      } else {
        fromEl.value = dMin;
        toEl.value = dMax;
      }
      applyFilters(appState);
    });

    // Quick Export Buttons on Dashboard
    const getFilterOpts = () => ({
      from: document.getElementById('date-from')?.value || '',
      to: document.getElementById('date-to')?.value || '',
      location: document.getElementById('location-filter')?.value || 'ALL',
      docTypes: [...document.querySelectorAll('.doc-filter:checked')].map(el => el.value),
    });

    document.getElementById('dash-quick-pdf')?.addEventListener('click', () => {
      const opts = getFilterOpts();
      generatePDFReport('executive_summary', appState.filteredData, appState.rawData, opts);
    });
    document.getElementById('dash-quick-xlsx')?.addEventListener('click', () => {
      const opts = getFilterOpts();
      exportDataToXLSX(appState.filteredData, appState.rawData, {
        ...opts,
        rangeTag: `${opts.from}_to_${opts.to}`,
      });
    });
    document.getElementById('dash-quick-csv')?.addEventListener('click', () => {
      const opts = getFilterOpts();
      exportDataToCSV(appState.filteredData, `${opts.from}_to_${opts.to}`);
    });
    document.getElementById('dash-open-reports')?.addEventListener('click', () => {
      // Sync current dashboard filter into Reports tab and switch to it
      const opts = getFilterOpts();
      const repFrom = document.getElementById('rep-date-from');
      const repTo = document.getElementById('rep-date-to');
      const repLoc = document.getElementById('rep-location');
      if (repFrom) repFrom.value = opts.from;
      if (repTo) repTo.value = opts.to;
      if (repLoc) repLoc.value = opts.location;
      document.querySelectorAll('.rep-doc-filter').forEach(cb => {
        cb.checked = opts.docTypes.includes(cb.value);
      });
      activateTab('reports', () => initReports(appState));
    });

    // Narrative toggle & copy insights
    document.getElementById('toggle-narrative-btn')?.addEventListener('click', (e) => {
      const el = document.getElementById('insights-narrative');
      if (!el) return;
      const hidden = el.hasAttribute('hidden');
      if (hidden) {
        el.removeAttribute('hidden');
        e.currentTarget.textContent = 'Sembunyikan Narasi';
      } else {
        el.setAttribute('hidden', '');
        e.currentTarget.textContent = 'Lihat Ringkasan Naratif';
      }
    });

    document.getElementById('copy-insights-btn')?.addEventListener('click', async () => {
      const opts = getFilterOpts();
      const ins = computeKeyInsights(appState.filteredData, appState.rawData, opts.from, opts.to);
      const text = `KEY INSIGHTS TERMIDASH (${fmtDateID(opts.from)} s.d. ${fmtDateID(opts.to)})\n` +
        ins.bullets.map((b, i) => `${i + 1}. ${b}`).join('\n');
      const fb = document.getElementById('insights-feedback');
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      if (fb) {
        fb.textContent = '✓ Tersalin';
        setTimeout(() => { fb.textContent = ''; }, 2500);
      }
    });

    // Search input
    document.getElementById('search-input')?.addEventListener('input', (e) => {
      appState.searchQuery = e.target.value.toLowerCase().trim();
      appState.currentPage = 1;
      renderDetailTable(appState);
    });

    // Daily WA report copy
    document.getElementById('copy-report-btn')?.addEventListener('click', () => handleCopyReport(appState));
  }

  initReportDatePicker(appState);
  applyFilters(appState);
};

export const applyFilters = (appState) => {
  if (appState.rawData.length === 0) return;

  const from = document.getElementById('date-from')?.value || '';
  const to = document.getElementById('date-to')?.value || '';
  const loc = document.getElementById('location-filter')?.value || 'ALL';
  const checkedTypes = [...document.querySelectorAll('.doc-filter:checked')].map(el => el.value);

  appState.filteredData = appState.rawData.filter(r => {
    if (from && r.dateStr < from) return false;
    if (to && r.dateStr > to) return false;
    if (loc !== 'ALL' && r.lokasi !== loc) return false;
    if (!checkedTypes.includes(r.docType)) return false;
    return true;
  });

  appState.currentPage = 1;

  renderKeyInsights(appState, from, to);
  renderKPIs(appState);
  appState.charts.donut = renderDonutChart(appState.filteredData, appState.docTypes, appState.docColors, appState.charts.donut);
  const trendSource = (from && to && from === to)
    ? appState.rawData.filter(r => r.dateStr <= to && (loc === 'ALL' || r.lokasi === loc) && checkedTypes.includes(r.docType))
    : appState.filteredData;
  appState.charts.trend = renderTrendChart(trendSource, appState.charts.trend);
  renderBreakdown(appState);
  renderDetailTable(appState);
};

// ============================================================
// RENDERERS
// ============================================================

function renderKeyInsights(appState, from, to) {
  const grid = document.getElementById('insights-cards-grid');
  const listEl = document.getElementById('insights-narrative-list');
  const labelEl = document.getElementById('insights-period-label');
  if (!grid) return;

  const insights = computeKeyInsights(appState.filteredData, appState.rawData, from, to);

  if (labelEl) {
    if (!insights.meta.effectiveFrom) {
      labelEl.textContent = 'Tidak ada data pada filter terpilih';
    } else if (insights.meta.effectiveFrom === insights.meta.effectiveTo) {
      labelEl.textContent = `Hari Terakhir · ${fmtDateID(insights.meta.effectiveFrom)}`;
    } else {
      labelEl.textContent = `Periode ${fmtDateID(insights.meta.effectiveFrom)} s.d. ${fmtDateID(insights.meta.effectiveTo)}`;
    }
  }

  if (insights.cards.length === 0) {
    grid.innerHTML = `<div class="insight-empty">Tidak ada data untuk dianalisis pada filter saat ini.</div>`;
    if (listEl) listEl.innerHTML = '';
    return;
  }

  grid.innerHTML = insights.cards.map(c => `
    <article class="insight-card tone-${c.tone}">
      <div class="insight-tag">${c.tag}</div>
      <div class="insight-metric">${c.metric}</div>
      <div class="insight-title">${c.title}</div>
      <p class="insight-detail">${c.detail}</p>
    </article>
  `).join('');

  if (listEl) {
    listEl.innerHTML = insights.bullets.map(b => `<li>${b}</li>`).join('');
  }
}

function renderKPIs(appState) {
  const data = appState.filteredData;

  // Use latest date in dataset as reference month/year so KPIs stay meaningful
  const latestDateStr = appState.rawData.length > 0
    ? appState.rawData[appState.rawData.length - 1].dateStr
    : today();
  const curMonth = latestDateStr.slice(0, 7);
  const curYear = latestDateStr.slice(0, 4);

  const totalRev = sum(data, 'jumlah');
  const totalDocs = data.length;
  const monthData = data.filter(r => r.monthStr === curMonth);
  const yearData = data.filter(r => r.yearStr === curYear);
  const monthRev = sum(monthData, 'jumlah');
  const yearRev = sum(yearData, 'jumlah');
  const avgPerDoc = totalDocs > 0 ? totalRev / totalDocs : 0;

  const uniqueDays = [...new Set(data.map(r => r.dateStr))];
  const avgPerDay = uniqueDays.length > 0 ? totalRev / uniqueDays.length : 0;

  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setText('kpi-total-revenue', fmtIDR(totalRev));
  setText('kpi-total-docs', `${fmtNum(totalDocs)} dokumen`);
  setText('kpi-month-total', fmtIDR(monthRev));
  setText('kpi-month-docs', `${fmtNum(monthData.length)} dok · ${fmtMonthID(curMonth)}`);
  setText('kpi-year-total', fmtIDR(yearRev));
  setText('kpi-year-docs', `${fmtNum(yearData.length)} dok · Tahun ${curYear}`);
  setText('kpi-avg-doc', fmtIDR(avgPerDoc));
  setText('kpi-avg-day', fmtIDR(avgPerDay));
  setText('kpi-active-days', `${fmtNum(uniqueDays.length)} hari operasional`);
}

function renderBreakdown(appState) {
  const data = appState.filteredData;
  const byType = groupBy(data, r => r.docType);
  const totalRev = sum(data, 'jumlah') || 1;

  const tbody = document.getElementById('breakdown-tbody');
  const tfoot = document.getElementById('breakdown-tfoot');
  if (!tbody) return;

  tbody.innerHTML = appState.docTypes.map(t => {
    const rows = byType[t] || [];
    if (rows.length === 0) return '';
    const rev = sum(rows, 'jumlah');
    const avg = rev / rows.length;
    const pct = ((rev / totalRev) * 100).toFixed(1);
    const color = appState.docColors[t] || '#64748b';

    return `<tr>
      <td><span class="doc-badge badge-${t}">${t}</span></td>
      <td>${fmtNum(rows.length)}</td>
      <td>${fmtIDR(sum(rows, 'bm'))}</td>
      <td>${fmtIDR(sum(rows, 'ppn'))}</td>
      <td>${fmtIDR(sum(rows, 'pph'))}</td>
      <td>${fmtIDR(sum(rows, 'bk'))}</td>
      <td>${fmtIDR(avg)}</td>
      <td style="color:${color};font-weight:700">${fmtIDR(rev)}</td>
      <td>${pct}%</td>
    </tr>`;
  }).join('');

  if (tfoot) {
    if (data.length === 0) {
      tfoot.innerHTML = '';
    } else {
      const grandTotal = sum(data, 'jumlah');
      tfoot.innerHTML = `<tr class="table-total-row">
        <td>TOTAL</td>
        <td>${fmtNum(data.length)}</td>
        <td>${fmtIDR(sum(data, 'bm'))}</td>
        <td>${fmtIDR(sum(data, 'ppn'))}</td>
        <td>${fmtIDR(sum(data, 'pph'))}</td>
        <td>${fmtIDR(sum(data, 'bk'))}</td>
        <td>${fmtIDR(grandTotal / data.length)}</td>
        <td>${fmtIDR(grandTotal)}</td>
        <td>100.0%</td>
      </tr>`;
    }
  }
}

function renderDetailTable(appState) {
  const search = appState.searchQuery;
  let data = appState.filteredData;

  if (search) {
    data = data.filter(r =>
      r.docNum.toLowerCase().includes(search) ||
      (r.bppm || '').toLowerCase().includes(search) ||
      r.docType.toLowerCase().includes(search) ||
      r.bank.toLowerCase().includes(search) ||
      r.petugas.toLowerCase().includes(search) ||
      r.admin.toLowerCase().includes(search) ||
      r.lokasi.toLowerCase().includes(search) ||
      r.keterangan.toLowerCase().includes(search)
    );
  }

  const total = data.length;
  const totalPages = Math.max(1, Math.ceil(total / appState.PAGE_SIZE));
  appState.currentPage = Math.min(appState.currentPage, totalPages);

  const start = (appState.currentPage - 1) * appState.PAGE_SIZE;
  const pageData = data.slice(start, start + appState.PAGE_SIZE);

  const tbody = document.getElementById('detail-tbody');
  if (!tbody) return;

  if (pageData.length === 0) {
    tbody.innerHTML = `<tr><td colspan="11" style="text-align:center;padding:28px;color:var(--text-dim)">Tidak ada data transaksi yang cocok.</td></tr>`;
  } else {
    tbody.innerHTML = pageData.map(r => `
      <tr>
        <td class="mono">${r.dateStr}</td>
        <td class="mono doc-num-cell" title="${r.docNum}">${r.docNum || '—'}</td>
        <td><span class="doc-badge badge-${r.docType}">${r.docType}</span></td>
        <td><span class="loc-pill">${r.lokasi || '—'}</span></td>
        <td class="mono">${fmtNum(r.bm)}</td>
        <td class="mono">${fmtNum(r.ppn)}</td>
        <td class="mono">${fmtNum(r.pph)}</td>
        <td class="mono val-strong">${fmtIDR(r.jumlah)}</td>
        <td>${r.keterangan || '—'}</td>
        <td>${r.bank || '—'}</td>
        <td>${r.petugas || '—'}</td>
      </tr>
    `).join('');
  }

  const infoEl = document.getElementById('table-info');
  if (infoEl) {
    infoEl.textContent = total > 0
      ? `Menampilkan ${(start + 1).toLocaleString('id-ID')}–${Math.min(start + appState.PAGE_SIZE, total).toLocaleString('id-ID')} dari ${total.toLocaleString('id-ID')} transaksi`
      : '0 transaksi';
  }

  renderPagination(appState, totalPages);
}

function renderPagination(appState, totalPages) {
  const pg = document.getElementById('pagination');
  if (!pg) return;

  const maxVisible = 7;
  let pages = [];

  if (totalPages <= maxVisible) {
    pages = Array.from({ length: totalPages }, (_, i) => i + 1);
  } else {
    const around = new Set([1, totalPages, appState.currentPage, appState.currentPage - 1, appState.currentPage + 1].filter(p => p >= 1 && p <= totalPages));
    pages = [...around].sort((a, b) => a - b);

    const withEllipsis = [];
    for (let i = 0; i < pages.length; i++) {
      if (i > 0 && pages[i] - pages[i - 1] > 1) withEllipsis.push('…');
      withEllipsis.push(pages[i]);
    }
    pages = withEllipsis;
  }

  pg.innerHTML = `
    <button type="button" class="page-btn" ${appState.currentPage === 1 ? 'disabled' : ''} data-page="${appState.currentPage - 1}">‹</button>
    ${pages.map(p => p === '…'
      ? `<span class="page-ellipsis">…</span>`
      : `<button type="button" class="page-btn ${p === appState.currentPage ? 'active' : ''}" data-page="${p}">${p}</button>`
    ).join('')}
    <button type="button" class="page-btn" ${appState.currentPage === totalPages ? 'disabled' : ''} data-page="${appState.currentPage + 1}">›</button>
  `;

  pg.querySelectorAll('[data-page]').forEach(btn => {
    btn.addEventListener('click', () => {
      const p = parseInt(btn.dataset.page, 10);
      if (!isNaN(p) && p >= 1 && p <= totalPages) {
        appState.currentPage = p;
        renderDetailTable(appState);
      }
    });
  });
}

// ============================================================
// DAILY REPORT LOGIC (WhatsApp Format)
// ============================================================

function initReportDatePicker(appState) {
  const el = document.getElementById('report-date');
  if (!el) return;
  if (appState.rawData.length > 0) {
    const dates = [...new Set(appState.rawData.map(r => r.dateStr))].sort();
    el.value = dates[dates.length - 1];
  } else {
    el.value = today();
  }
}

function generateReport(appState, reportDateStr) {
  if (appState.rawData.length === 0) return 'Data belum dimuat.';

  const byDate = groupBy(appState.rawData, r => r.dateStr);
  const sortedDates = Object.keys(byDate).sort();

  const dayData = byDate[reportDateStr] || [];
  const prevDates = sortedDates.filter(d => d < reportDateStr);
  const yestStr = prevDates.length > 0 ? prevDates[prevDates.length - 1] : null;
  const yestData = yestStr ? (byDate[yestStr] || []) : [];

  const revByType = {};
  appState.docTypes.forEach(t => {
    revByType[t] = sum(dayData.filter(r => r.docType === t), 'jumlah');
  });

  const totalToday = sum(dayData, 'jumlah');
  const totalDocs = dayData.length;
  const totalYest = sum(yestData, 'jumlah');

  const pctVsYest = pctChange(totalToday, totalYest);
  const deltaYestStr = pctVsYest !== null
    ? (pctVsYest >= 0 ? `+${pctVsYest.toFixed(1)}%` : `${pctVsYest.toFixed(1)}%`)
    : 'N/A';

  const uniqueDays = [...new Set(appState.rawData.map(r => r.dateStr))];
  const totalAll = sum(appState.rawData, 'jumlah');
  const dailyAvg = uniqueDays.length > 0 ? totalAll / uniqueDays.length : 0;
  const pctVsAvg = pctChange(totalToday, dailyAvg);
  const deltaAvgStr = pctVsAvg !== null
    ? (pctVsAvg >= 0 ? `+${pctVsAvg.toFixed(1)}%` : `${pctVsAvg.toFixed(1)}%`)
    : 'N/A';

  const monthStr = reportDateStr.slice(0, 7);
  const monthData = appState.rawData.filter(r => r.monthStr === monthStr);
  const monthTotal = sum(monthData, 'jumlah');
  const monthDocs = monthData.length;

  const yearStr = reportDateStr.slice(0, 4);
  const yearData = appState.rawData.filter(r => r.yearStr === yearStr);
  const yearTotal = sum(yearData, 'jumlah');
  const yearDocs = yearData.length;

  const topTypes = appState.docTypes
    .filter(t => revByType[t] > 0)
    .sort((a, b) => revByType[b] - revByType[a]);

  const topType = topTypes.length > 0 ? topTypes[0] : '—';
  const topRevStr = topTypes.length > 0 ? fmtIDRFull(revByType[topTypes[0]]) : '—';

  const t3Today = sum(dayData.filter(r => r.lokasi === 'T3'), 'jumlah');
  const t2Today = sum(dayData.filter(r => r.lokasi === 'T2'), 'jumlah');

  let insight = '';
  if (pctVsAvg !== null && pctVsAvg > 0) {
    insight += `✅ Hari ini ABOVE average — performa sangat baik!\n`;
  } else if (pctVsAvg !== null && pctVsAvg < -10) {
    insight += `⚠️ Hari ini BELOW average — perlu perhatian.\n`;
  } else {
    insight += `📊 Hari ini dalam rentang normal.\n`;
  }
  if (pctVsYest !== null && pctVsYest > 20) {
    insight += `🚀 Lonjakan signifikan vs kemarin (${deltaYestStr})!\n`;
  } else if (pctVsYest !== null && pctVsYest < -20) {
    insight += `📉 Penurunan signifikan vs kemarin (${deltaYestStr}).\n`;
  }
  if (topType !== '—') {
    insight += `📌 ${topType} mendominasi penerimaan hari ini.\n`;
  }

  const now = new Date();
  const jamWIB = now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }) + ' WIB';

  const sep = '━━━━━━━━━━━━━━━━━━━━━━━━━━';
  const lines = [
    `📊 *LAPORAN HARIAN PENERIMAAN TERMINAL*`,
    `*Terminal 3 dan 2F — Bea Cukai Soekarno Hatta*`,
    sep,
    `📅 *Tanggal:* ${fmtDateID(reportDateStr)}`,
    ``,
    `💰 *BREAKDOWN HARI INI:*`,
    ...appState.docTypes.map(t => `├ ${t}: ${fmtIDRFull(revByType[t])}`),
    ``,
    `🏢 *TERMINAL:* T3 ${fmtIDRFull(t3Today)} | T2 ${fmtIDRFull(t2Today)}`,
    `💵 *GRAND TOTAL : ${fmtIDRFull(totalToday)}*`,
    `📋 *DOKUMEN : ${totalDocs.toLocaleString('id-ID')}*`,
    ``,
    `📈 *vs KEMARIN:* ${deltaYestStr} (Kemarin: ${fmtIDRFull(totalYest)})`,
    `⬆️ *vs RATA-RATA:* ${deltaAvgStr} (Avg: ${fmtIDRFull(dailyAvg)})`,
    ``,
    `🏆 *TOP PENERIMAAN:* ${topType} (${topRevStr})`,
    ``,
    `📅 *BULAN ${fmtMonthID(monthStr).toUpperCase()}:*`,
    `├ Jumlah Dokumen: ${monthDocs.toLocaleString('id-ID')}`,
    `└ Total : ${fmtIDRFull(monthTotal)}`,
    ``,
    `📆 *TAHUN ${yearStr}:*`,
    `├ Jumlah Dokumen: ${yearDocs.toLocaleString('id-ID')}`,
    `└ Total : ${fmtIDRFull(yearTotal)}`,
    ``,
    `💡 *INSIGHT:*`,
    insight.trim(),
    sep,
    `🔗 *Detail & Analisis Lengkap:*`,
    `http://s.kemenkeu.go.id/DashboardTerminal`,
    `🤖 _Auto-generated by TermiDash — Bea Cukai Soekarno-Hatta_`,
    `🕐 _${jamWIB}_`,
  ];

  return lines.join('\n');
}

async function handleCopyReport(appState) {
  const dateEl = document.getElementById('report-date');
  const reportDateStr = dateEl ? dateEl.value : today();

  if (!reportDateStr) {
    alert('Pilih tanggal terlebih dahulu.');
    return;
  }

  const text = generateReport(appState, reportDateStr);
  const showCopyFeedback = (msg) => {
    const el = document.getElementById('copy-feedback');
    if (!el) return;
    el.textContent = msg;
    setTimeout(() => { el.textContent = ''; }, 3000);
  };

  try {
    await navigator.clipboard.writeText(text);
    showCopyFeedback('✓ Tersalin!');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showCopyFeedback('✓ Tersalin!');
  }
}
