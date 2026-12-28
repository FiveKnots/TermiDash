// ============================================================
// ABSEN PDTT VIEW — PEMETAAN SHIFT PETUGAS PENETAPAN (IMEI LIVE)
// Memetakan petugas PDTT per shift (DH / PG / SR) langsung dari
// TermiDash IMEI Live Database (DATA REKAM IMEI) via server-side
// endpoint absen_pdtt (Zero-OOM, boundary +-1 hari akurat).
// Output lengkap: No Urut, Nama Petugas, NIP, Matriks DH/PG/SR,
// Shift Hadir, Total Dokumen, Rekap Harian, Export PDF & Excel.
// ============================================================
import { fmtNum } from '../utils.js';
import {
  isInternalUnlocked,
  isImeiApiConfigured,
  getInternalUsername,
  setCachedImeiMeta,
  setInternalUnlocked,
  onInternalAuthChange,
  callImeiApi,
  renderAccessGate,
  wireAccessGate,
} from '../auth.js?v=20261228f';

const SHIFTS = ['DH', 'PG', 'SR'];
const MON_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const DAY_ID = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

const ROSTER_NOTE_TEXT =
  'Catatan Roster: PG 07:30-16:15, SR 15:30-00:15, DH 23:30-08:15. Dokumen pada jam irisan ' +
  '(07:30-08:15, 15:30-16:15, 23:30-00:15) dialokasikan seluruhnya ke shift non-irisan terbanyak ' +
  'untuk petugas pada transisi terkait. Tanggal rekap mengikuti tanggal mulai shift: DH pukul ' +
  '23:30-24:00 masuk tanggal berikutnya; SR pukul 00:00-00:15 masuk tanggal sebelumnya.';

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const parseIsoUtc = (iso) => {
  if (!iso || iso.length < 10) return null;
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};

const fmtShortDateId = (iso) => {
  if (!iso || iso.length < 10) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MON_ID[m - 1] || ''}`;
};

const fmtFullDateId = (iso) => {
  if (!iso || iso.length < 10) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MON_ID[m - 1] || ''} ${y}`;
};

const fmtDayNameId = (iso) => {
  const dt = parseIsoUtc(iso);
  return dt ? DAY_ID[dt.getUTCDay()] : '';
};

const fmtPeriodLabel = (from, to) => {
  if (!from && !to) return '—';
  if (from === to) return fmtFullDateId(from);
  return `${fmtFullDateId(from)} – ${fmtFullDateId(to)}`;
};

// ============================================================
// HTML TEMPLATE
// ============================================================

export const AbsenPdttView = () => {
  return `
    <div id="tab-pdtt" class="tab-panel">

      <!-- AUTH GATE (shared 1x session with Commodity, Cari Penumpang & Data IMEI) -->
      ${renderAccessGate({
        prefix: 'pdtt',
        title: 'Akses Terbatas — Absen PDTT (Shift Petugas)',
        desc: 'Halaman ini memetakan kehadiran dan jumlah penetapan Petugas Penetapan (PDTT) per shift (DH / PG / SR) dari TermiDash IMEI Live Database. Masuk dengan akun internal untuk melanjutkan.',
        buttonLabel: 'Buka Halaman Absen PDTT',
        ariaLabel: 'Autentikasi Akses Absen PDTT',
      })}

      <!-- PROTECTED WORKSPACE -->
      <div id="pdtt-workspace" hidden style="display:none;">

        <!-- TOP SESSION & EXPORT TOOLBAR -->
        <section class="section-box pdtt-toolbar-box" aria-label="Kontrol dan ekspor Absen PDTT">
          <div class="filters-top-row pdtt-toolbar-row">
            <div class="lookup-session-meta">
              <span id="pdtt-status-badge" class="live-badge">Menunggu dibuka…</span>
              <span class="lookup-user-pill">User: <strong id="pdtt-user-name">PabeanTerminal</strong></span>
              <span id="pdtt-period-pill" class="lookup-user-pill" hidden></span>
            </div>
            <div class="quick-export-group">
              <button type="button" class="btn btn-secondary btn-sm" id="pdtt-reload-btn">Muat Ulang</button>
              <button type="button" class="btn btn-secondary btn-sm" id="pdtt-export-xlsx" disabled>Export Excel</button>
              <button type="button" class="btn btn-navy btn-sm" id="pdtt-export-pdf" disabled>Export PDF</button>
              <button type="button" class="btn btn-ghost btn-sm" id="pdtt-logout-btn">Kunci Halaman</button>
            </div>
          </div>

          <p id="pdtt-feedback" class="imei-upload-feedback" role="status" aria-live="polite" hidden></p>
        </section>

        <!-- WEEKLY PRESETS & FILTER BAR -->
        <section class="filters-bar" aria-label="Filter periode laporan Absen PDTT">
          <div class="filters-top-row">
            <div class="preset-pills" id="pdtt-preset-pills">
              <button type="button" class="preset-pill active" data-ppreset="week">7 Hari Terakhir</button>
              <button type="button" class="preset-pill" data-ppreset="prev_week">Minggu Penuh (Sen–Min)</button>
              <button type="button" class="preset-pill" data-ppreset="14d">14 Hari</button>
              <button type="button" class="preset-pill" data-ppreset="month">Bulan Terakhir</button>
            </div>
            <label class="pdtt-sig-toggle">
              <input type="checkbox" id="pdtt-opt-sig" checked />
              <span>Blok Pengesahan PDF</span>
            </label>
          </div>

          <div class="filters-controls-row">
            <div class="filter-group">
              <label for="pdtt-date-from">DARI TANGGAL</label>
              <input type="date" id="pdtt-date-from" class="filter-input" />
            </div>
            <div class="filter-group">
              <label for="pdtt-date-to">SAMPAI TANGGAL</label>
              <input type="date" id="pdtt-date-to" class="filter-input" />
            </div>
            <div class="filter-group">
              <label for="pdtt-sort">URUTKAN PETUGAS</label>
              <select id="pdtt-sort" class="filter-input">
                <option value="name">Nama Petugas (A–Z)</option>
                <option value="nip">NIP (Ascending)</option>
                <option value="total">Total Dokumen (Tertinggi)</option>
                <option value="shifts">Jumlah Shift Hadir (Terbanyak)</option>
              </select>
            </div>
            <div class="filter-group filter-group-grow">
              <label for="pdtt-search">CARI NAMA / NIP PETUGAS</label>
              <input type="search" id="pdtt-search" class="filter-input" placeholder="Ketik nama atau NIP petugas…" autocomplete="off" />
            </div>
            <div class="filter-actions">
              <button type="button" class="btn btn-navy" id="pdtt-apply-btn">Terapkan</button>
              <button type="button" class="btn btn-ghost" id="pdtt-reset-btn">Reset</button>
            </div>
          </div>
        </section>

        <!-- LOADING CARD -->
        <div id="pdtt-loading" class="section-box pdtt-loading-box" hidden style="display:none;" role="status" aria-live="polite">
          <div class="loading-ring" aria-hidden="true"></div>
          <p id="pdtt-loading-title" class="pdtt-loading-title">Memetakan Absen &amp; Shift PDTT…</p>
          <p id="pdtt-loading-sub" class="pdtt-loading-sub">Menghitung jadwal DH / PG / SR langsung dari TermiDash IMEI Live Database.</p>
        </div>

        <!-- EMPTY / ERROR STATE -->
        <div id="pdtt-empty" class="section-box pdtt-empty-box" hidden style="display:none;">
          <p id="pdtt-empty-title" class="empty-title">Belum Ada Data Shift PDTT</p>
          <p id="pdtt-empty-sub" class="empty-sub">Pilih rentang tanggal lain atau unggah data IMEI terbaru pada tab Data IMEI.</p>
        </div>

        <!-- MAIN REPORT CONTENT -->
        <div id="pdtt-content" hidden style="display:none;">

          <!-- 4 EXECUTIVE KPI CARDS -->
          <div class="kpi-grid pdtt-kpi-grid">
            <article class="kpi-card primary">
              <span class="kpi-label">Petugas PDTT Aktif</span>
              <span class="kpi-value" id="pdtt-kpi-officers">—</span>
              <span class="kpi-sub" id="pdtt-kpi-officers-sub">—</span>
            </article>
            <article class="kpi-card">
              <span class="kpi-label">Total Shift Terisi</span>
              <span class="kpi-value" id="pdtt-kpi-shifts">—</span>
              <span class="kpi-sub" id="pdtt-kpi-shifts-sub">—</span>
            </article>
            <article class="kpi-card">
              <span class="kpi-label">Total Dokumen Rekam</span>
              <span class="kpi-value" id="pdtt-kpi-docs">—</span>
              <span class="kpi-sub" id="pdtt-kpi-docs-sub">—</span>
            </article>
            <article class="kpi-card">
              <span class="kpi-label">Distribusi Beban Shift</span>
              <span class="kpi-value" id="pdtt-kpi-dist">—</span>
              <span class="kpi-sub" id="pdtt-kpi-dist-sub">—</span>
            </article>
          </div>

          <!-- PRIMARY SHIFT MATRIX TABLE -->
          <section class="section-box pdtt-matrix-section" aria-label="Matriks Kehadiran dan Shift PDTT">
            <div class="section-header-row">
              <div>
                <h2 class="section-title">Matriks Absensi &amp; Shift Petugas Penetapan (PDTT)</h2>
                <p id="pdtt-matrix-sub" class="section-subtitle">—</p>
              </div>
              <div class="pdtt-legend" aria-label="Legenda kode shift">
                <span class="pdtt-shift-chip pdtt-chip-dh">DH · 23:30–08:15</span>
                <span class="pdtt-shift-chip pdtt-chip-pg">PG · 07:30–16:15</span>
                <span class="pdtt-shift-chip pdtt-chip-sr">SR · 15:30–00:15</span>
              </div>
            </div>

            <div class="pdtt-matrix-scroll" id="pdtt-matrix-scroll">
              <table class="pdtt-matrix-table" id="pdtt-matrix-table">
                <thead id="pdtt-matrix-thead"></thead>
                <tbody id="pdtt-matrix-tbody"></tbody>
                <tfoot id="pdtt-matrix-tfoot"></tfoot>
              </table>
            </div>

            <p class="pdtt-roster-note">${ROSTER_NOTE_TEXT}</p>
          </section>

          <!-- DAILY SHIFT SUMMARY TABLE (Desktop table + Mobile stacked cards) -->
          <section class="section-box" aria-label="Rekap Harian per Shift">
            <div class="section-header-row">
              <div>
                <h2 class="section-title">Rekap Harian per Shift</h2>
                <p class="section-subtitle">Ringkasan jumlah dokumen rekam dan petugas aktif per hari pada masing-masing shift.</p>
              </div>
            </div>
            <div class="pdtt-daily-scroll">
              <table class="pdtt-daily-table">
                <thead>
                  <tr>
                    <th class="pdtt-d-no">No</th>
                    <th>Tanggal</th>
                    <th>Hari</th>
                    <th class="num pdtt-sh-dh">DH (Dok / Org)</th>
                    <th class="num pdtt-sh-pg">PG (Dok / Org)</th>
                    <th class="num pdtt-sh-sr">SR (Dok / Org)</th>
                    <th class="num">Petugas Aktif</th>
                    <th class="num">Total Dok</th>
                  </tr>
                </thead>
                <tbody id="pdtt-daily-tbody"></tbody>
                <tfoot id="pdtt-daily-tfoot"></tfoot>
              </table>
            </div>
            <div id="pdtt-daily-cards" class="pdtt-daily-cards" aria-label="Ringkasan harian per shift (tampilan mobile)"></div>
          </section>

        </div>
      </div>
    </div>
  `;
};

