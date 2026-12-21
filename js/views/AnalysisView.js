import { fmtIDR, fmtNum, sum, groupBy, today, toDateStr, toMonthStr, lastNMonths, deltaBadge } from '../utils.js';
import { renderMonthlyTrendChart, renderChannelChart } from '../charts.js';

// ============================================================
// HTML TEMPLATE
// ============================================================
export const AnalysisView = () => {
  return `
    <div id="tab-analysis" class="tab-panel">

      <!-- COMPARATIVE INSIGHTS -->
      <section class="section-box">
        <div class="chart-header"><span class="chart-title">PERBANDINGAN PERIODE</span></div>
        <div class="compare-grid">
          <div class="compare-card" id="comp-today"></div>
          <div class="compare-card" id="comp-week"></div>
          <div class="compare-card" id="comp-month"></div>
          <div class="compare-card" id="comp-daily-avg"></div>
        </div>
      </section>

      <!-- TERMINAL & PAYMENT CHANNEL ANALYTICS (NEW FROM 17-COL LIVE DB) -->
      <section class="charts-row">
        <div class="section-box" style="flex:1; min-width: 280px; margin-bottom: 0;">
          <div class="chart-header"><span class="chart-title">PERFORMA TERMINAL (T3 vs T2F)</span></div>
          <div id="terminal-compare-wrap" class="terminal-compare-wrap"></div>
        </div>
        <div class="chart-box" style="flex:1.2; min-width: 280px;">
          <div class="chart-header"><span class="chart-title">DISTRIBUSI KANAL PEMBAYARAN</span></div>
          <div class="chart-canvas-wrap chart-sm">
            <canvas id="chart-payment-channel"></canvas>
          </div>
        </div>
      </section>

      <!-- PER DOKUMEN TYPE ANALYSIS -->
      <section class="section-box">
        <div class="chart-header"><span class="chart-title">ANALISIS PER JENIS DOKUMEN — HARI TERAKHIR vs SEBELUMNYA</span></div>
        <div class="doc-compare-grid" id="doc-compare-grid"></div>
      </section>

      <!-- MONTHLY TREND PER DOC TYPE -->
      <section class="section-box">
        <div class="chart-header"><span class="chart-title">TREN BULANAN PER JENIS DOKUMEN (6 BULAN TERAKHIR)</span></div>
        <div class="chart-canvas-wrap chart-lg">
          <canvas id="chart-monthly-trend"></canvas>
        </div>
      </section>

      <!-- MONTHLY COMPARISON TABLE -->
      <section class="section-box">
        <div class="chart-header"><span class="chart-title">PERBANDINGAN BULANAN PER JENIS DOKUMEN (6 BULAN TERAKHIR)</span></div>
        <div class="mobile-scroll">
          <table class="breakdown-table">
            <thead id="monthly-compare-head"></thead>
            <tbody id="monthly-compare-tbody"></tbody>
          </table>
        </div>
      </section>

      <!-- TOP/BOTTOM DAYS -->
      <section class="charts-row">
        <div class="section-box" style="flex:1; min-width:280px; margin-bottom:0;">
          <div class="chart-header"><span class="chart-title">TOP 10 HARI TERTINGGI</span></div>
          <div class="mobile-scroll">
            <table class="breakdown-table">
              <thead><tr><th>Rank</th><th>Tanggal</th><th>Penerimaan</th><th>Dok.</th></tr></thead>
              <tbody id="top10-tbody"></tbody>
            </table>
          </div>
        </div>
        <div class="section-box" style="flex:1; min-width:280px; margin-bottom:0;">
          <div class="chart-header"><span class="chart-title">TOP 10 HARI TERENDAH</span></div>
          <div class="mobile-scroll">
            <table class="breakdown-table">
              <thead><tr><th>Rank</th><th>Tanggal</th><th>Penerimaan</th><th>Dok.</th></tr></thead>
              <tbody id="bottom10-tbody"></tbody>
            </table>
          </div>
        </div>
      </section>

    </div>
  `;
};

// ============================================================
// VIEW LOGIC
// ============================================================

export const initAnalysis = (appState) => {
  if (appState.rawData.length === 0) return;

  renderComparisons(appState);
  renderTerminalComparison(appState);
  appState.charts.channel = renderChannelChart(appState.rawData, appState.charts.channel);
  renderDocCompare(appState);
  renderMonthlyComparison(appState);

  appState.charts.monthlyTrend = renderMonthlyTrendChart(
    appState.rawData,
    appState.docTypes,
    appState.docColors,
    appState.charts.monthlyTrend
  );

  renderTopBottomDays(appState);
};

