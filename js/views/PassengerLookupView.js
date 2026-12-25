// ============================================================
// PASSENGER LOOKUP VIEW (Protected Internal Page — Private API)
// Queries passenger documents & payment details on the server via
// the Google Apps Script Private API Proxy so the browser only
// receives matched documents, never the full 70k-row PII database.
// ============================================================
import { fmtIDR, fmtIDRFull, fmtNum, fmtDateID } from '../utils.js';
import {
  isInternalUnlocked,
  getInternalUsername,
  getCachedApiMeta,
  setCachedApiMeta,
  setInternalUnlocked,
  onInternalAuthChange,
  callCommodityApi,
  renderAccessGate,
  wireAccessGate,
} from '../auth.js?v=20261225h';

const PAGE_SIZE = 15;

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

// ============================================================
// HTML TEMPLATE
// ============================================================

export const PassengerLookupView = () => {
  return `
    <div id="tab-lookup" class="tab-panel">

      <!-- AUTH GATE (shown when locked) -->
      ${renderAccessGate({
        prefix: 'lookup',
        title: 'Akses Terbatas — Pencarian Dokumen Penumpang',
        desc: 'Halaman ini mencari data identitas penumpang (Nomor Paspor &amp; Nama), nomor dokumen CD/PIBK, rincian barang, dan total bayar secara aman melalui Private API Proxy. Masuk untuk melanjutkan.',
        buttonLabel: 'Buka Halaman Pencarian',
        ariaLabel: 'Autentikasi Akses Pencarian Penumpang',
      })}

      <!-- PROTECTED WORKSPACE (hidden until unlocked) -->
      <div id="lookup-workspace" hidden>

        <!-- HEADER & SEARCH BAR -->
        <section class="filters-bar" aria-label="Pencarian dokumen berdasarkan paspor atau nama penumpang">
          <div class="filters-top-row">
            <div class="lookup-session-meta">
              <span class="live-badge" id="lookup-db-status">Menghubungkan ke Private API…</span>
              <span class="lookup-user-pill">User: <strong id="lookup-user-name">PabeanTerminal</strong></span>
            </div>
            <div class="quick-export-group">
              <button type="button" class="btn btn-secondary btn-sm" id="lookup-export-xlsx" disabled>Excel</button>
              <button type="button" class="btn btn-secondary btn-sm" id="lookup-export-csv" disabled>CSV</button>
              <button type="button" class="btn btn-ghost btn-sm" id="lookup-logout-btn">Kunci Halaman</button>
            </div>
          </div>

          <form id="lookup-search-form" class="lookup-search-grid" novalidate>
            <div class="filter-group filter-group-search" style="flex: 2;">
              <label for="lookup-query">NOMOR PASPOR / IDENTITAS ATAU NAMA PENUMPANG</label>
              <input type="search" id="lookup-query" class="filter-input" placeholder="Contoh: X7526386 atau RENALDY ANTONIUS…" autocomplete="off" />
            </div>
            <div class="filter-group">
              <label for="lookup-field-mode">CARI DI KOLOM</label>
              <select id="lookup-field-mode" class="filter-input">
                <option value="all">Paspor &amp; Nama (Semua)</option>
                <option value="passport">Nomor Paspor / Identitas</option>
                <option value="name">Nama Penumpang</option>
              </select>
            </div>
            <div class="filter-group">
              <label for="lookup-jenis">JENIS DOKUMEN</label>
              <select id="lookup-jenis" class="filter-input">
                <option value="ALL">Semua (CD &amp; PIBK)</option>
                <option value="CD">CD</option>
                <option value="PIBK">PIBK</option>
              </select>
            </div>
            <div class="filter-group">
              <label for="lookup-year">TAHUN</label>
              <select id="lookup-year" class="filter-input">
                <option value="ALL">Semua Tahun</option>
              </select>
            </div>
            <button type="submit" class="btn btn-navy apply-btn" id="lookup-search-btn">Cari Data</button>
          </form>
        </section>

        <!-- SUMMARY STRIP (hidden until query produces results) -->
        <section class="insights-panel" id="lookup-summary-section" hidden aria-label="Ringkasan hasil pencarian penumpang">
          <div class="insights-header">
            <div class="insights-title-wrap">
              <h2 class="insights-heading">Ringkasan Hasil Pencarian</h2>
              <span class="insights-period-meta" id="lookup-summary-meta">—</span>
            </div>
          </div>
          <div class="insights-grid" id="lookup-summary-grid"></div>
          <div class="lookup-passenger-chips" id="lookup-passenger-chips" hidden></div>
        </section>

        <!-- RESULTS CONTAINER -->
        <section class="section-box" aria-label="Daftar dokumen penerimaan penumpang">
          <div class="chart-header">
            <span class="chart-title">DOKUMEN PENUMPANG &amp; RINCIAN BARANG</span>
            <span id="lookup-result-count" class="table-info" style="margin-left:0;">Masukkan kata kunci untuk memulai pencarian</span>
          </div>
          <div id="lookup-results-list" class="lookup-results-list"></div>
          <div class="pagination" id="lookup-pagination"></div>
        </section>

      </div>
    </div>
  `;
};