// ============================================================
// CONTROLLER STATE
// ============================================================

const pdttState = {
  initialized: false,
  loading: false,
  preset: 'week',
  dateFrom: '',
  dateTo: '',
  sort: 'name',
  search: '',
  data: null, // last server response from absen_pdtt
  viewOfficers: [], // filtered + sorted + re-numbered officers
  hasLoadedOnce: false,
};

const setElVisible = (el, visible, displayStyle = '') => {
  if (!el) return;
  el.hidden = !visible;
  el.style.display = visible ? displayStyle : 'none';
};

const setStatusBadge = (text, cls = '') => {
  const el = document.getElementById('pdtt-status-badge');
  if (!el) return;
  el.textContent = text;
  el.className = 'live-badge' + (cls ? ' ' + cls : '');
};

const setFeedback = (msg, isError = false) => {
  const el = document.getElementById('pdtt-feedback');
  if (!el) return;
  if (!msg) {
    el.hidden = true;
    el.textContent = '';
    el.className = 'imei-upload-feedback';
    return;
  }
  el.hidden = false;
  el.textContent = msg;
  el.className = 'imei-upload-feedback' + (isError ? ' err' : ' ok');
};

const setLoadingUI = (visible, title = '', sub = '') => {
  const box = document.getElementById('pdtt-loading');
  setElVisible(box, visible, 'flex');
  if (title) {
    const t = document.getElementById('pdtt-loading-title');
    if (t) t.textContent = title;
  }
  if (sub) {
    const s = document.getElementById('pdtt-loading-sub');
    if (s) s.textContent = sub;
  }
  if (visible) {
    setElVisible(document.getElementById('pdtt-content'), false);
    setElVisible(document.getElementById('pdtt-empty'), false);
  }
};

const setEmptyUI = (visible, title = '', sub = '') => {
  const box = document.getElementById('pdtt-empty');
  setElVisible(box, visible, 'block');
  if (title) {
    const t = document.getElementById('pdtt-empty-title');
    if (t) t.textContent = title;
  }
  if (sub) {
    const s = document.getElementById('pdtt-empty-sub');
    if (s) s.textContent = sub;
  }
  if (visible) {
    setElVisible(document.getElementById('pdtt-content'), false);
  }
};

const setExportButtonsEnabled = (enabled) => {
  const bX = document.getElementById('pdtt-export-xlsx');
  const bP = document.getElementById('pdtt-export-pdf');
  if (bX) bX.disabled = !enabled;
  if (bP) bP.disabled = !enabled;
};

const syncPresetPills = () => {
  document.querySelectorAll('#pdtt-preset-pills .preset-pill').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.ppreset === pdttState.preset);
  });
};

