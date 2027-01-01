import {
  REPORT_TEMPLATES,
  buildReportModel,
  buildExecutiveTextReport,
  generatePDFReport,
  exportDataToCSV,
  exportDataToXLSX,
} from '../reports.js';
import { shiftDateStr } from '../utils.js';

// ============================================================
// EXECUTIVE REPORTS & EXPORT CENTER VIEW
// ============================================================

export const ReportsView = () => {
  return `
    <div id="tab-reports" class="tab-panel">

      <!-- REPORT CONFIGURATION HEADER -->
      <div class="section-box report-studio-header">
        <div class="section-head">
          <div>
            <h2 class="section-title">Pusat Laporan Eksekutif & Ekspor Data</h2>
            <p class="section-desc">Pilih rentang tanggal, filter lokasi/dokumen, dan template laporan untuk pratinjau langsung, unduh PDF resmi, atau ekspor Excel/CSV.</p>
          </div>
          <div class="export-actions-bar">
            <button class="btn btn-primary" id="rep-download-pdf">Unduh PDF Report</button>
            <button class="btn btn-secondary" id="rep-export-xlsx">Ekspor Excel (.xlsx)</button>
            <button class="btn btn-secondary" id="rep-export-csv">Ekspor CSV</button>
            <button class="btn btn-ghost" id="rep-copy-brief">Copy Brief WA</button>
          </div>
        </div>

        <!-- RANGE & FILTER CONTROLS -->
        <div class="report-controls-grid">
          <div class="filter-group">
            <label for="rep-date-from">TANGGAL MULAI</label>
            <input type="date" id="rep-date-from" class="filter-input" />
          </div>
          <div class="filter-group">
            <label for="rep-date-to">TANGGAL AKHIR</label>
            <input type="date" id="rep-date-to" class="filter-input" />
          </div>
          <div class="filter-group">
            <label for="rep-location">TERMINAL / LOKASI</label>
            <select id="rep-location" class="filter-input">
              <option value="ALL">Semua Terminal (T3 & T2)</option>
              <option value="T3">Terminal 3 (T3)</option>
              <option value="T2">Terminal 2F (T2)</option>
            </select>
          </div>
          <div class="filter-group filter-group-types">
            <label>JENIS DOKUMEN</label>
            <div class="chip-group">
              <label class="chip-check"><input type="checkbox" class="rep-doc-filter" value="IMEI" checked /><span>IMEI</span></label>
              <label class="chip-check"><input type="checkbox" class="rep-doc-filter" value="PIBK" checked /><span>PIBK</span></label>
              <label class="chip-check"><input type="checkbox" class="rep-doc-filter" value="CD" checked /><span>CD</span></label>
              <label class="chip-check"><input type="checkbox" class="rep-doc-filter" value="EKSPOR" checked /><span>EKSPOR</span></label>
            </div>
          </div>
        </div>

        <!-- QUICK PRESETS + PDF OPTIONS -->
        <div class="report-presets-row">
          <div class="preset-pills" id="rep-preset-pills">
            <button type="button" class="preset-pill" data-preset="today">Hari Terakhir</button>
            <button type="button" class="preset-pill" data-preset="7d">7 Hari</button>
            <button type="button" class="preset-pill" data-preset="30d">30 Hari</button>
            <button type="button" class="preset-pill" data-preset="month">Bulan Terakhir</button>
            <button type="button" class="preset-pill" data-preset="smt1">SMT 1</button>
            <button type="button" class="preset-pill" data-preset="smt2">SMT 2</button>
            <button type="button" class="preset-pill active" data-preset="ytd" id="rep-ytd-pill">YTD</button>
            <button type="button" class="preset-pill" data-preset="2026">2026</button>
            <button type="button" class="preset-pill" data-preset="all">Semua</button>
          </div>
          <div class="pdf-options-inline">
            <label class="inline-toggle">
              <input type="checkbox" id="rep-opt-insights" checked />
              <span>Sertakan Key Insights</span>
            </label>
            <label class="inline-toggle">
              <input type="checkbox" id="rep-opt-signature" checked />
              <span>Blok Tanda Tangan</span>
            </label>
            <span id="rep-feedback" class="copy-feedback"></span>
          </div>
        </div>
      </div>

      <!-- TEMPLATE SELECTOR GRID -->
      <div class="section-box">
        <div class="section-head compact">
          <div>
            <h3 class="section-title-sm">PILIH TEMPLATE LAPORAN EKSEKUTIF (6 TEMPLATE)</h3>
            <p class="section-desc">Setiap template disusun berdasarkan 17 kolom struktur data live dan kebutuhan rutin pimpinan.</p>
          </div>
        </div>
        <div class="template-grid" id="report-template-grid">
          ${REPORT_TEMPLATES.map((t, idx) => `
            <button type="button" class="template-card ${idx === 0 ? 'active' : ''}" data-template="${t.id}">
              <div class="template-card-top">
                <span class="template-badge">${t.badge}</span>
                <span class="template-audience">${t.audience}</span>
              </div>
              <div class="template-card-title">${t.name}</div>
              <p class="template-card-desc">${t.description}</p>
              <div class="template-card-meta">
                <span>Orientasi: ${t.orientation === 'landscape' ? 'Landscape A4' : 'Portrait A4'}</span>
              </div>
            </button>
          `).join('')}
        </div>
      </div>

      <!-- LIVE DOCUMENT PREVIEW -->
      <div class="section-box preview-shell">
        <div class="section-head compact">
          <div>
            <h3 class="section-title-sm">PRATINJAU LAPORAN LANGSUNG</h3>
            <p class="section-desc" id="rep-preview-meta">Menampilkan pratinjau struktur tabel dan Key Insights sebelum diunduh sebagai PDF.</p>
          </div>
          <button class="btn btn-primary btn-sm" id="rep-download-pdf-bottom">Unduh PDF Ini</button>
        </div>
        <div id="report-preview-container" class="report-preview-paper"></div>
      </div>

    </div>
  `;
};