// ============================================================
// CONTROLLER & STATE
// ============================================================

const lookupState = {
  wired: false,
  metaLoaded: false,
  loading: false,
  meta: null,
  results: [],
  page: 1,
  searchCache: new Map(),
  reqSeq: 0,
};

const waitNextPaint = () => new Promise(resolve => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 0));
  else setTimeout(resolve, 0);
});

const setDbStatus = (text, cls = '') => {
  const el = document.getElementById('lookup-db-status');
  if (el) {
    el.textContent = text;
    el.className = 'live-badge' + (cls ? ' ' + cls : '');
  }
};

const setLookupLoadingControls = (loading, label = 'Memuat…') => {
  const btn = document.getElementById('lookup-search-btn');
  if (btn) {
    btn.disabled = loading;
    btn.textContent = loading ? label : 'Cari Data';
  }
};

const renderInitialPrompt = (msg, sub) => {
  const listEl = document.getElementById('lookup-results-list');
  const sumSec = document.getElementById('lookup-summary-section');
  const pagEl = document.getElementById('lookup-pagination');
  const cntEl = document.getElementById('lookup-result-count');
  const expX = document.getElementById('lookup-export-xlsx');
  const expC = document.getElementById('lookup-export-csv');
  if (sumSec) sumSec.hidden = true;
  if (pagEl) pagEl.innerHTML = '';
  if (cntEl) cntEl.textContent = msg;
  if (expX) expX.disabled = true;
  if (expC) expC.disabled = true;
  if (listEl) {
    listEl.innerHTML = `
      <div class="lookup-empty-state">
        <p class="lookup-empty-title">${esc(msg)}</p>
        <p class="lookup-empty-sub">${esc(sub)}</p>
      </div>
    `;
  }
};

const renderLoadingState = (title, sub) => {
  const listEl = document.getElementById('lookup-results-list');
  const sumSec = document.getElementById('lookup-summary-section');
  const pagEl = document.getElementById('lookup-pagination');
  const cntEl = document.getElementById('lookup-result-count');
  const expX = document.getElementById('lookup-export-xlsx');
  const expC = document.getElementById('lookup-export-csv');
  if (sumSec) sumSec.hidden = true;
  if (pagEl) pagEl.innerHTML = '';
  if (cntEl) cntEl.textContent = title;
  if (expX) expX.disabled = true;
  if (expC) expC.disabled = true;
  if (listEl) {
    listEl.innerHTML = `
      <div class="td-loading-panel td-loading-inline" role="status" aria-live="polite">
        <div class="td-loading-spinner" aria-hidden="true"></div>
        <p class="td-loading-title">${esc(title)}</p>
        <p class="td-loading-sub" id="lookup-loading-sub">${esc(sub)}</p>
        <div class="td-progress-track" aria-hidden="true"><div class="td-progress-bar"></div></div>
        <div class="td-skel-rows" aria-hidden="true">
          <div class="td-skel-block td-skel-row"></div>
          <div class="td-skel-block td-skel-row"></div>
        </div>
      </div>
    `;
  }
};