const getSortedFilteredOfficers = () => {
  const raw = pdttState.data?.officers || [];
  const q = pdttState.search.trim().toLowerCase();
  const filtered = q
    ? raw.filter(o =>
        String(o.name || '').toLowerCase().includes(q) ||
        String(o.nip || '').toLowerCase().includes(q)
      )
    : raw.slice();

  const sortMode = pdttState.sort || 'name';
  filtered.sort((a, b) => {
    if (sortMode === 'nip') {
      return String(a.nip || '').localeCompare(String(b.nip || ''));
    }
    if (sortMode === 'total') {
      return (b.totalDocs - a.totalDocs) || (b.shiftCount - a.shiftCount) || String(a.name || '').localeCompare(String(b.name || ''));
    }
    if (sortMode === 'shifts') {
      return (b.shiftCount - a.shiftCount) || (b.totalDocs - a.totalDocs) || String(a.name || '').localeCompare(String(b.name || ''));
    }
    const na = (a.name && a.name !== '-') ? a.name : `ZZZ_${a.nip}`;
    const nb = (b.name && b.name !== '-') ? b.name : `ZZZ_${b.nip}`;
    return na.localeCompare(nb) || String(a.nip || '').localeCompare(String(b.nip || ''));
  });

  return filtered.map((o, idx) => ({ ...o, no: idx + 1 }));
};

// ============================================================
// RENDERING
// ============================================================

