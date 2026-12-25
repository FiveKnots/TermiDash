// ============================================================
// PASSENGER LOOKUP VIEW (Protected Internal Page)
// Searches passenger documents & payment details directly from
// TermiDash Commodity Live Database by passport or passenger name.
// ============================================================
import { ensureCommodityItems } from './CommodityView.js?v=20261225e';
import { fmtIDR, fmtIDRFull, fmtNum, fmtDateID } from '../utils.js';
import {
  verifyInternalCredentials,
  isInternalUnlocked,
  setInternalUnlocked,
  onInternalAuthChange,
  renderAccessGate,
  wireAccessGate,
} from '../auth.js?v=20261225e';

const PAGE_SIZE = 15;

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const verifyLookupCredentials = verifyInternalCredentials;

// ============================================================
// DOCUMENT GROUPING (Commodity Live DB)
// ============================================================

/**
 * Group item-level Commodity rows into document-level records so each
 * passenger document displays its No Dokumen, No BPPM, Total Bayar, and full
 * list of items without double-counting document totals.
 */
export const buildPassengerDocuments = (commodityItems) => {
  const docMap = new Map();

  for (const it of (commodityItems || [])) {
    const docKey = (it.noDok && it.noDok !== '-')
      ? `${it.jenis}|${it.noDok}|${it.dateStr}`
      : `${it.jenis}|-|${it.dateStr}|${it.passport}|${it.passengerName}`;

    let doc = docMap.get(docKey);
    if (!doc) {
      doc = {
        docKey,
        jenis: it.jenis,
        noDok: it.noDok,
        dateStr: it.dateStr,
        year: (it.dateStr || '').slice(0, 4),
        lokasi: it.lokasi,
        passengerName: it.passengerName,
        passport: it.passport,
        nationality: it.nationality,
        flight: it.flight,
        airline: it.airline,
        originPort: it.originPort,
        originCode: it.originCode,
        destPort: it.destPort,
        arrivalDate: it.arrivalDate,
        status: it.status,
        bppm: it.bppm,
        route: it.route,
        totalBayar: 0,
        totalCustomsValue: 0,
        totalEstBm: 0,
        items: [],
      };
      docMap.set(docKey, doc);
    }

    doc.totalBayar += it.totalBayar || 0;
    doc.totalCustomsValue += it.customsValue || 0;
    doc.totalEstBm += it.estimasiBm || 0;
    doc.items.push({
      hsCode: it.hsCode,
      desc: it.desc,
      qty: it.qty,
      unit: it.unit,
      customsValue: it.customsValue,
      exemptionUsd: it.exemptionUsd,
      bmTariff: it.bmTariff,
      estimasiBm: it.estimasiBm,
    });
  }

  const docs = [];
  for (const doc of docMap.values()) {
    docs.push({
      ...doc,
      nameNorm: (doc.passengerName || '').toLowerCase(),
      passNorm: (doc.passport || '').toLowerCase(),
      docNorm: `${doc.noDok || ''} ${doc.bppm || ''}`.toLowerCase(),
    });
  }

  docs.sort((a, b) => (b.dateStr || '').localeCompare(a.dateStr || '') || b.totalBayar - a.totalBayar);
  return docs;
};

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
        desc: 'Halaman ini menampilkan data identitas penumpang (Nomor Paspor &amp; Nama), nomor dokumen CD/PIBK, rincian barang, dan total bayar dari Commodity Live Database. Masuk untuk melanjutkan.',
        buttonLabel: 'Buka Halaman Pencarian',
        ariaLabel: 'Autentikasi Akses Pencarian Penumpang',
      })}

      <!-- PROTECTED WORKSPACE (hidden until unlocked) -->
      <div id="lookup-workspace" hidden>

        <!-- HEADER & SEARCH BAR -->
        <section class="filters-bar" aria-label="Pencarian dokumen berdasarkan paspor atau nama penumpang">
          <div class="filters-top-row">
            <div class="lookup-session-meta">
              <span class="live-badge" id="lookup-db-status">Memuat Commodity Live DB…</span>
              <span class="lookup-user-pill">User: <strong>PabeanTerminal</strong></span>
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
  indexed: false,
  loading: false,
  allDocs: [],
  results: [],
  page: 1,
};