const populateYearFilter = (years) => {
  const sel = document.getElementById('lookup-year');
  if (!sel) return;
  const list = Array.isArray(years) ? years : [];
  const prev = sel.value || 'ALL';
  sel.innerHTML = `<option value="ALL">Semua Tahun</option>` +
    list.map(y => `<option value="${esc(y)}">${esc(y)}</option>`).join('');
  sel.value = list.includes(prev) ? prev : 'ALL';
};

const ensureMetaLoaded = async () => {
  if (!isInternalUnlocked()) return;

  // Pakai metadata yang sudah dibundel saat login bila tersedia (0 ms!)
  if (!lookupState.metaLoaded) {
    const bundled = getCachedApiMeta();
    if (bundled && bundled.ok) {
      lookupState.meta = bundled;
      lookupState.metaLoaded = true;
      populateYearFilter(bundled.years);
    }
  }

  if (lookupState.metaLoaded && lookupState.meta) {
    setDbStatus(`PRIVATE API · ${fmtNum(lookupState.meta.totalDocs)} dok (${fmtNum(lookupState.meta.totalItems)} item)`, 'ok');
    if (lookupState.results.length === 0) {
      renderInitialPrompt(
        'Siap mencari dokumen penumpang',
        'Ketik minimal 2 karakter Nomor Paspor / Identitas (mis. X7526386) atau Nama Penumpang, lalu tekan Enter atau klik Cari Data.'
      );
    }
    return;
  }
  if (lookupState.loading) return;

  lookupState.loading = true;
  setDbStatus('Menghubungkan ke Private API…', 'is-loading');
  setLookupLoadingControls(true, 'Memuat…');
  renderLoadingState(
    'Menghubungkan ke Private API Commodity…',
    'Memverifikasi sesi dan mengambil metadata database privat CD & PIBK. Mohon tunggu sejenak.'
  );
  await waitNextPaint();

  try {
    const meta = await callCommodityApi('meta');
    if (!isInternalUnlocked()) return;
    lookupState.meta = meta;
    lookupState.metaLoaded = true;
    setCachedApiMeta(meta);
    populateYearFilter(meta.years);

    setDbStatus(`PRIVATE API · ${fmtNum(meta.totalDocs)} dok (${fmtNum(meta.totalItems)} item)`, 'ok');
    renderInitialPrompt(
      'Siap mencari dokumen penumpang',
      'Ketik minimal 2 karakter Nomor Paspor / Identitas (mis. X7526386) atau Nama Penumpang, lalu tekan Enter atau klik Cari Data.'
    );
  } catch (err) {
    console.error('Gagal memuat metadata Private API:', err);
    if (!isInternalUnlocked()) return;
    setDbStatus('Gagal terhubung ke API', 'err');
    renderInitialPrompt(
      'Gagal terhubung ke Private API Proxy',
      err?.message || 'Periksa koneksi internet dan pastikan deployment Web App Apps Script sudah aktif.'
    );
  } finally {
    lookupState.loading = false;
    setLookupLoadingControls(false);
  }
};