const renderPdttReport = () => {
  const resp = pdttState.data;
  if (!resp || resp.empty || !Array.isArray(resp.dates) || resp.dates.length === 0 || !Array.isArray(resp.officers) || resp.officers.length === 0) {
    setExportButtonsEnabled(false);
    const periodHint = resp?.range?.from && resp?.range?.to
      ? ` pada periode ${fmtPeriodLabel(resp.range.from, resp.range.to)}`
      : '';
    setEmptyUI(
      true,
      'Belum Ada Data Shift pada Periode Ini',
      `Tidak ditemukan catatan waktu rekam petugas${periodHint}. Coba pilih rentang tanggal lain atau klik Muat Ulang.`
    );
    return;
  }

  const dates = resp.dates;
  const officers = getSortedFilteredOfficers();
  pdttState.viewOfficers = officers;

  setEmptyUI(false);
  setElVisible(document.getElementById('pdtt-content'), true, 'block');
  setExportButtonsEnabled(officers.length > 0);

  // Period pill
  const periodPill = document.getElementById('pdtt-period-pill');
  if (periodPill) {
    periodPill.hidden = false;
    periodPill.textContent = `${fmtPeriodLabel(resp.range?.from, resp.range?.to)} (${dates.length} hari)`;
  }

  // Recompute displayed KPIs from active filtered officers so search stays 100% consistent
  let totalDocs = 0, totalShifts = 0;
  let dhDocs = 0, pgDocs = 0, srDocs = 0;
  let dhShifts = 0, pgShifts = 0, srShifts = 0;
  const colTotals = dates.map(() => [0, 0, 0]);

  officers.forEach(o => {
    totalDocs += o.totalDocs || 0;
    totalShifts += o.shiftCount || 0;
    dhDocs += o.dhDocs || 0;
    pgDocs += o.pgDocs || 0;
    srDocs += o.srDocs || 0;
    dhShifts += o.dhShifts || 0;
    pgShifts += o.pgShifts || 0;
    srShifts += o.srShifts || 0;
    dates.forEach((dk, di) => {
      const triple = o.days?.[dk];
      if (triple) {
        colTotals[di][0] += triple[0] || 0;
        colTotals[di][1] += triple[1] || 0;
        colTotals[di][2] += triple[2] || 0;
      }
    });
  });

  const avgPerShift = totalShifts > 0 ? Math.round(totalDocs / totalShifts) : 0;
  const pct = (v) => (totalDocs > 0 ? Math.round((v / totalDocs) * 100) : 0);

  const setText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  setText('pdtt-kpi-officers', fmtNum(officers.length));
  setText('pdtt-kpi-officers-sub', pdttState.search.trim()
    ? `Dari ${fmtNum(resp.officers.length)} petugas aktif periode ini`
    : `Periode ${dates.length} hari (${fmtPeriodLabel(resp.range?.from, resp.range?.to)})`);

  setText('pdtt-kpi-shifts', fmtNum(totalShifts));
  setText('pdtt-kpi-shifts-sub', `DH: ${fmtNum(dhShifts)} · PG: ${fmtNum(pgShifts)} · SR: ${fmtNum(srShifts)} shift`);

  setText('pdtt-kpi-docs', fmtNum(totalDocs));
  setText('pdtt-kpi-docs-sub', `Rata-rata ${fmtNum(avgPerShift)} dokumen / shift`);

  setText('pdtt-kpi-dist', `PG ${pct(pgDocs)}% · SR ${pct(srDocs)}%`);
  setText('pdtt-kpi-dist-sub', `DH ${pct(dhDocs)}% (${fmtNum(dhDocs)}) · PG (${fmtNum(pgDocs)}) · SR (${fmtNum(srDocs)})`);

  // Subtitle
  const skippedNote = resp.summary?.skippedRows > 0
    ? ` · ${fmtNum(resp.summary.skippedRows)} baris dilewati (NIP/waktu kosong)`
    : '';
  setText(
    'pdtt-matrix-sub',
    `Periode ${fmtPeriodLabel(resp.range?.from, resp.range?.to)} · ${fmtNum(officers.length)} petugas PDTT · ${fmtNum(totalDocs)} dokumen${skippedNote}`
  );

  // Render 2-row matrix header
  const thead = document.getElementById('pdtt-matrix-thead');
  const tbody = document.getElementById('pdtt-matrix-tbody');
  const tfoot = document.getElementById('pdtt-matrix-tfoot');

  if (thead) {
    const dateHeaders = dates.map(d =>
      `<th colspan="3" class="pdtt-day-head"><span class="pdtt-day-dow">${esc(fmtDayNameId(d))}</span><span class="pdtt-day-num">${esc(fmtShortDateId(d))}</span></th>`
    ).join('');
    const shiftHeaders = dates.map(() =>
      `<th class="pdtt-sh-head pdtt-sh-dh pdtt-day-start">DH</th><th class="pdtt-sh-head pdtt-sh-pg">PG</th><th class="pdtt-sh-head pdtt-sh-sr">SR</th>`
    ).join('');

    thead.innerHTML = `
      <tr>
        <th rowspan="2" class="pdtt-col-no">No</th>
        <th rowspan="2" class="pdtt-col-name">Nama Petugas</th>
        <th rowspan="2" class="pdtt-col-nip">NIP</th>
        ${dateHeaders}
        <th rowspan="2" class="pdtt-col-sum pdtt-day-start">Shift</th>
        <th rowspan="2" class="pdtt-col-sum">Total</th>
        <th rowspan="2" class="pdtt-col-note">Absensi</th>
      </tr>
      <tr>${shiftHeaders}</tr>
    `;
  }

  if (tbody) {
    if (officers.length === 0) {
      const colSpan = 6 + dates.length * 3;
      tbody.innerHTML = `<tr><td colspan="${colSpan}" class="pdtt-empty-row">Tidak ada petugas cocok dengan kata kunci "${esc(pdttState.search)}".</td></tr>`;
    } else {
      tbody.innerHTML = officers.map(o => {
        const shiftTitle = `DH: ${o.dhShifts} shift (${fmtNum(o.dhDocs)} dok) · PG: ${o.pgShifts} shift (${fmtNum(o.pgDocs)} dok) · SR: ${o.srShifts} shift (${fmtNum(o.srDocs)} dok)`;
        const dayCells = dates.map(d => {
          const triple = o.days?.[d] || [0, 0, 0];
          return [0, 1, 2].map(j => {
            const v = triple[j] || 0;
            const clsStart = j === 0 ? ' pdtt-day-start' : '';
            const shCls = j === 0 ? 'dh' : (j === 1 ? 'pg' : 'sr');
            if (v > 0) {
              return `<td class="pdtt-cell${clsStart}"><span class="pdtt-val pdtt-val-${shCls}">${fmtNum(v)}</span></td>`;
            }
            return `<td class="pdtt-cell pdtt-cell-zero${clsStart}">·</td>`;
          }).join('');
        }).join('');

        return `
          <tr>
            <td class="pdtt-col-no num">${o.no}</td>
            <td class="pdtt-col-name">${esc(o.name)}</td>
            <td class="pdtt-col-nip mono">${esc(o.nip)}</td>
            ${dayCells}
            <td class="pdtt-col-sum pdtt-day-start num" title="${esc(shiftTitle)}"><span class="pdtt-shift-count">${o.shiftCount}</span></td>
            <td class="pdtt-col-sum num strong">${fmtNum(o.totalDocs)}</td>
            <td class="pdtt-col-note"><span class="pdtt-absen-pill">Hadir</span></td>
          </tr>
        `;
      }).join('');
    }
  }

  if (tfoot) {
    const footCells = colTotals.map(triple =>
      triple.map((v, j) => `<td class="pdtt-cell num${j === 0 ? ' pdtt-day-start' : ''}">${v > 0 ? fmtNum(v) : '0'}</td>`).join('')
    ).join('');
    tfoot.innerHTML = `
      <tr>
        <td colspan="3" class="pdtt-foot-label">Grand Total (${fmtNum(officers.length)} Petugas)</td>
        ${footCells}
        <td class="pdtt-col-sum pdtt-day-start num">${fmtNum(totalShifts)}</td>
        <td class="pdtt-col-sum num">${fmtNum(totalDocs)}</td>
        <td class="pdtt-col-note">—</td>
      </tr>
    `;
  }

  // Render daily summary table (desktop) + compact stacked cards (mobile)
  const dailyTbody = document.getElementById('pdtt-daily-tbody');
  const dailyTfoot = document.getElementById('pdtt-daily-tfoot');
  const dailyCards = document.getElementById('pdtt-daily-cards');
  const dailyRows = resp.dailyTotals || [];

  const totDh = dailyRows.reduce((s, d) => s + (d.dh || 0), 0);
  const totPg = dailyRows.reduce((s, d) => s + (d.pg || 0), 0);
  const totSr = dailyRows.reduce((s, d) => s + (d.sr || 0), 0);
  const totAll = dailyRows.reduce((s, d) => s + (d.total || 0), 0);
  const uniqOfficers = resp.officers?.length || 0;

  if (dailyTbody) {
    dailyTbody.innerHTML = dailyRows.map((d, idx) => `
      <tr>
        <td class="pdtt-d-no">${idx + 1}</td>
        <td class="mono">${esc(fmtFullDateId(d.date))}</td>
        <td>${esc(fmtDayNameId(d.date))}</td>
        <td class="num">${fmtNum(d.dh)} <span class="pdtt-org-muted">/ ${fmtNum(d.dhOfficers || 0)} org</span></td>
        <td class="num">${fmtNum(d.pg)} <span class="pdtt-org-muted">/ ${fmtNum(d.pgOfficers || 0)} org</span></td>
        <td class="num">${fmtNum(d.sr)} <span class="pdtt-org-muted">/ ${fmtNum(d.srOfficers || 0)} org</span></td>
        <td class="num">${fmtNum(d.activeOfficers || 0)}</td>
        <td class="num strong">${fmtNum(d.total)}</td>
      </tr>
    `).join('');
  }

  if (dailyTfoot) {
    dailyTfoot.innerHTML = `
      <tr class="pdtt-daily-foot">
        <td colspan="3">Grand Total (${dates.length} Hari)</td>
        <td class="num">${fmtNum(totDh)}</td>
        <td class="num">${fmtNum(totPg)}</td>
        <td class="num">${fmtNum(totSr)}</td>
        <td class="num">${fmtNum(uniqOfficers)} unik</td>
        <td class="num">${fmtNum(totAll)}</td>
      </tr>
    `;
  }

  if (dailyCards) {
    const cardsHtml = dailyRows.map((d) => `
      <article class="pdtt-daily-card">
        <div class="pdtt-daily-card-head">
          <div class="pdtt-daily-card-date">
            <span class="pdtt-daily-card-day">${esc(fmtDayNameId(d.date))}</span>
            <span class="pdtt-daily-card-dt">${esc(fmtFullDateId(d.date))}</span>
          </div>
          <div class="pdtt-daily-card-tot">
            <span class="pdtt-daily-card-tot-val">${fmtNum(d.total)} dok</span>
            <span class="pdtt-daily-card-tot-sub">${fmtNum(d.activeOfficers || 0)} petugas aktif</span>
          </div>
        </div>
        <div class="pdtt-daily-card-shifts">
          <div class="pdtt-daily-sh-box pdtt-daily-sh-dh">
            <span class="pdtt-daily-sh-lbl">DH</span>
            <span class="pdtt-daily-sh-val">${fmtNum(d.dh)}</span>
            <span class="pdtt-daily-sh-org">${fmtNum(d.dhOfficers || 0)} org</span>
          </div>
          <div class="pdtt-daily-sh-box pdtt-daily-sh-pg">
            <span class="pdtt-daily-sh-lbl">PG</span>
            <span class="pdtt-daily-sh-val">${fmtNum(d.pg)}</span>
            <span class="pdtt-daily-sh-org">${fmtNum(d.pgOfficers || 0)} org</span>
          </div>
          <div class="pdtt-daily-sh-box pdtt-daily-sh-sr">
            <span class="pdtt-daily-sh-lbl">SR</span>
            <span class="pdtt-daily-sh-val">${fmtNum(d.sr)}</span>
            <span class="pdtt-daily-sh-org">${fmtNum(d.srOfficers || 0)} org</span>
          </div>
        </div>
      </article>
    `).join('');

    const totalCardHtml = `
      <article class="pdtt-daily-card pdtt-daily-card-total">
        <div class="pdtt-daily-card-head">
          <div class="pdtt-daily-card-date">
            <span class="pdtt-daily-card-dt">Grand Total (${dates.length} Hari)</span>
          </div>
          <div class="pdtt-daily-card-tot">
            <span class="pdtt-daily-card-tot-val">${fmtNum(totAll)} dok</span>
            <span class="pdtt-daily-card-tot-sub">${fmtNum(uniqOfficers)} petugas unik</span>
          </div>
        </div>
        <div class="pdtt-daily-card-shifts">
          <div class="pdtt-daily-sh-box pdtt-daily-sh-dh">
            <span class="pdtt-daily-sh-lbl">TOTAL DH</span>
            <span class="pdtt-daily-sh-val">${fmtNum(totDh)}</span>
          </div>
          <div class="pdtt-daily-sh-box pdtt-daily-sh-pg">
            <span class="pdtt-daily-sh-lbl">TOTAL PG</span>
            <span class="pdtt-daily-sh-val">${fmtNum(totPg)}</span>
          </div>
          <div class="pdtt-daily-sh-box pdtt-daily-sh-sr">
            <span class="pdtt-daily-sh-lbl">TOTAL SR</span>
            <span class="pdtt-daily-sh-val">${fmtNum(totSr)}</span>
          </div>
        </div>
      </article>
    `;

    dailyCards.innerHTML = cardsHtml + totalCardHtml;
  }
};

// ============================================================
// SERVER DATA LOADING
// ============================================================