// ============================================================
// RENDERERS
// ============================================================

function renderTerminalComparison(appState) {
  const wrap = document.getElementById('terminal-compare-wrap');
  if (!wrap) return;
  const data = appState.rawData;
  const totalRev = sum(data, 'jumlah') || 1;
  const byLoc = groupBy(data, r => r.lokasi || 'LAINNYA');

  const items = [
    { code: 'T3', name: 'Terminal 3 Internasional', rows: byLoc['T3'] || [], color: '#0f2942' },
    { code: 'T2', name: 'Terminal 2F Internasional', rows: byLoc['T2'] || [], color: '#c4841d' },
  ];

  wrap.innerHTML = items.map(it => {
    const rev = sum(it.rows, 'jumlah');
    const share = (rev / totalRev) * 100;
    const avg = it.rows.length > 0 ? rev / it.rows.length : 0;
    return `
      <div class="terminal-stat-card">
        <div class="terminal-stat-top">
          <div>
            <span class="loc-pill loc-lg">${it.code}</span>
            <span class="terminal-name">${it.name}</span>
          </div>
          <span class="terminal-share">${share.toFixed(1)}%</span>
        </div>
        <div class="terminal-bar-track">
          <div class="terminal-bar-fill" style="width:${share.toFixed(1)}%; background:${it.color}"></div>
        </div>
        <div class="terminal-stat-bottom">
          <div><span class="t-lbl">Total:</span> <strong class="mono">${fmtIDR(rev)}</strong></div>
          <div><span class="t-lbl">Volume:</span> <strong class="mono">${fmtNum(it.rows.length)} dok</strong></div>
          <div><span class="t-lbl">Avg/Dok:</span> <strong class="mono">${fmtIDR(avg)}</strong></div>
        </div>
      </div>
    `;
  }).join('');
}

function renderComparisons(appState) {
  const data = appState.rawData;
  const byDate = groupBy(data, r => r.dateStr);
  const sortedDates = Object.keys(byDate).sort();

  const todayStr = sortedDates[sortedDates.length - 1] || today();
  const yesterdayStr = sortedDates[sortedDates.length - 2] || '';

  const todayRev = sum(byDate[todayStr] || [], 'jumlah');
  const yestRev = sum(byDate[yesterdayStr] || [], 'jumlah');

  const [ty, tm, td] = todayStr.split('-').map(Number);
  const refDate = new Date(ty, tm - 1, td);
  const dayOfWeek = refDate.getDay();
  const weekStart = new Date(refDate);
  weekStart.setDate(refDate.getDate() - dayOfWeek);

  const lastWeekStart = new Date(weekStart);
  lastWeekStart.setDate(weekStart.getDate() - 7);

  const weekData = data.filter(r => r.date >= weekStart && r.date <= refDate);
  const lastWeekData = data.filter(r => r.date >= lastWeekStart && r.date < weekStart);

  const weekRev = sum(weekData, 'jumlah');
  const lastWeekRev = sum(lastWeekData, 'jumlah');

  const curMonthStr = todayStr.slice(0, 7);
  const prevMonthDate = new Date(ty, tm - 2, 1);
  const prevMonthStr = toMonthStr(prevMonthDate);

  const curMonthRev = sum(data.filter(r => r.monthStr === curMonthStr), 'jumlah');
  const prevMonthRev = sum(data.filter(r => r.monthStr === prevMonthStr), 'jumlah');

  const uniqueDays = [...new Set(data.map(r => r.dateStr))];
  const totalRev = sum(data, 'jumlah');
  const dailyAvg = uniqueDays.length > 0 ? totalRev / uniqueDays.length : 0;

  renderCompareCard('comp-today', 'Hari Terakhir vs Sebelumnya',
    [['Terakhir', todayStr, todayRev], ['Sebelumnya', yesterdayStr, yestRev]], todayRev, yestRev);

  renderCompareCard('comp-week', 'Minggu Ini vs Minggu Lalu',
    [['Minggu Ini', `${toDateStr(weekStart)} – ${todayStr}`, weekRev],
      ['Minggu Lalu', '', lastWeekRev]], weekRev, lastWeekRev);

  renderCompareCard('comp-month', 'Bulan Ini vs Bulan Lalu',
    [['Bulan Ini', curMonthStr, curMonthRev],
      ['Bulan Lalu', prevMonthStr, prevMonthRev]], curMonthRev, prevMonthRev);

  const el = document.getElementById('comp-daily-avg');
  if (el) {
    el.innerHTML = `
      <div class="compare-card-title">Hari Terakhir vs Rata-rata Harian</div>
      <div class="compare-row"><span class="compare-row-label">Hari Terakhir</span><span class="compare-row-val mono">${fmtIDR(todayRev)}</span></div>
      <div class="compare-row"><span class="compare-row-label">Rata-rata Harian</span><span class="compare-row-val mono">${fmtIDR(dailyAvg)}</span></div>
      ${deltaBadge(todayRev, dailyAvg)}
    `;
  }
}