const renderLookupPage = () => {
  const results = lookupState.results;
  const listEl = document.getElementById('lookup-results-list');
  const pagEl = document.getElementById('lookup-pagination');
  if (!listEl) return;

  const totalPages = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
  const page = Math.min(lookupState.page, totalPages);
  const start = (page - 1) * PAGE_SIZE;
  const slice = results.slice(start, start + PAGE_SIZE);

  listEl.innerHTML = slice.map(doc => {
    const statusCls = doc.status === 'SPPB'
      ? 'match-ok'
      : (doc.status === 'BPPM' || doc.status === 'BILLING')
        ? 'match-warn'
        : 'match-muted';

    const itemsRows = (doc.items || []).map(it => `
      <tr>
        <td class="mono">${esc(it.hsCode)}</td>
        <td class="lookup-desc-cell">${esc(it.desc)}</td>
        <td class="num">${fmtNum(it.qty)} ${esc(it.unit)}</td>
        <td class="num">${fmtIDRFull(it.customsValue)}</td>
        <td class="num">${it.exemptionUsd > 0 ? '$' + fmtNum(it.exemptionUsd) : '—'}</td>
        <td class="num">${it.bmTariff}%</td>
      </tr>
    `).join('');

    return `
      <article class="lookup-doc-card">
        <div class="lookup-doc-top">
          <div class="lookup-doc-identity">
            <div class="lookup-doc-badges">
              <span class="doc-badge badge-${esc(doc.jenis)}">${esc(doc.jenis)}</span>
              <span class="lookup-doc-num mono">${esc(doc.noDok)}</span>
              <span class="lookup-match-badge ${statusCls}">${esc(doc.status)}</span>
              <span class="loc-pill">${esc(doc.lokasi)}</span>
            </div>
            <div class="lookup-passenger-line">
              <strong class="lookup-passenger-name">${esc(doc.passengerName)}</strong>
              <span class="loc-pill">${esc(doc.passport)}</span>
              <span class="lookup-meta-sep">${esc(doc.nationality)}</span>
            </div>
          </div>
          <div class="lookup-doc-right">
            <div class="lookup-doc-date mono">${esc(doc.dateStr ? fmtDateID(doc.dateStr) : '—')}</div>
            <div class="lookup-doc-route">
              <span class="loc-pill">${esc(doc.route)}</span>
              <span class="lookup-meta-sep">Asal: ${esc(doc.originPort)}</span>
            </div>
            <div class="lookup-doc-bppm mono">No. BPPM: ${esc(doc.bppm || '-')}</div>
          </div>
        </div>

        <div class="lookup-rev-band">
          <div class="lookup-rev-cell">
            <span class="lookup-cell-lbl">No. Dokumen</span>
            <span class="lookup-cell-val mono">${esc(doc.noDok)}</span>
          </div>
          <div class="lookup-rev-cell">
            <span class="lookup-cell-lbl">No. BPPM</span>
            <span class="lookup-cell-val mono">${esc(doc.bppm || '-')}</span>
          </div>
          <div class="lookup-rev-cell lookup-rev-total">
            <span class="lookup-cell-lbl">Total Bayar</span>
            <span class="lookup-cell-val mono">${doc.totalBayar > 0 ? fmtIDRFull(doc.totalBayar) : '—'}</span>
          </div>
          <div class="lookup-rev-cell">
            <span class="lookup-cell-lbl">Total Nilai Pabean</span>
            <span class="lookup-cell-val mono">${fmtIDRFull(doc.totalCustomsValue)}</span>
          </div>
          <div class="lookup-rev-cell">
            <span class="lookup-cell-lbl">Estimasi BM</span>
            <span class="lookup-cell-val mono">${fmtIDRFull(doc.totalEstBm)}</span>
          </div>
          <div class="lookup-rev-cell">
            <span class="lookup-cell-lbl">Tgl Kedatangan</span>
            <span class="lookup-cell-val mono">${esc(doc.arrivalDate || '-')}</span>
          </div>
        </div>

        <details class="lookup-items-details" ${(doc.items || []).length <= 3 ? 'open' : ''}>
          <summary class="lookup-items-summary">
            Rincian Barang (${fmtNum((doc.items || []).length)} item · Nilai Pabean ${fmtIDRFull(doc.totalCustomsValue)})
          </summary>
          <div class="mobile-scroll">
            <table class="breakdown-table lookup-items-table">
              <thead>
                <tr>
                  <th style="text-align:left;">HS Code</th>
                  <th style="text-align:left;">Uraian Barang</th>
                  <th>Qty</th>
                  <th>Nilai Pabean</th>
                  <th>Pembebasan</th>
                  <th>BM Tarif</th>
                </tr>
              </thead>
              <tbody>${itemsRows}</tbody>
            </table>
          </div>
        </details>
      </article>
    `;
  }).join('');

  if (pagEl) {
    const showStart = start + 1;
    const showEnd = Math.min(results.length, page * PAGE_SIZE);
    pagEl.innerHTML = `
      <span class="table-info" style="margin-right:auto;margin-left:0;">Menampilkan ${fmtNum(showStart)}–${fmtNum(showEnd)} dari ${fmtNum(results.length)} dokumen</span>
      <button type="button" class="page-btn" data-ldir="prev" ${page <= 1 ? 'disabled' : ''}>← Sebelumnya</button>
      <span class="table-info" style="margin:0 6px;">Hal ${fmtNum(page)} / ${fmtNum(totalPages)}</span>
      <button type="button" class="page-btn" data-ldir="next" ${page >= totalPages ? 'disabled' : ''}>Berikutnya →</button>
    `;
    pagEl.querySelector('[data-ldir="prev"]')?.addEventListener('click', () => {
      if (lookupState.page > 1) { lookupState.page--; renderLookupPage(); }
    });
    pagEl.querySelector('[data-ldir="next"]')?.addEventListener('click', () => {
      if (lookupState.page < totalPages) { lookupState.page++; renderLookupPage(); }
    });
  }
};