const fetchAbsenPdtt = async (forceRefresh = false) => {
  if (!isInternalUnlocked()) return;
  if (!isImeiApiConfigured()) {
    setStatusBadge('API Belum Siap', 'err');
    setEmptyUI(true, 'IMEI Private API Belum Dikonfigurasi', 'Pastikan IMEI_API_URL sudah diisi pada js/auth.js.');
    return;
  }
  if (pdttState.loading && !forceRefresh) return;

  pdttState.loading = true;
  setFeedback('');
  setStatusBadge('Memuat Shift…', '');
  setExportButtonsEnabled(false);
  setLoadingUI(
    true,
    'Memetakan Absen & Shift PDTT…',
    'Menarik catatan waktu rekam petugas dari TermiDash IMEI Live Database…'
  );

  try {
    const payload = {
      preset: pdttState.preset,
      dateFrom: pdttState.preset === 'custom' ? pdttState.dateFrom : '',
      dateTo: pdttState.preset === 'custom' ? pdttState.dateTo : '',
    };
    const resp = await callImeiApi('absen_pdtt', payload);
    pdttState.data = resp;
    pdttState.hasLoadedOnce = true;

    if (resp.meta) setCachedImeiMeta(resp.meta);

    // Sync date pickers with resolved range
    if (resp.range?.from) {
      pdttState.dateFrom = resp.range.from;
      const fromEl = document.getElementById('pdtt-date-from');
      if (fromEl) fromEl.value = resp.range.from;
    }
    if (resp.range?.to) {
      pdttState.dateTo = resp.range.to;
      const toEl = document.getElementById('pdtt-date-to');
      if (toEl) toEl.value = resp.range.to;
    }

    setLoadingUI(false);
    setStatusBadge('LIVE IMEI', 'ok');
    renderPdttReport();
  } catch (err) {
    setLoadingUI(false);
    if (err?.code === 'BAD_ACTION') {
      setStatusBadge('Perlu Update API', 'err');
      setEmptyUI(
        true,
        'Endpoint Absen PDTT Belum Aktif di Apps Script',
        'Deployment Apps Script IMEI saat ini belum memiliki aksi absen_pdtt. Salin versi terbaru apps-script-imei/ImeiApiProxy.gs ke Apps Script lalu klik Deploy → Manage deployments → Edit → New version → Deploy.'
      );
    } else if (err?.code !== 'UNAUTHORIZED') {
      setStatusBadge('Gagal Muat', 'err');
      setEmptyUI(true, 'Gagal Memuat Absen PDTT', err?.message || 'Terjadi kesalahan saat mengambil data dari IMEI Live Database.');
    }
  } finally {
    pdttState.loading = false;
  }
};

// ============================================================
// EXPORT EXCEL (.XLSX) — Multi-Sheet with Merged Date Headers
// ============================================================