const setDbStatus = (text, cls = '') => {
  const el = document.getElementById('lookup-db-status');
  if (el) {
    el.textContent = text;
    el.className = 'live-badge' + (cls ? ' ' + cls : '');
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

const populateYearFilter = (docs) => {
  const sel = document.getElementById('lookup-year');
  if (!sel) return;
  const years = [...new Set(docs.map(d => d.year).filter(y => y && y >= '2020' && y <= '2030'))].sort().reverse();
  const prev = sel.value || 'ALL';
  sel.innerHTML = `<option value="ALL">Semua Tahun</option>` +
    years.map(y => `<option value="${esc(y)}">${esc(y)}</option>`).join('');
  sel.value = years.includes(prev) ? prev : 'ALL';
};

const setLookupLoadingControls = (loading) => {
  const btn = document.getElementById('lookup-search-btn');
  if (btn) {
    btn.disabled = loading;
    btn.textContent = loading ? 'Memuat…' : 'Cari Data';
  }
};

const renderLoadingState = () => {
  const listEl = document.getElementById('lookup-results-list');
  const sumSec = document.getElementById('lookup-summary-section');
  const pagEl = document.getElementById('lookup-pagination');
  const cntEl = document.getElementById('lookup-result-count');
  const expX = document.getElementById('lookup-export-xlsx');
  const expC = document.getElementById('lookup-export-csv');
  if (sumSec) sumSec.hidden = true;
  if (pagEl) pagEl.innerHTML = '';
  if (cntEl) cntEl.textContent = 'Memuat data dokumen penumpang…';
  if (expX) expX.disabled = true;
  if (expC) expC.disabled = true;
  if (listEl) {
    listEl.innerHTML = `
      <div class="td-loading-panel td-loading-inline" role="status" aria-live="polite">
        <div class="td-loading-spinner" aria-hidden="true"></div>
        <p class="td-loading-title">Memuat TermiDash Commodity Live Database…</p>
        <p class="td-loading-sub" id="lookup-loading-sub">Menghubungkan &amp; mengunduh data dokumen CD &amp; PIBK dari Google Sheets. Mohon tunggu beberapa detik.</p>
        <div class="td-progress-track" aria-hidden="true"><div class="td-progress-bar"></div></div>
        <div class="td-skel-rows" aria-hidden="true">
          <div class="td-skel-block td-skel-row"></div>
          <div class="td-skel-block td-skel-row"></div>
        </div>
      </div>
    `;
  }
};

const waitNextPaint = () => new Promise(resolve => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 0));
  else setTimeout(resolve, 0);
});