const renderSearchResponse = (res, qRaw) => {
  const docs = res.docs || [];
  lookupState.results = docs;
  lookupState.page = 1;

  if (lookupState.meta) {
    setDbStatus(`PRIVATE API · ${fmtNum(lookupState.meta.totalDocs)} dok (${fmtNum(lookupState.meta.totalItems)} item)`, 'ok');
  } else {
    setDbStatus('PRIVATE API · Terhubung', 'ok');
  }

  const expX = document.getElementById('lookup-export-xlsx');
  const expC = document.getElementById('lookup-export-csv');
  if (expX) expX.disabled = docs.length === 0;
  if (expC) expC.disabled = docs.length === 0;

  if (docs.length === 0) {
    renderInitialPrompt(
      `Tidak ditemukan dokumen untuk "${qRaw}"`,
      'Periksa ejaan nama atau nomor paspor, atau ubah filter Jenis Dokumen / Tahun ke "Semua".'
    );
    return;
  }

  const sum = res.summary || {};
  const sumSec = document.getElementById('lookup-summary-section');
  const sumMeta = document.getElementById('lookup-summary-meta');
  const sumGrid = document.getElementById('lookup-summary-grid');
  const chipsEl = document.getElementById('lookup-passenger-chips');
  const cntEl = document.getElementById('lookup-result-count');

  const truncNote = res.truncated ? ` (menampilkan ${fmtNum(docs.length)} terbaru — persempit kata kunci)` : '';
  if (sumSec) sumSec.hidden = false;
  if (sumMeta) sumMeta.textContent = `Kata kunci: "${qRaw}" · ${fmtNum(sum.uniquePassengers || 0)} identitas · ${fmtNum(res.totalMatchedDocs || docs.length)} dokumen`;
  if (cntEl) cntEl.textContent = `${fmtNum(res.totalMatchedDocs || docs.length)} dokumen ditemukan (CD: ${fmtNum(sum.cdCount || 0)} · PIBK: ${fmtNum(sum.pibkCount || 0)})${truncNote}`;

  if (sumGrid) {
    sumGrid.innerHTML = `
      <div class="insight-card tone-info">
        <span class="insight-tag">DOKUMEN DITEMUKAN</span>
        <div class="insight-metric">${fmtNum(res.totalMatchedDocs || docs.length)}</div>
        <div class="insight-title">${fmtNum(sum.uniquePassengers || 0)} identitas unik</div>
        <div class="insight-detail">CD: ${fmtNum(sum.cdCount || 0)} dok · PIBK: ${fmtNum(sum.pibkCount || 0)} dok</div>
      </div>
      <div class="insight-card tone-positive">
        <span class="insight-tag">TOTAL BAYAR TERCATAT</span>
        <div class="insight-metric">${fmtIDR(sum.totalBayar || 0)}</div>
        <div class="insight-title">${fmtIDRFull(sum.totalBayar || 0)}</div>
        <div class="insight-detail">Akumulasi Total Bayar (PIBK PATOPS)</div>
      </div>
      <div class="insight-card tone-accent">
        <span class="insight-tag">TOTAL NILAI PABEAN</span>
        <div class="insight-metric">${fmtIDR(sum.totalCustoms || 0)}</div>
        <div class="insight-title">${fmtNum(sum.totalItems || 0)} item barang</div>
        <div class="insight-detail">${fmtIDRFull(sum.totalCustoms || 0)}</div>
      </div>
      <div class="insight-card tone-neutral">
        <span class="insight-tag">ESTIMASI BEA MASUK</span>
        <div class="insight-metric">${fmtIDR(sum.totalEstBm || 0)}</div>
        <div class="insight-title">${fmtIDRFull(sum.totalEstBm || 0)}</div>
        <div class="insight-detail">Berdasarkan Nilai Pabean × Tarif BM HS</div>
      </div>
    `;
  }

  const paxList = sum.passengerChips || [];
  if (chipsEl) {
    if (paxList.length > 1) {
      chipsEl.hidden = false;
      chipsEl.innerHTML = `
        <span class="lookup-chips-label">Saring identitas:</span>
        ${paxList.map(p => `
          <button type="button" class="preset-pill lookup-pax-chip" data-pass="${esc(p.passport !== '-' ? p.passport : p.name)}">
            ${esc(p.name)} · <span class="mono">${esc(p.passport)}</span> (${p.count})
          </button>
        `).join('')}
      `;
      chipsEl.querySelectorAll('.lookup-pax-chip').forEach(btn => {
        btn.addEventListener('click', () => {
          const inp = document.getElementById('lookup-query');
          if (inp) inp.value = btn.dataset.pass || '';
          runLookupSearch();
        });
      });
    } else {
      chipsEl.hidden = true;
      chipsEl.innerHTML = '';
    }
  }

  renderLookupPage();
};