const exportPdttExcel = () => {
  if (typeof window.XLSX === 'undefined') {
    setFeedback('Library SheetJS (XLSX) belum tersedia. Pastikan koneksi internet aktif.', true);
    return;
  }
  const resp = pdttState.data;
  const officers = pdttState.viewOfficers || [];
  if (!resp || !resp.dates?.length || officers.length === 0) {
    setFeedback('Tidak ada data shift untuk diekspor ke Excel.', true);
    return;
  }

  const XLSX = window.XLSX;
  const dates = resp.dates;
  const from = resp.range?.from || dates[0];
  const to = resp.range?.to || dates[dates.length - 1];
  const periodText = fmtPeriodLabel(from, to);

  const totalShifts = officers.reduce((s, o) => s + (o.shiftCount || 0), 0);
  const totalDocs = officers.reduce((s, o) => s + (o.totalDocs || 0), 0);

  // Sheet 1: Absen_PDTT (2-row merged header + No + Nama + NIP + [DH/PG/SR]*D + Shift + Total + Absensi)
  const aoa = [];
  const totalCols = 3 + dates.length * 3 + 3; // No, Nama, NIP + 3*D + Shift, Total, Absensi

  aoa.push(['REKAP ABSENSI & PEMETAAN SHIFT PETUGAS PENETAPAN (PDTT)']);
  aoa.push(['KPU Bea dan Cukai Tipe C Soekarno-Hatta — Sumber: TermiDash IMEI Live Database (DATA REKAM IMEI)']);
  aoa.push([`Periode: ${periodText} (${dates.length} hari) | Petugas Aktif: ${officers.length} | Total Shift: ${totalShifts} | Total Dokumen: ${totalDocs}`]);
  aoa.push([]);

  // Row 5 (idx 4): Group Headers
  const hdrRow1 = ['No', 'Nama Petugas', 'NIP'];
  dates.forEach(d => {
    hdrRow1.push(`${fmtDayNameId(d)}, ${fmtShortDateId(d)}`, '', '');
  });
  hdrRow1.push('Shift', 'Total', 'Absensi');
  aoa.push(hdrRow1);

  // Row 6 (idx 5): Shift Subheaders
  const hdrRow2 = ['', '', ''];
  dates.forEach(() => {
    hdrRow2.push('DH', 'PG', 'SR');
  });
  hdrRow2.push('', '', '');
  aoa.push(hdrRow2);

  // Officer rows
  const colSums = dates.map(() => [0, 0, 0]);
  officers.forEach(o => {
    const row = [o.no, o.name || '-', String(o.nip || '')];
    dates.forEach((d, di) => {
      const triple = o.days?.[d] || [0, 0, 0];
      for (let j = 0; j < 3; j++) {
        const v = triple[j] || 0;
        colSums[di][j] += v;
        row.push(v > 0 ? v : '');
      }
    });
    row.push(o.shiftCount || 0, o.totalDocs || 0, '');
    aoa.push(row);
  });

  // Grand Total row
  const totRow = ['', `GRAND TOTAL (${officers.length} Petugas)`, ''];
  colSums.forEach(triple => {
    totRow.push(triple[0], triple[1], triple[2]);
  });
  totRow.push(totalShifts, totalDocs, '');
  aoa.push(totRow);

  aoa.push([]);
  aoa.push([ROSTER_NOTE_TEXT]);

  const ws = XLSX.utils.aoa_to_sheet(aoa);

  // Force 18-digit NIP column (col index 2, rows idx 6 .. 6 + officers.length - 1) to explicit string cell
  for (let r = 6; r < 6 + officers.length; r++) {
    const addr = XLSX.utils.encode_cell({ r, c: 2 });
    if (ws[addr]) {
      ws[addr].t = 's';
      ws[addr].v = String(officers[r - 6].nip || '');
      ws[addr].z = '@';
    }
  }

  // Merged headers & title rows
  const merges = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: totalCols - 1 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: totalCols - 1 } },
    { s: { r: 2, c: 0 }, e: { r: 2, c: totalCols - 1 } },
    { s: { r: 4, c: 0 }, e: { r: 5, c: 0 } }, // No
    { s: { r: 4, c: 1 }, e: { r: 5, c: 1 } }, // Nama
    { s: { r: 4, c: 2 }, e: { r: 5, c: 2 } }, // NIP
    { s: { r: 4, c: 3 + dates.length * 3 }, e: { r: 5, c: 3 + dates.length * 3 } }, // Shift
    { s: { r: 4, c: 4 + dates.length * 3 }, e: { r: 5, c: 4 + dates.length * 3 } }, // Total
    { s: { r: 4, c: 5 + dates.length * 3 }, e: { r: 5, c: 5 + dates.length * 3 } }, // Absensi
    { s: { r: 6 + officers.length, c: 0 }, e: { r: 6 + officers.length, c: 2 } }, // Grand Total label
    { s: { r: 8 + officers.length, c: 0 }, e: { r: 8 + officers.length, c: totalCols - 1 } }, // Roster note
  ];
  dates.forEach((_, di) => {
    const cStart = 3 + di * 3;
    merges.push({ s: { r: 4, c: cStart }, e: { r: 4, c: cStart + 2 } });
  });
  ws['!merges'] = merges;

  // Column widths
  const cols = [{ wch: 5 }, { wch: 28 }, { wch: 21 }];
  dates.forEach(() => {
    cols.push({ wch: 5.5 }, { wch: 5.5 }, { wch: 5.5 });
  });
  cols.push({ wch: 8 }, { wch: 9 }, { wch: 18 });
  ws['!cols'] = cols;

  // Sheet 2: Rekap_Harian
  const dailyAoa = [
    ['REKAP HARIAN SHIFT PETUGAS PENETAPAN (PDTT)'],
    [`Periode: ${periodText}`],
    [],
    ['No', 'Tanggal', 'Hari', 'DH (Dok)', 'DH (Petugas)', 'PG (Dok)', 'PG (Petugas)', 'SR (Dok)', 'SR (Petugas)', 'Petugas Aktif', 'Total Dokumen'],
  ];
  const dailyRows = resp.dailyTotals || [];
  let sumDh = 0, sumPg = 0, sumSr = 0, sumAll = 0;
  dailyRows.forEach((d, idx) => {
    sumDh += d.dh || 0;
    sumPg += d.pg || 0;
    sumSr += d.sr || 0;
    sumAll += d.total || 0;
    dailyAoa.push([
      idx + 1,
      fmtFullDateId(d.date),
      fmtDayNameId(d.date),
      d.dh || 0,
      d.dhOfficers || 0,
      d.pg || 0,
      d.pgOfficers || 0,
      d.sr || 0,
      d.srOfficers || 0,
      d.activeOfficers || 0,
      d.total || 0,
    ]);
  });
  dailyAoa.push(['', 'GRAND TOTAL', `${dates.length} hari`, sumDh, '', sumPg, '', sumSr, '', resp.officers?.length || 0, sumAll]);

  const wsDaily = XLSX.utils.aoa_to_sheet(dailyAoa);
  wsDaily['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 10 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 10 } },
  ];
  wsDaily['!cols'] = [
    { wch: 5 }, { wch: 15 }, { wch: 8 },
    { wch: 11 }, { wch: 13 }, { wch: 11 }, { wch: 13 },
    { wch: 11 }, { wch: 13 }, { wch: 14 }, { wch: 15 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Absen_PDTT');
  XLSX.utils.book_append_sheet(wb, wsDaily, 'Rekap_Harian');

  const outName = `TermiDash_Absen_PDTT_${from}_sd_${to}.xlsx`;
  XLSX.writeFile(wb, outName);
  setFeedback(`Berhasil mengunduh Excel: ${outName}`);
};

// ============================================================
// EXPORT PDF — Executive Landscape A4 Report (jsPDF + AutoTable)
// ============================================================

const exportPdttPdf = () => {
  if (!window.jspdf?.jsPDF) {
    setFeedback('Library jsPDF belum tersedia. Pastikan koneksi internet aktif.', true);
    return;
  }
  const resp = pdttState.data;
  const officers = pdttState.viewOfficers || [];
  if (!resp || !resp.dates?.length || officers.length === 0) {
    setFeedback('Tidak ada data shift untuk diekspor ke PDF.', true);
    return;
  }

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 11;

  const NAVY = [15, 41, 66];
  const GOLD = [196, 134, 23];
  const SLATE = [71, 85, 105];
  const LIGHT_BG = [245, 247, 250];
  const BORDER = [214, 221, 230];
  const DH_BG = [238, 242, 255];
  const PG_BG = [254, 243, 199];
  const SR_BG = [209, 250, 229];

  const dates = resp.dates;
  const from = resp.range?.from || dates[0];
  const to = resp.range?.to || dates[dates.length - 1];
  const periodText = fmtPeriodLabel(from, to);
  const printedAt = new Date().toLocaleString('id-ID', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });

  const totalShifts = officers.reduce((s, o) => s + (o.shiftCount || 0), 0);
  const totalDocs = officers.reduce((s, o) => s + (o.totalDocs || 0), 0);
  const dhDocs = officers.reduce((s, o) => s + (o.dhDocs || 0), 0);
  const pgDocs = officers.reduce((s, o) => s + (o.pgDocs || 0), 0);
  const srDocs = officers.reduce((s, o) => s + (o.srDocs || 0), 0);
  const dhShifts = officers.reduce((s, o) => s + (o.dhShifts || 0), 0);
  const pgShifts = officers.reduce((s, o) => s + (o.pgShifts || 0), 0);
  const srShifts = officers.reduce((s, o) => s + (o.srShifts || 0), 0);

  // Header Banner
  doc.setFillColor(...NAVY);
  doc.rect(0, 0, pageW, 25, 'F');
  doc.setFillColor(...GOLD);
  doc.rect(0, 25, pageW, 1.5, 'F');

  doc.setTextColor(218, 227, 238);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.text('KEMENTERIAN KEUANGAN REPUBLIK INDONESIA · DIREKTORAT JENDERAL BEA DAN CUKAI', margin, 7.5);

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(13.5);
  doc.text('LAPORAN ABSENSI & PEMETAAN SHIFT PETUGAS PENETAPAN (PDTT)', margin, 14.5);

  doc.setTextColor(218, 227, 238);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.text(`KPU Bea dan Cukai Tipe C Soekarno-Hatta · Periode: ${periodText} (${dates.length} hari) · Sumber: TermiDash IMEI Live`, margin, 21);
  doc.text(`Dicetak: ${printedAt} WIB`, pageW - margin, 21, { align: 'right' });

  // 4 KPI Summary Boxes
  let y = 30.5;
  const kpiGap = 3.5;
  const kpiW = (pageW - margin * 2 - kpiGap * 3) / 4;
  const kpiH = 14.5;
  const kpis = [
    { label: 'PETUGAS PDTT AKTIF', val: `${fmtNum(officers.length)} Petugas`, sub: `${dates.length} hari kalender` },
    { label: 'TOTAL SHIFT TERISI', val: `${fmtNum(totalShifts)} Shift`, sub: `DH ${dhShifts} · PG ${pgShifts} · SR ${srShifts}` },
    { label: 'TOTAL DOKUMEN REKAM', val: `${fmtNum(totalDocs)} Dok`, sub: `Rata-rata ${fmtNum(totalShifts ? Math.round(totalDocs / totalShifts) : 0)} dok / shift` },
    { label: 'SEBARAN SHIFT (DOK)', val: `PG ${fmtNum(pgDocs)} · SR ${fmtNum(srDocs)}`, sub: `DH ${fmtNum(dhDocs)} dok` },
  ];
  kpis.forEach((k, idx) => {
    const x = margin + idx * (kpiW + kpiGap);
    doc.setFillColor(...LIGHT_BG);
    doc.setDrawColor(...BORDER);
    doc.setLineWidth(0.25);
    doc.roundedRect(x, y, kpiW, kpiH, 1.5, 1.5, 'FD');
    if (idx === 0) {
      doc.setFillColor(...NAVY);
      doc.rect(x, y, 1.4, kpiH, 'F');
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(...SLATE);
    doc.text(k.label, x + 3.2, y + 4.3);
    doc.setFontSize(10);
    doc.setTextColor(...NAVY);
    doc.text(k.val, x + 3.2, y + 9.4);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(...SLATE);
    doc.text(k.sub, x + 3.2, y + 13);
  });

  y += kpiH + 5;

  // Chunk dates into readable blocks (<= 8 days fits 1 single table; > 8 days chunks by 7 days)
  const chunkSize = dates.length <= 8 ? dates.length : 7;
  const dateChunks = [];
  for (let i = 0; i < dates.length; i += chunkSize) {
    dateChunks.push(dates.slice(i, i + chunkSize));
  }

  dateChunks.forEach((chunkDates, chunkIdx) => {
    if (chunkIdx > 0) {
      doc.addPage();
      y = 14;
    }

    if (dateChunks.length > 1) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(...NAVY);
      doc.text(
        `Matriks Shift PDTT — Bagian ${chunkIdx + 1}/${dateChunks.length} (${fmtPeriodLabel(chunkDates[0], chunkDates[chunkDates.length - 1])})`,
        margin,
        y
      );
      y += 3.5;
    }

    const headRow1 = [
      { content: 'No', rowSpan: 2, styles: { halign: 'center', valign: 'middle' } },
      { content: 'Nama Petugas', rowSpan: 2, styles: { halign: 'left', valign: 'middle' } },
      { content: 'NIP', rowSpan: 2, styles: { halign: 'center', valign: 'middle' } },
    ];
    chunkDates.forEach(d => {
      headRow1.push({
        content: `${fmtDayNameId(d)}, ${fmtShortDateId(d)}`,
        colSpan: 3,
        styles: { halign: 'center', valign: 'middle' },
      });
    });
    headRow1.push(
      { content: 'Shift', rowSpan: 2, styles: { halign: 'center', valign: 'middle' } },
      { content: 'Total', rowSpan: 2, styles: { halign: 'right', valign: 'middle' } },
      { content: 'Absensi', rowSpan: 2, styles: { halign: 'center', valign: 'middle' } }
    );

    const headRow2 = [];
    chunkDates.forEach(() => {
      headRow2.push(
        { content: 'DH', styles: { halign: 'center', fillColor: [30, 58, 95] } },
        { content: 'PG', styles: { halign: 'center', fillColor: [44, 74, 112] } },
        { content: 'SR', styles: { halign: 'center', fillColor: [24, 68, 88] } }
      );
    });

    const chunkColSums = chunkDates.map(() => [0, 0, 0]);
    let chunkTotShifts = 0;
    let chunkTotDocs = 0;

    const bodyRows = officers.map(o => {
      const row = [String(o.no), o.name || '-', String(o.nip || '')];
      let oChunkShifts = 0;
      let oChunkDocs = 0;
      chunkDates.forEach((d, di) => {
        const triple = o.days?.[d] || [0, 0, 0];
        for (let j = 0; j < 3; j++) {
          const v = triple[j] || 0;
          chunkColSums[di][j] += v;
          oChunkDocs += v;
          if (v > 0) oChunkShifts++;
          row.push(v > 0 ? String(v) : '');
        }
      });
      chunkTotShifts += oChunkShifts;
      chunkTotDocs += oChunkDocs;
      row.push(String(oChunkShifts), fmtNum(oChunkDocs), '');
      return row;
    });

    const footRow = [
      { content: `GRAND TOTAL (${officers.length} Petugas)`, colSpan: 3, styles: { halign: 'left', fontStyle: 'bold' } },
    ];
    chunkColSums.forEach(triple => {
      footRow.push(
        { content: String(triple[0]), styles: { halign: 'center', fontStyle: 'bold' } },
        { content: String(triple[1]), styles: { halign: 'center', fontStyle: 'bold' } },
        { content: String(triple[2]), styles: { halign: 'center', fontStyle: 'bold' } }
      );
    });
    footRow.push(
      { content: String(chunkTotShifts), styles: { halign: 'center', fontStyle: 'bold' } },
      { content: fmtNum(chunkTotDocs), styles: { halign: 'right', fontStyle: 'bold' } },
      { content: '', styles: { halign: 'center' } }
    );

    const usableW = pageW - margin * 2;
    const noW = 8;
    const nameW = 42;
    const nipW = 29;
    const shiftTotW = 10;
    const totalW = 13;
    const absenW = 20;
    const shiftColW = Math.max(6.2, (usableW - noW - nameW - nipW - shiftTotW - totalW - absenW) / (chunkDates.length * 3));

    const columnStyles = {
      0: { cellWidth: noW, halign: 'center' },
      1: { cellWidth: nameW, halign: 'left' },
      2: { cellWidth: nipW, halign: 'center', font: 'courier', fontSize: 6.4 },
    };
    const shiftStartIdx = 3;
    const shiftEndIdx = 3 + chunkDates.length * 3;
    for (let c = shiftStartIdx; c < shiftEndIdx; c++) {
      columnStyles[c] = { cellWidth: shiftColW, halign: 'center' };
    }
    columnStyles[shiftEndIdx] = { cellWidth: shiftTotW, halign: 'center', fontStyle: 'bold' };
    columnStyles[shiftEndIdx + 1] = { cellWidth: totalW, halign: 'right', fontStyle: 'bold' };
    columnStyles[shiftEndIdx + 2] = { cellWidth: absenW, halign: 'center' };

    doc.autoTable({
      startY: y,
      head: [headRow1, headRow2],
      body: bodyRows,
      foot: [footRow],
      margin: { left: margin, right: margin, bottom: 14 },
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: chunkDates.length >= 8 ? 6.5 : 7.0,
        cellPadding: { top: 1.5, right: 1.2, bottom: 1.5, left: 1.2 },
        lineColor: BORDER,
        lineWidth: 0.2,
        textColor: [24, 34, 48],
        overflow: 'linebreak',
      },
      headStyles: {
        fillColor: NAVY,
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 6.7,
        lineColor: [42, 71, 102],
        lineWidth: 0.2,
      },
      footStyles: {
        fillColor: [232, 238, 245],
        textColor: NAVY,
        fontStyle: 'bold',
        fontSize: 7.0,
      },
      alternateRowStyles: {
        fillColor: [250, 251, 253],
      },
      columnStyles,
      didParseCell: (data) => {
        if (data.section === 'body' && data.column.index >= shiftStartIdx && data.column.index < shiftEndIdx) {
          const val = Number(data.cell.raw);
          if (val > 0) {
            const mod = (data.column.index - shiftStartIdx) % 3;
            data.cell.styles.fillColor = mod === 0 ? DH_BG : (mod === 1 ? PG_BG : SR_BG);
            data.cell.styles.fontStyle = 'bold';
            data.cell.styles.textColor = NAVY;
          }
        }
      },
    });

    y = doc.lastAutoTable.finalY + 5;
  });

  // Compact Daily Summary Table
  const dailyRows = resp.dailyTotals || [];
  if (y + 38 > pageH - 14) {
    doc.addPage();
    y = 14;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(...NAVY);
  doc.text('Rekap Harian per Shift', margin, y);
  y += 2.8;

  const dBody = dailyRows.map((d, i) => [
    String(i + 1),
    fmtFullDateId(d.date),
    fmtDayNameId(d.date),
    `${fmtNum(d.dh)} (${d.dhOfficers || 0} org)`,
    `${fmtNum(d.pg)} (${d.pgOfficers || 0} org)`,
    `${fmtNum(d.sr)} (${d.srOfficers || 0} org)`,
    String(d.activeOfficers || 0),
    fmtNum(d.total),
  ]);
  doc.autoTable({
    startY: y,
    head: [['No', 'Tanggal', 'Hari', 'DH (Dok / Org)', 'PG (Dok / Org)', 'SR (Dok / Org)', 'Petugas Aktif', 'Total Dok']],
    body: dBody,
    margin: { left: margin, right: margin, bottom: 14 },
    theme: 'grid',
    styles: { fontSize: 7.2, cellPadding: 1.6, lineColor: BORDER, lineWidth: 0.2, textColor: [24, 34, 48] },
    headStyles: { fillColor: NAVY, textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 7.2 },
    alternateRowStyles: { fillColor: [250, 251, 253] },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center' },
      1: { cellWidth: 32 },
      2: { cellWidth: 16, halign: 'center' },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { cellWidth: 28, halign: 'center' },
      7: { cellWidth: 28, halign: 'right', fontStyle: 'bold' },
    },
  });

  y = doc.lastAutoTable.finalY + 4;

  // Roster note
  const noteLines = doc.splitTextToSize(ROSTER_NOTE_TEXT, pageW - margin * 2);
  if (y + noteLines.length * 3.5 > pageH - 14) {
    doc.addPage();
    y = 14;
  }
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.2);
  doc.setTextColor(...SLATE);
  doc.text(noteLines, margin, y);
  y += noteLines.length * 3.5 + 5;

  // Optional Signature Block
  const includeSig = document.getElementById('pdtt-opt-sig')?.checked ?? true;
  if (includeSig) {
    if (y + 28 > pageH - 12) {
      doc.addPage();
      y = 18;
    }
    const leftX = margin + 35;
    const rightX = pageW - margin - 65;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(30, 41, 59);
    doc.text('Mengetahui,', leftX, y, { align: 'center' });
    doc.text('Kepala Seksi / Pengawas PDTT', leftX, y + 4.2, { align: 'center' });
    doc.text('Tangerang, ' + fmtFullDateId(new Date().toISOString().slice(0, 10)), rightX, y, { align: 'center' });
    doc.text('Petugas Pelapor / Admin Terminal', rightX, y + 4.2, { align: 'center' });

    doc.setDrawColor(...SLATE);
    doc.setLineWidth(0.25);
    doc.line(leftX - 28, y + 21, leftX + 28, y + 21);
    doc.line(rightX - 28, y + 21, rightX + 28, y + 21);

    doc.setFontSize(7.3);
    doc.setTextColor(...SLATE);
    doc.text('NIP. ........................................', leftX, y + 25, { align: 'center' });
    doc.text('NIP. ........................................', rightX, y + 25, { align: 'center' });
  }

  // Page numbers footer
  const totalPages = doc.internal.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(120, 130, 145);
    doc.text('TermiDash — Absen PDTT (KPU Bea dan Cukai Tipe C Soekarno-Hatta)', margin, pageH - 6);
    doc.text(`Halaman ${p} dari ${totalPages}`, pageW - margin, pageH - 6, { align: 'right' });
  }

  const outName = `TermiDash_Absen_PDTT_${from}_sd_${to}.pdf`;
  doc.save(outName);
  setFeedback(`Berhasil mengunduh PDF: ${outName}`);
};

