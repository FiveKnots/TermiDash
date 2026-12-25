// ============================================================
// PASSENGER LOOKUP VIEW (Protected Internal Page)
// Searches passenger documents & payment details directly from
// TermiDash Commodity Live Database by passport or passenger name.
// ============================================================
import { ensureCommodityItems } from './CommodityView.js';
import { fmtIDR, fmtIDRFull, fmtNum, fmtDateID } from '../utils.js';

const AUTH_SESSION_KEY = 'termidash_lookup_session_v1';
const AUTH_SALT = 'TermiDash::Lookup::';
const AUTH_EXPECTED_HASH = 'd3da5634a17d7b61caf090f053eb086d8c3e4fd5a033487a725d04b6f4d6d10e';
const PAGE_SIZE = 15;

// Pure-JS SHA-256 (works identically on HTTPS and local HTTP previews)
function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str);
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
  const H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];

  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  for (let i = 0; i < paddedLen; i += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(i + t * 4, false);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return H.map(x => x.toString(16).padStart(8, '0')).join('');
}

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const verifyLookupCredentials = (username, password) => {
  const u = String(username || '').trim().toLowerCase();
  const p = String(password || '');
  if (!u || !p) return false;
  return sha256Hex(`${AUTH_SALT}${u}::${p}`) === AUTH_EXPECTED_HASH;
};

const isUnlocked = () => {
  try {
    return sessionStorage.getItem(AUTH_SESSION_KEY) === '1';
  } catch (_) {
    return false;
  }
};

const setUnlocked = (val) => {
  try {
    if (val) sessionStorage.setItem(AUTH_SESSION_KEY, '1');
    else sessionStorage.removeItem(AUTH_SESSION_KEY);
  } catch (_) {}
};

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
      <section class="lookup-gate-wrap" id="lookup-gate" aria-label="Autentikasi Akses Pencarian Penumpang">
        <div class="lookup-gate-card">
          <div class="lookup-gate-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
              <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
            </svg>
          </div>
          <h2 class="lookup-gate-title">Akses Terbatas — Pencarian Dokumen Penumpang</h2>
          <p class="lookup-gate-desc">Halaman ini menampilkan data identitas penumpang (Nomor Paspor &amp; Nama), nomor dokumen CD/PIBK, rincian barang, dan total bayar dari Commodity Live Database. Masuk untuk melanjutkan.</p>

          <form id="lookup-login-form" class="lookup-login-form" autocomplete="on" novalidate>
            <div class="filter-group">
              <label for="lookup-username">USERNAME</label>
              <input type="text" id="lookup-username" name="username" class="filter-input" placeholder="Masukkan username internal" autocomplete="username" required />
            </div>
            <div class="filter-group">
              <label for="lookup-password">PASSWORD</label>
              <div class="password-input-wrap">
                <input type="password" id="lookup-password" name="password" class="filter-input" placeholder="Masukkan password" autocomplete="current-password" required />
                <button type="button" class="password-toggle-btn" id="lookup-toggle-pass" aria-label="Tampilkan atau sembunyikan password" title="Tampilkan password">
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                    <circle cx="12" cy="12" r="3"/>
                  </svg>
                </button>
              </div>
            </div>
            <p id="lookup-login-error" class="lookup-error" role="alert" hidden></p>
            <button type="submit" class="btn btn-navy lookup-submit-btn">Buka Halaman Pencarian</button>
          </form>
        </div>
      </section>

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

const ensureDocsLoaded = async () => {
  if (lookupState.indexed) return lookupState.allDocs;
  if (lookupState.loading) return lookupState.allDocs;

  lookupState.loading = true;
  setDbStatus('Memuat Commodity Live DB…', '');
  renderInitialPrompt(
    'Memuat TermiDash Commodity Live Database…',
    'Mohon tunggu beberapa detik, data dokumen penumpang CD & PIBK sedang disiapkan.'
  );

  try {
    const commItems = await ensureCommodityItems(false);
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

const syncGateVisibility = () => {
  const gate = document.getElementById('lookup-gate');
  const workspace = document.getElementById('lookup-workspace');
  const unlocked = isUnlocked();
  if (gate) gate.hidden = unlocked;
  if (workspace) workspace.hidden = !unlocked;
  if (unlocked) {
    ensureDocsLoaded();
  }
};

const wireLookupControls = () => {
  if (lookupState.wired) return;
  lookupState.wired = true;

  // Login form
  document.getElementById('lookup-login-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const uEl = document.getElementById('lookup-username');
    const pEl = document.getElementById('lookup-password');
    const errEl = document.getElementById('lookup-login-error');

    if (verifyLookupCredentials(uEl?.value, pEl?.value)) {
      if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
      if (pEl) pEl.value = '';
      setUnlocked(true);
      syncGateVisibility();
      setTimeout(() => document.getElementById('lookup-query')?.focus(), 80);
    } else {
      if (errEl) {
        errEl.textContent = 'Username atau password tidak sesuai. Silakan periksa kembali.';
        errEl.hidden = false;
      }
      pEl?.focus();
    }
  });

  // Show/hide password toggle
  document.getElementById('lookup-toggle-pass')?.addEventListener('click', () => {
    const pEl = document.getElementById('lookup-password');
    if (!pEl) return;
    pEl.type = pEl.type === 'password' ? 'text' : 'password';
  });

  // Lock / logout
  document.getElementById('lookup-logout-btn')?.addEventListener('click', () => {
    setUnlocked(false);
    lookupState.results = [];
    const qEl = document.getElementById('lookup-query');
    if (qEl) qEl.value = '';
    syncGateVisibility();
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
  syncGateVisibility();
};

export const openPassengerLookup = () => {
  wireLookupControls();
  syncGateVisibility();
};