// ============================================================
// REPORTS VIEW LOGIC
// ============================================================

let selectedTemplateId = REPORT_TEMPLATES[0].id;
let reportsInitialized = false;

export const initReports = (appState) => {
  if (!appState.rawData || appState.rawData.length === 0) return;

  const dates = [...new Set(appState.rawData.map(r => r.dateStr))].sort();
  const minDate = dates[0];
  const maxDate = dates[dates.length - 1];
  const activeYear = (maxDate || '').slice(0, 4);
  const ytdStart = activeYear ? `${activeYear}-01-01` : minDate;
  const defaultFrom = minDate > ytdStart ? minDate : ytdStart;

  const repYtdBtn = document.getElementById('rep-ytd-pill');
  if (repYtdBtn && activeYear) repYtdBtn.textContent = `YTD ${activeYear}`;

  const fromEl = document.getElementById('rep-date-from');
  const toEl = document.getElementById('rep-date-to');
  if (fromEl && !fromEl.value) fromEl.value = defaultFrom;
  if (toEl && !toEl.value) toEl.value = maxDate;

  const getOptions = () => {
    const from = fromEl ? fromEl.value : minDate;
    const to = toEl ? toEl.value : maxDate;
    const location = document.getElementById('rep-location')?.value || 'ALL';
    const docTypes = [...document.querySelectorAll('.rep-doc-filter:checked')].map(el => el.value);
    const includeInsights = document.getElementById('rep-opt-insights')?.checked ?? true;
    const includeSignature = document.getElementById('rep-opt-signature')?.checked ?? true;
    return { from, to, location, docTypes, includeInsights, includeSignature };
  };

  const getFiltered = (opts) => {
    return appState.rawData.filter(r => {
      if (opts.from && r.dateStr < opts.from) return false;
      if (opts.to && r.dateStr > opts.to) return false;
      if (opts.location !== 'ALL' && r.lokasi !== opts.location) return false;
      if (!opts.docTypes.includes(r.docType)) return false;
      return true;
    });
  };

  const showFeedback = (msg) => {
    const el = document.getElementById('rep-feedback');
    if (!el) return;
    el.textContent = msg;
    setTimeout(() => { el.textContent = ''; }, 3500);
  };

  const renderPreview = () => {
    const opts = getOptions();
    const filtered = getFiltered(opts);
    const container = document.getElementById('report-preview-container');
    const metaEl = document.getElementById('rep-preview-meta');
    if (!container) return;

    if (filtered.length === 0) {
      container.innerHTML = `<div class="preview-empty">Tidak ada data pada rentang dan filter yang dipilih. Ubah rentang tanggal atau filter di atas.</div>`;
      if (metaEl) metaEl.textContent = '0 baris cocok dengan filter saat ini.';
      return;
    }

    const model = buildReportModel(selectedTemplateId, filtered, appState.rawData, opts);
    if (metaEl) {
      metaEl.textContent = `${filtered.length.toLocaleString('id-ID')} transaksi terpilih · Template: ${model.template.shortName} (${model.template.orientation === 'landscape' ? 'Landscape' : 'Portrait'} A4)`;
    }

    container.innerHTML = `
      <div class="paper-banner">
        <div class="paper-ministry">KEMENTERIAN KEUANGAN REPUBLIK INDONESIA · DIREKTORAT JENDERAL BEA DAN CUKAI</div>
        <div class="paper-title">${model.title}</div>
        <div class="paper-sub">${model.subtitle} · Periode: ${model.periodLabel}</div>
      </div>

      <div class="paper-scope">${model.filterSummary}</div>

      <div class="paper-kpi-grid">
        ${model.kpis.map((k, idx) => `
          <div class="paper-kpi ${idx === 0 ? 'primary' : ''}">
            <div class="paper-kpi-label">${k.label}</div>
            <div class="paper-kpi-val">${k.value}</div>
            <div class="paper-kpi-sub">${k.sub}</div>
          </div>
        `).join('')}
      </div>

      ${opts.includeInsights ? `
        <div class="paper-insights">
          <div class="paper-insights-title">KEY INSIGHTS & RINGKASAN ANALISIS</div>
          <ol class="paper-insights-list">
            ${model.insights.map(b => `<li>${b}</li>`).join('')}
          </ol>
        </div>
      ` : ''}

      ${model.sections.map(sec => {
        const previewLimit = 30;
        const rowsToShow = sec.rows.slice(0, previewLimit);
        const hiddenCount = sec.rows.length - rowsToShow.length;
        return `
          <div class="paper-section">
            <h4 class="paper-section-title">${sec.heading}</h4>
            <div class="mobile-scroll">
              <table class="paper-table">
                <thead>
                  <tr>
                    ${sec.columns.map((c, ci) => `<th class="${(sec.alignRight || []).includes(ci) ? 'num' : ''}">${c}</th>`).join('')}
                  </tr>
                </thead>
                <tbody>
                  ${rowsToShow.map(row => `
                    <tr>
                      ${row.map((cell, ci) => `<td class="${(sec.alignRight || []).includes(ci) ? 'num' : ''}">${cell}</td>`).join('')}
                    </tr>
                  `).join('')}
                  ${hiddenCount > 0 ? `
                    <tr class="paper-truncated-row">
                      <td colspan="${sec.columns.length}">… dan ${hiddenCount.toLocaleString('id-ID')} baris lainnya (seluruh ${sec.rows.length.toLocaleString('id-ID')} baris akan tercetak lengkap di PDF).</td>
                    </tr>
                  ` : ''}
                </tbody>
                ${sec.foot ? `
                  <tfoot>
                    <tr>
                      ${sec.foot.map((cell, ci) => `<td class="${(sec.alignRight || []).includes(ci) ? 'num' : ''}">${cell}</td>`).join('')}
                    </tr>
                  </tfoot>
                ` : ''}
              </table>
            </div>
          </div>
        `;
      }).join('')}
    `;
  };

  if (!reportsInitialized) {
    reportsInitialized = true;

    // Template card click
    document.getElementById('report-template-grid')?.addEventListener('click', (e) => {
      const card = e.target.closest('.template-card');
      if (!card) return;
      document.querySelectorAll('.template-card').forEach(c => c.classList.remove('active'));
      card.classList.add('active');
      selectedTemplateId = card.dataset.template;
      renderPreview();
    });

    // Inputs change
    ['rep-date-from', 'rep-date-to', 'rep-location', 'rep-opt-insights', 'rep-opt-signature'].forEach(id => {
      document.getElementById(id)?.addEventListener('change', () => {
        document.querySelectorAll('#rep-preset-pills .preset-pill').forEach(p => p.classList.remove('active'));
        renderPreview();
      });
    });
    document.querySelectorAll('.rep-doc-filter').forEach(cb => {
      cb.addEventListener('change', renderPreview);
    });

    // Presets
    document.getElementById('rep-preset-pills')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.preset-pill');
      if (!btn) return;
      document.querySelectorAll('#rep-preset-pills .preset-pill').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      const preset = btn.dataset.preset;
      const latestDates = [...new Set(appState.rawData.map(r => r.dateStr))].sort();
      const dMin = latestDates[0];
      const dMax = latestDates[latestDates.length - 1];
      const activeYear = dMax.slice(0, 4);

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
      renderPreview();
    });

    // PDF Download (top & bottom buttons)
    const doPDF = () => {
      const opts = getOptions();
      const filtered = getFiltered(opts);
      const fname = generatePDFReport(selectedTemplateId, filtered, appState.rawData, opts);
      if (fname) showFeedback(`✓ PDF tersimpan (${fname})`);
    };
    document.getElementById('rep-download-pdf')?.addEventListener('click', doPDF);
    document.getElementById('rep-download-pdf-bottom')?.addEventListener('click', doPDF);

    // Excel export
    document.getElementById('rep-export-xlsx')?.addEventListener('click', () => {
      const opts = getOptions();
      const filtered = getFiltered(opts);
      exportDataToXLSX(filtered, appState.rawData, {
        ...opts,
        rangeTag: `${opts.from}_to_${opts.to}`,
      });
      showFeedback('✓ File Excel (.xlsx) diunduh');
    });

    // CSV export
    document.getElementById('rep-export-csv')?.addEventListener('click', () => {
      const opts = getOptions();
      const filtered = getFiltered(opts);
      exportDataToCSV(filtered, `${opts.from}_to_${opts.to}`);
      showFeedback('✓ File CSV diunduh');
    });

    // Copy Executive WA Brief
    document.getElementById('rep-copy-brief')?.addEventListener('click', async () => {
      const opts = getOptions();
      const filtered = getFiltered(opts);
      if (filtered.length === 0) {
        alert('Tidak ada data untuk disalin.');
        return;
      }
      const model = buildReportModel(selectedTemplateId, filtered, appState.rawData, opts);
      const text = buildExecutiveTextReport(model);
      try {
        await navigator.clipboard.writeText(text);
        showFeedback('✓ Executive Brief tersalin!');
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showFeedback('✓ Executive Brief tersalin!');
      }
    });
  }

  renderPreview();
};