const runLookupSearch = async () => {
  if (!isInternalUnlocked()) return;
  const qRaw = (document.getElementById('lookup-query')?.value || '').trim();
  const mode = document.getElementById('lookup-field-mode')?.value || 'all';
  const jenis = document.getElementById('lookup-jenis')?.value || 'ALL';
  const year = document.getElementById('lookup-year')?.value || 'ALL';

  if (qRaw.length < 2) {
    lookupState.results = [];
    renderInitialPrompt(
      'Masukkan minimal 2 karakter untuk mencari',
      'Ketik Nomor Paspor / NIK / NPWP atau Nama Penumpang pada kolom pencarian di atas lalu tekan Enter.'
    );
    return;
  }

  const cacheKey = `${qRaw.toLowerCase()}|${mode}|${jenis}|${year}`;
  if (lookupState.searchCache.has(cacheKey)) {
    renderSearchResponse(lookupState.searchCache.get(cacheKey), qRaw);
    return;
  }

  const seq = ++lookupState.reqSeq;
  lookupState.loading = true;
  setDbStatus(`Mencari "${qRaw}"…`, 'is-loading');
  setLookupLoadingControls(true, 'Mencari…');
  renderLoadingState(
    `Mencari dokumen untuk "${qRaw}"…`,
    'Pencarian diproses langsung di server Private API Proxy sehingga data penumpang lain tetap terlindungi.'
  );
  await waitNextPaint();

  try {
    const res = await callCommodityApi('search', {
      query: qRaw,
      fieldMode: mode,
      jenis,
      year,
    });
    if (seq !== lookupState.reqSeq || !isInternalUnlocked()) return;

    lookupState.searchCache.set(cacheKey, res);
    if (lookupState.searchCache.size > 25) {
      const oldest = lookupState.searchCache.keys().next().value;
      lookupState.searchCache.delete(oldest);
    }

    renderSearchResponse(res, qRaw);
  } catch (err) {
    if (seq !== lookupState.reqSeq) return;
    console.error('Gagal mencari data penumpang via Private API:', err);
    if (!isInternalUnlocked()) return;
    setDbStatus('Pencarian gagal', 'err');
    renderInitialPrompt(
      'Gagal melakukan pencarian',
      err?.message || 'Periksa koneksi internet dan coba beberapa saat lagi.'
    );
  } finally {
    if (seq === lookupState.reqSeq) {
      lookupState.loading = false;
      setLookupLoadingControls(false);
    }
  }
};