const ensureDocsLoaded = async () => {
  if (!isInternalUnlocked()) return [];
  if (lookupState.indexed) return lookupState.allDocs;
  if (lookupState.loading) return lookupState.allDocs;

  lookupState.loading = true;
  setDbStatus('Memuat Commodity Live DB…', 'is-loading');
  setLookupLoadingControls(true);
  renderLoadingState();
  await waitNextPaint();

  try {
    const commItems = await ensureCommodityItems(false, ({ stage, rows }) => {
      const subEl = document.getElementById('lookup-loading-sub');
      if (stage === 'downloading' && subEl) {
        subEl.textContent = 'Mengunduh data CD & PIBK dari Google Sheets…';
      } else if (stage === 'parsing' && rows > 0) {
        setDbStatus(`Memproses ${fmtNum(rows)} baris…`, 'is-loading');
        if (subEl) subEl.textContent = `Memproses ${fmtNum(rows)} baris data dokumen penumpang…`;
      } else if (stage === 'indexing' && subEl) {
        subEl.textContent = `Menyusun indeks pencarian dari ${fmtNum(rows)} item…`;
      }
    });
    if (!isInternalUnlocked()) return [];
    lookupState.allDocs = buildPassengerDocuments(commItems);
    lookupState.indexed = true;
    populateYearFilter(lookupState.allDocs);

    setDbStatus(`LIVE · ${fmtNum(lookupState.allDocs.length)} dokumen (${fmtNum(commItems.length)} item)`, 'ok');

    const q = (document.getElementById('lookup-query')?.value || '').trim();
    if (q.length >= 2) {
      runLookupSearch();
    } else {
      renderInitialPrompt(
        'Siap mencari dokumen penumpang',
        'Ketik minimal 2 karakter Nomor Paspor / Identitas (mis. X7526386) atau Nama Penumpang, lalu tekan Enter atau klik Cari Data.'
      );
    }
    return lookupState.allDocs;
  } catch (err) {
    console.error('Gagal memuat Commodity Live Database:', err);
    setDbStatus('Gagal memuat database', 'err');
    renderInitialPrompt(
      'Gagal memuat TermiDash Commodity Live Database',
      'Periksa koneksi internet dan pastikan Google Sheet Commodity sudah diatur ke "Anyone with the link → Viewer".'
    );
    return [];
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

    const itemsRows = doc.items.map(it => `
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

        <details class="lookup-items-details" ${doc.items.length <= 3 ? 'open' : ''}>
          <summary class="lookup-items-summary">
            Rincian Barang (${fmtNum(doc.items.length)} item · Nilai Pabean ${fmtIDRFull(doc.totalCustomsValue)})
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

const runLookupSearch = () => {
  const qRaw = (document.getElementById('lookup-query')?.value || '').trim();
  const q = qRaw.toLowerCase();
  const mode = document.getElementById('lookup-field-mode')?.value || 'all';
  const jenis = document.getElementById('lookup-jenis')?.value || 'ALL';
  const year = document.getElementById('lookup-year')?.value || 'ALL';

  if (q.length < 2) {
    lookupState.results = [];
    renderInitialPrompt(
      'Masukkan minimal 2 karakter untuk mencari',
      'Ketik Nomor Paspor / NIK / NPWP atau Nama Penumpang pada kolom pencarian di atas.'
    );
    return;
  }

  const tokens = q.split(/\s+/).filter(Boolean);
  const filtered = lookupState.allDocs.filter(doc => {
    if (jenis !== 'ALL' && doc.jenis !== jenis) return false;
    if (year !== 'ALL' && doc.year !== year) return false;

    if (mode === 'passport') {
      return tokens.every(t => doc.passNorm.includes(t));
    }
    if (mode === 'name') {
      return tokens.every(t => doc.nameNorm.includes(t));
    }
    const combined = `${doc.passNorm} ${doc.nameNorm} ${doc.docNorm}`;
    return tokens.every(t => combined.includes(t));
  });

  lookupState.results = filtered;
  lookupState.page = 1;

  const expX = document.getElementById('lookup-export-xlsx');
  const expC = document.getElementById('lookup-export-csv');
  if (expX) expX.disabled = filtered.length === 0;
  if (expC) expC.disabled = filtered.length === 0;

  if (filtered.length === 0) {
    renderInitialPrompt(
      `Tidak ditemukan dokumen untuk "${qRaw}"`,
      'Periksa ejaan nama atau nomor paspor, atau ubah filter Jenis Dokumen / Tahun ke "Semua".'
    );
    return;
  }

  const cdCount = filtered.filter(d => d.jenis === 'CD').length;
  const pibkCount = filtered.filter(d => d.jenis === 'PIBK').length;
  const totalBayar = filtered.reduce((s, d) => s + d.totalBayar, 0);
  const totalCustoms = filtered.reduce((s, d) => s + d.totalCustomsValue, 0);
  const totalEstBm = filtered.reduce((s, d) => s + d.totalEstBm, 0);
  const totalItems = filtered.reduce((s, d) => s + d.items.length, 0);

  const uniquePax = new Map();
  for (const d of filtered) {
    const pk = `${d.passport}|${d.passengerName}`;
    if (!uniquePax.has(pk)) uniquePax.set(pk, { passport: d.passport, name: d.passengerName, count: 0 });
    uniquePax.get(pk).count++;
  }

  const sumSec = document.getElementById('lookup-summary-section');
  const sumMeta = document.getElementById('lookup-summary-meta');
  const sumGrid = document.getElementById('lookup-summary-grid');
  const chipsEl = document.getElementById('lookup-passenger-chips');
  const cntEl = document.getElementById('lookup-result-count');

  if (sumSec) sumSec.hidden = false;
  if (sumMeta) sumMeta.textContent = `Kata kunci: "${qRaw}" · ${fmtNum(uniquePax.size)} identitas · ${fmtNum(filtered.length)} dokumen`;
  if (cntEl) cntEl.textContent = `${fmtNum(filtered.length)} dokumen ditemukan (CD: ${fmtNum(cdCount)} · PIBK: ${fmtNum(pibkCount)})`;

  if (sumGrid) {
    sumGrid.innerHTML = `
      <div class="insight-card tone-info">
        <span class="insight-tag">DOKUMEN DITEMUKAN</span>
        <div class="insight-metric">${fmtNum(filtered.length)}</div>
        <div class="insight-title">${fmtNum(uniquePax.size)} identitas unik</div>
        <div class="insight-detail">CD: ${fmtNum(cdCount)} dok · PIBK: ${fmtNum(pibkCount)} dok</div>
      </div>
      <div class="insight-card tone-positive">
        <span class="insight-tag">TOTAL BAYAR TERCATAT</span>
        <div class="insight-metric">${fmtIDR(totalBayar)}</div>
        <div class="insight-title">${fmtIDRFull(totalBayar)}</div>
        <div class="insight-detail">Akumulasi Total Bayar (PIBK PATOPS)</div>
      </div>
      <div class="insight-card tone-accent">
        <span class="insight-tag">TOTAL NILAI PABEAN</span>
        <div class="insight-metric">${fmtIDR(totalCustoms)}</div>
        <div class="insight-title">${fmtNum(totalItems)} item barang</div>
        <div class="insight-detail">${fmtIDRFull(totalCustoms)}</div>
      </div>
      <div class="insight-card tone-neutral">
        <span class="insight-tag">ESTIMASI BEA MASUK</span>
        <div class="insight-metric">${fmtIDR(totalEstBm)}</div>
        <div class="insight-title">${fmtIDRFull(totalEstBm)}</div>
        <div class="insight-detail">Berdasarkan Nilai Pabean × Tarif BM HS</div>
      </div>
    `;
  }

  // Quick-narrow chips when 2..12 distinct passengers match
  if (chipsEl) {
    const paxList = Array.from(uniquePax.values()).sort((a, b) => b.count - a.count);
    if (paxList.length > 1 && paxList.length <= 12) {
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
    'Jumlah Item': d.items.length,
    'Ringkasan Barang': d.items.map(i => `${i.hsCode} ${i.desc} (${i.qty} ${i.unit})`).join('; '),
  }));

  const ws = window.XLSX.utils.json_to_sheet(rows);
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, 'Pencarian_Penumpang');
  const safeQ = (document.getElementById('lookup-query')?.value || 'hasil').trim().replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32);
  window.XLSX.writeFile(wb, `TermiDash_Penumpang_${safeQ}.${fmt}`, { bookType: fmt });
};

const clearLookupDom = () => {
  lookupState.results = [];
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
  if (!unlocked) {
    clearLookupDom();
  } else if (loadIfUnlocked || document.getElementById('tab-lookup')?.classList.contains('active')) {
    ensureDocsLoaded();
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

  // Search & filters
  document.getElementById('lookup-search-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    runLookupSearch();
  });

  let debounceTimer = null;
  document.getElementById('lookup-query')?.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(runLookupSearch, 200);
  });
  ['lookup-field-mode', 'lookup-jenis', 'lookup-year'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', runLookupSearch);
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