// ============================================================
// AUTH SYNC & PUBLIC LIFECYCLE
// ============================================================

const syncAuthUI = (reason = '') => {
  const unlocked = isInternalUnlocked();
  const gate = document.getElementById('pdtt-gate');
  const workspace = document.getElementById('pdtt-workspace');

  setElVisible(gate, !unlocked, '');
  setElVisible(workspace, unlocked, 'block');

  const userEl = document.getElementById('pdtt-user-name');
  if (userEl) userEl.textContent = getInternalUsername();

  if (!unlocked) {
    pdttState.data = null;
    pdttState.viewOfficers = [];
    pdttState.hasLoadedOnce = false;
    pdttState.loading = false;
    setLoadingUI(false);
    setEmptyUI(false);
    setElVisible(document.getElementById('pdtt-content'), false);
    setExportButtonsEnabled(false);
    const mt = document.getElementById('pdtt-matrix-tbody');
    if (mt) mt.innerHTML = '';
    const dt = document.getElementById('pdtt-daily-tbody');
    if (dt) dt.innerHTML = '';
    const dc = document.getElementById('pdtt-daily-cards');
    if (dc) dc.innerHTML = '';
    setStatusBadge('Terkunci', '');
    if (reason) {
      const errEl = document.getElementById('pdtt-login-error');
      if (errEl) {
        errEl.textContent = reason;
        errEl.hidden = false;
      }
    }
  }
};