const exportLookupResults = (fmt) => {
  if (!lookupState.results.length || !window.XLSX) return;
  const rows = lookupState.results.map(d => ({
    'Nama Penumpang': d.passengerName,
    'Nomor Paspor / Identitas': d.passport,
    'Kebangsaan': d.nationality,
    'Jenis Dokumen': d.jenis,
    'No Dokumen': d.noDok,
    'Tanggal': d.dateStr,
    'Lokasi': d.lokasi,
    'No Flight': d.flight,
    'Pelabuhan Asal': d.originPort,
    'Tgl Kedatangan': d.arrivalDate,
    'Status Akhir': d.status,
    'No BPPM': d.bppm,
    'Total Bayar (IDR)': d.totalBayar,
    'Total Nilai Pabean (IDR)': d.totalCustomsValue,
    'Estimasi BM (IDR)': d.totalEstBm,
    'Jumlah Item': (d.items || []).length,
    'Ringkasan Barang': (d.items || []).map(i => `${i.hsCode} ${i.desc} (${i.qty} ${i.unit})`).join('; '),
  }));

  const ws = window.XLSX.utils.json_to_sheet(rows);
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, 'Pencarian_Penumpang');
  const safeQ = (document.getElementById('lookup-query')?.value || 'hasil').trim().replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32);
  window.XLSX.writeFile(wb, `TermiDash_Penumpang_${safeQ}.${fmt}`, { bookType: fmt });
};

const clearLookupDom = () => {
  lookupState.results = [];
  lookupState.metaLoaded = false;
  lookupState.meta = null;
  lookupState.searchCache.clear();
  const qEl = document.getElementById('lookup-query');
  if (qEl) qEl.value = '';
  const listEl = document.getElementById('lookup-results-list');
  if (listEl) listEl.innerHTML = '';
  const sumSec = document.getElementById('lookup-summary-section');
  if (sumSec) sumSec.hidden = true;
  const chipsEl = document.getElementById('lookup-passenger-chips');
  if (chipsEl) { chipsEl.hidden = true; chipsEl.innerHTML = ''; }
  const pagEl = document.getElementById('lookup-pagination');
  if (pagEl) pagEl.innerHTML = '';
  const expX = document.getElementById('lookup-export-xlsx');
  const expC = document.getElementById('lookup-export-csv');
  if (expX) expX.disabled = true;
  if (expC) expC.disabled = true;
};

const syncGateVisibility = (unlocked = isInternalUnlocked(), loadIfUnlocked = false) => {
  const gate = document.getElementById('lookup-gate');
  const workspace = document.getElementById('lookup-workspace');
  if (gate) {
    gate.hidden = unlocked;
    gate.style.display = unlocked ? 'none' : '';
  }
  if (workspace) {
    workspace.hidden = !unlocked;
    workspace.style.display = unlocked ? '' : 'none';
  }
  const userEl = document.getElementById('lookup-user-name');
  if (userEl && unlocked) userEl.textContent = getInternalUsername();
  if (!unlocked) {
    clearLookupDom();
  } else if (loadIfUnlocked || document.getElementById('tab-lookup')?.classList.contains('active')) {
    ensureMetaLoaded();
  }
};

const wireLookupControls = () => {
  if (lookupState.wired) return;
  lookupState.wired = true;

  wireAccessGate('lookup', () => {
    setTimeout(() => document.getElementById('lookup-query')?.focus(), 80);
  });

  // Lock / logout (locks both Cari Penumpang & Commodity tabs)
  document.getElementById('lookup-logout-btn')?.addEventListener('click', () => {
    setInternalUnlocked(false);
  });

  // Sync gate whenever auth changes from either Commodity or Cari Penumpang
  onInternalAuthChange((unlocked) => {
    syncGateVisibility(unlocked, false);
  });

  // Search form submit (Enter or Cari Data button)
  document.getElementById('lookup-search-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    runLookupSearch();
  });

  // Re-run search when filters change (only if user already entered a query >= 2 chars)
  ['lookup-field-mode', 'lookup-jenis', 'lookup-year'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', () => {
      const q = (document.getElementById('lookup-query')?.value || '').trim();
      if (q.length >= 2) runLookupSearch();
    });
  });

  document.getElementById('lookup-export-xlsx')?.addEventListener('click', () => exportLookupResults('xlsx'));
  document.getElementById('lookup-export-csv')?.addEventListener('click', () => exportLookupResults('csv'));
};

export const initPassengerLookup = () => {
  wireLookupControls();
  syncGateVisibility(isInternalUnlocked(), false);
};

export const openPassengerLookup = () => {
  wireLookupControls();
  syncGateVisibility(isInternalUnlocked(), true);
};