function renderCompareCard(id, title, rows, cur, prev) {
  const el = document.getElementById(id);
  if (!el) return;
  el.innerHTML = `
    <div class="compare-card-title">${title}</div>
    ${rows.map(([label, sub, val]) => `
      <div class="compare-row">
        <span class="compare-row-label">${label}${sub ? ` <small class="sub-muted">${sub}</small>` : ''}</span>
        <span class="compare-row-val mono">${fmtIDR(val)}</span>
      </div>
    `).join('')}
    ${deltaBadge(cur, prev)}
  `;
}

function renderDocCompare(appState) {
  const data = appState.rawData;
  const byDate = groupBy(data, r => r.dateStr);
  const sortedDates = Object.keys(byDate).sort();
  const todayStr = sortedDates[sortedDates.length - 1] || '';
  const yestStr = sortedDates[sortedDates.length - 2] || '';

  const todayData = byDate[todayStr] || [];
  const yestData = byDate[yestStr] || [];

  const grid = document.getElementById('doc-compare-grid');
  if (!grid) return;

  grid.innerHTML = appState.docTypes.map(t => {
    const tr = sum(todayData.filter(r => r.docType === t), 'jumlah');
    const yr = sum(yestData.filter(r => r.docType === t), 'jumlah');
    const tc = todayData.filter(r => r.docType === t).length;
    const yc = yestData.filter(r => r.docType === t).length;
    const color = appState.docColors[t];

    return `<div class="doc-compare-card">
      <div class="doc-compare-type" style="color:${color}">
        <span class="doc-badge badge-${t}">${t}</span>
      </div>
      <div class="compare-row"><span class="compare-row-label">Terakhir</span><span class="compare-row-val mono">${fmtIDR(tr)} (${tc} dok)</span></div>
      <div class="compare-row"><span class="compare-row-label">Sebelumnya</span><span class="compare-row-val mono">${fmtIDR(yr)} (${yc} dok)</span></div>
      ${deltaBadge(tr, yr)}
    </div>`;
  }).join('');
}

function renderMonthlyComparison(appState) {
  const months = lastNMonths(appState.rawData, 6);
  const byMonth = groupBy(appState.rawData, r => r.monthStr);

  const head = document.getElementById('monthly-compare-head');
  const tbody = document.getElementById('monthly-compare-tbody');
  if (!head || !tbody) return;

  head.innerHTML = `<tr>
    <th>Jenis Dokumen</th>
    ${months.map(m => `<th colspan="2">${m}</th>`).join('')}
  </tr>
  <tr>
    <th></th>
    ${months.map(() => `<th>Penerimaan</th><th>Dok.</th>`).join('')}
  </tr>`;

  tbody.innerHTML = appState.docTypes.map(t => {
    const cells = months.map(m => {
      const rows = (byMonth[m] || []).filter(r => r.docType === t);
      return `<td class="mono">${fmtIDR(sum(rows, 'jumlah'))}</td><td class="mono">${fmtNum(rows.length)}</td>`;
    }).join('');

    return `<tr>
      <td><span class="doc-badge badge-${t}">${t}</span></td>
      ${cells}
    </tr>`;
  }).join('');
}

function renderTopBottomDays(appState) {
  const byDate = groupBy(appState.rawData, r => r.dateStr);
  const dayStats = Object.entries(byDate).map(([date, rows]) => ({
    date,
    rev: sum(rows, 'jumlah'),
    count: rows.length,
  })).sort((a, b) => b.rev - a.rev);

  const top10 = dayStats.slice(0, 10);
  const bottom10 = [...dayStats].sort((a, b) => a.rev - b.rev).slice(0, 10);

  const renderTable = (tbody, rows) => {
    if (!tbody) return;
    tbody.innerHTML = rows.map((d, i) => `
      <tr>
        <td class="rank-num">${i + 1}</td>
        <td class="mono">${d.date}</td>
        <td class="mono val-strong">${fmtIDR(d.rev)}</td>
        <td class="mono">${fmtNum(d.count)}</td>
      </tr>
    `).join('');
  };

  renderTable(document.getElementById('top10-tbody'), top10);
  renderTable(document.getElementById('bottom10-tbody'), bottom10);
}