export const openAbsenPdtt = () => {
  syncAuthUI();
  if (!isInternalUnlocked()) return;
  if (!pdttState.hasLoadedOnce && !pdttState.loading) {
    fetchAbsenPdtt(false);
  }
};

export const initAbsenPdtt = () => {
  if (pdttState.initialized) return;
  pdttState.initialized = true;

  wireAccessGate('pdtt');

  onInternalAuthChange((unlocked, reason) => {
    syncAuthUI(reason);
    const activeTab = document.getElementById('tab-pdtt')?.classList.contains('active');
    if (unlocked && activeTab && !pdttState.hasLoadedOnce && !pdttState.loading) {
      fetchAbsenPdtt(false);
    }
  });

  // Preset pills
  document.querySelectorAll('#pdtt-preset-pills .preset-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      pdttState.preset = btn.dataset.ppreset || 'week';
      syncPresetPills();
      fetchAbsenPdtt(true);
    });
  });

  // Apply custom date range
  const applyCustomRange = () => {
    const f = document.getElementById('pdtt-date-from')?.value || '';
    const t = document.getElementById('pdtt-date-to')?.value || '';
    if (!f && !t) {
      pdttState.preset = 'week';
    } else {
      pdttState.preset = 'custom';
      pdttState.dateFrom = f;
      pdttState.dateTo = t;
    }
    syncPresetPills();
    fetchAbsenPdtt(true);
  };

  document.getElementById('pdtt-apply-btn')?.addEventListener('click', applyCustomRange);
  document.getElementById('pdtt-date-from')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') applyCustomRange(); });
  document.getElementById('pdtt-date-to')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') applyCustomRange(); });

  // Reset to default weekly report
  document.getElementById('pdtt-reset-btn')?.addEventListener('click', () => {
    pdttState.preset = 'week';
    pdttState.search = '';
    pdttState.sort = 'name';
    const sEl = document.getElementById('pdtt-search');
    const sortEl = document.getElementById('pdtt-sort');
    if (sEl) sEl.value = '';
    if (sortEl) sortEl.value = 'name';
    syncPresetPills();
    fetchAbsenPdtt(true);
  });

  // Instant client-side search & sort (zero server round-trip!)
  document.getElementById('pdtt-search')?.addEventListener('input', (e) => {
    pdttState.search = e.target.value || '';
    if (pdttState.data) renderPdttReport();
  });
  document.getElementById('pdtt-sort')?.addEventListener('change', (e) => {
    pdttState.sort = e.target.value || 'name';
    if (pdttState.data) renderPdttReport();
  });

  // Toolbar actions
  document.getElementById('pdtt-reload-btn')?.addEventListener('click', () => fetchAbsenPdtt(true));
  document.getElementById('pdtt-export-xlsx')?.addEventListener('click', exportPdttExcel);
  document.getElementById('pdtt-export-pdf')?.addEventListener('click', exportPdttPdf);
  document.getElementById('pdtt-logout-btn')?.addEventListener('click', () => setInternalUnlocked(false));

  syncAuthUI();
};
