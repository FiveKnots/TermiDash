/**
 * TermiDash — Cleaner.gs
 * ---------------------------------------------------------------------------
 * Pure data-cleaning functions (NO SpreadsheetApp / Apps Script APIs here) so
 * they can be unit-tested in Node.js as well as run inside Google Apps Script.
 *
 * This is a 1:1 port of the rules used to build "TermiDash Live Database 2026"
 * from the raw admin sheets (LPH SMT 1 / SMT 2):
 *   - Date parsing (DD/MM/YYYY) + Tgl Dokumen typo fixes (year / swapped DD-MM)
 *   - Indonesian number parsing ("Rp19.236.000,00" -> 19236000)
 *   - Nomor Dokumen, Jenis Dokumen and BPPM/BILLING typo normalisation
 *   - Jenis Split / Bank normalisation
 *   - Deduplication on (BPPM + amounts) and (BPPM + Nomor Dokumen + PPN)
 *
 * Input rows are the raw admin "MASTER" rows (display values, column order):
 *   0 Tgl Laporan | 1 Tgl Dokumen | 2 Nomor Dokumen | 3 Nomor BPPM/BILLING |
 *   4 Jenis Dokumen | 5 BM | 6 PPN | 7 PPH | 8 BK | 9 Split | 10 Jenis Split |
 *   11 Jumlah | 12 Keterangan | 13 Petugas Penetapan | 14 Bank |
 *   15 Admin Input | 16 Lokasi | (17+ ignored: KETERANGAN, Nama Penumpang,
 *   Nomor Paspor — personal data is intentionally NOT copied to the Live DB)
 */

var TD_CLEAN_HEADERS = [
  'Tgl Laporan', 'Tgl Dokumen', 'Nomor Dokumen', 'Nomor BPPM/BILLING',
  'Jenis Dokumen', 'BM', 'PPN', 'PPH', 'BK', 'Split', 'Jenis Split', 'Jumlah',
  'Keterangan', 'Petugas Penetapan', 'Bank', 'Admin Input', 'Lokasi'
];

/** BPPM value produced by Excel scientific-notation truncation; never a dedup key. */
var TD_BAD_BPPM = '640261000000000';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function tdStr_(v) {
  if (v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return tdDateToIso_(v);
  return String(v);
}

function tdPad_(n, width) {
  var s = String(n);
  while (s.length < width) s = '0' + s;
  return s;
}

/** Python-compatible round(): round half to even (banker's rounding). */
function tdRoundHalfEven_(x) {
  var r = Math.round(x);
  var diff = Math.abs(x % 1);
  if (Math.abs(diff - 0.5) < 1e-9) {
    var f = Math.floor(x);
    r = (f % 2 === 0) ? f : f + 1;
  }
  return r === 0 ? 0 : r; // avoid -0
}

// ---------------------------------------------------------------------------
// Dates — internal representation is {y, m, d}; output is ISO "YYYY-MM-DD"
// ---------------------------------------------------------------------------

function tdIsValidYmd_(y, m, d) {
  if (!(y > 0 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
  var dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function tdYmdToIso_(o) {
  return tdPad_(o.y, 4) + '-' + tdPad_(o.m, 2) + '-' + tdPad_(o.d, 2);
}

function tdDateToIso_(dt) {
  // Used only if a real Date object slips in (getValues); assumes script TZ.
  return tdPad_(dt.getFullYear(), 4) + '-' + tdPad_(dt.getMonth() + 1, 2) + '-' + tdPad_(dt.getDate(), 2);
}

function tdYmdToDays_(o) {
  return Math.round(Date.UTC(o.y, o.m - 1, o.d) / 86400000);
}

/**
 * Parse admin date strings. Accepts DD/MM/YYYY, D/M/YYYY, DD-MM-YYYY and
 * ISO YYYY-MM-DD. Returns {y, m, d} or null.
 */
function tdParseDate_(v) {
  var s = tdStr_(v).trim();
  if (!s) return null;
  var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  var y, mo, d;
  if (m) {
    y = +m[1]; mo = +m[2]; d = +m[3];
  } else {
    m = s.match(/^\s*(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{4})\s*$/);
    if (!m) return null;
    d = +m[1]; mo = +m[2]; y = +m[3];
  }
  if (!tdIsValidYmd_(y, mo, d)) return null;
  return { y: y, m: mo, d: d };
}

/** Shift an ISO date string by N days. */
function tdShiftIso_(iso, days) {
  var p = iso.split('-');
  var dt = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + days));
  return tdPad_(dt.getUTCFullYear(), 4) + '-' + tdPad_(dt.getUTCMonth() + 1, 2) + '-' + tdPad_(dt.getUTCDate(), 2);
}

/** Fix common typos in Tgl Dokumen relative to Tgl Laporan. */
function tdFixTglDokumen_(lap, dok, stats) {
  // Legitimate December document from prior year reported in early January
  if (dok.y === lap.y - 1 && dok.m === 12) return dok;
  // Year typo (prior year) reported in same month of current year
  if (dok.y === lap.y - 1 && dok.m === lap.m && tdIsValidYmd_(lap.y, dok.m, dok.d)) {
    tdCount_(stats, 'fix_tgl_dok_year_prev_to_curr');
    return { y: lap.y, m: dok.m, d: dok.d };
  }
  // Year typo (next year) reported in same month of current year
  if (dok.y === lap.y + 1 && dok.m === lap.m && tdIsValidYmd_(lap.y, dok.m, dok.d)) {
    tdCount_(stats, 'fix_tgl_dok_year_next_to_curr');
    return { y: lap.y, m: dok.m, d: dok.d };
  }
  var same = dok.y === lap.y && dok.m === lap.m && dok.d === lap.d;
  // Swapped DD/MM (US format) -> equals Tgl Laporan
  if (dok.y === lap.y && dok.d === lap.m && dok.m === lap.d && !same) {
    tdCount_(stats, 'fix_tgl_dok_swapped_dd_mm');
    return { y: lap.y, m: lap.m, d: lap.d };
  }
  // Swapped DD/MM that lands in the future: use swapped value if 0..7 days before report
  if (tdYmdToDays_(dok) > tdYmdToDays_(lap) && dok.y === lap.y && dok.d <= 12) {
    if (tdIsValidYmd_(dok.y, dok.d, dok.m)) {
      var swapped = { y: dok.y, m: dok.d, d: dok.m };
      var diff = tdYmdToDays_(lap) - tdYmdToDays_(swapped);
      if (diff >= 0 && diff <= 7) {
        tdCount_(stats, 'fix_tgl_dok_swapped_dd_mm_future');
        return swapped;
      }
    }
  }
  return dok;
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

/**
 * Parse Indonesian-formatted integers: "Rp19.236.000,00", "0,00", "1500000",
 * "-" or "" -> 0. Returns {value, ok}. When ok=false a best-effort value is
 * returned (digits only) and the caller should record a warning.
 */
function tdParseIdInt_(v) {
  if (typeof v === 'number') return { value: tdRoundHalfEven_(v), ok: true };
  var s = tdStr_(v).trim();
  if (s === '' || s === '-') return { value: 0, ok: true };
  var s2 = s.replace(/^Rp\.?\s*/i, '');
  if (/^-?\d{1,3}(\.\d{3})*(,\d+)?$/.test(s2)) {
    return { value: tdRoundHalfEven_(parseFloat(s2.replace(/\./g, '').replace(',', '.'))), ok: true };
  }
  if (/^-?\d+(,\d+)?$/.test(s2)) {
    return { value: tdRoundHalfEven_(parseFloat(s2.replace(',', '.'))), ok: true };
  }
  if (/^-?\d+(\.\d+)?$/.test(s2)) {
    return { value: tdRoundHalfEven_(parseFloat(s2)), ok: true };
  }
  // Fallback: drop everything after a decimal comma, keep digits only
  var intPart = s2.split(',')[0].replace(/[^\d\-]/g, '');
  var n = parseInt(intPart, 10);
  return { value: isNaN(n) ? 0 : n, ok: false };
}

// ---------------------------------------------------------------------------
// Nomor Dokumen / Jenis Dokumen / BPPM
// ---------------------------------------------------------------------------

function tdReplaceGreek_(s) {
  return s.replace(/\u039A/g, 'K').replace(/\u03A4/g, 'T').replace(/\u0397/g, 'H');
}

function tdPrelimDoc_(raw) {
  return tdReplaceGreek_(tdStr_(raw).replace(/[\r\n]+/g, '').trim().toUpperCase());
}

function tdFixNomorDokumen_(raw, jenis, pph, stats, yearOpt) {
  var year = String(yearOpt || 2027);
  var yearLastDigit = year.slice(-1);
  var doc = tdStr_(raw).replace(/[\r\n]+/g, '').trim();
  var g = tdReplaceGreek_(doc);
  if (g !== doc) { tdCount_(stats, 'fix_nodok_greek_homoglyph'); doc = g; }
  if (doc !== doc.toUpperCase()) { tdCount_(stats, 'fix_nodok_case'); doc = doc.toUpperCase(); }

  var before = doc;
  doc = doc.split('/CD17/').join('/CD/');
  doc = doc.split('/T 3/').join('/T3/');
  doc = doc.replace(/\/SH(20\d{2})$/, '/SH/$1');
  doc = doc.replace(/\/CD\/BCSH\/(20\d{2})$/, '/CD/BCSH/SH/$1');
  if (/\/050100\/202$/.test(doc)) doc = doc + yearLastDigit;
  if (doc !== before) tdCount_(stats, 'fix_nodok_typo');

  var m = doc.match(/^(\d{5})(\/CD\/(?:T2F|T3|BCSH)\/SH\/20\d{2})$/);
  if (m) { doc = '0' + m[1] + m[2]; tdCount_(stats, 'fix_nodok_pad6_cd'); }

  m = doc.match(/^(\d{6})\/CD\/HKT\/050100\/20\d{2}$/);
  if (m && jenis === 'PIBK' && pph > 0) { doc = m[1]; tdCount_(stats, 'fix_nodok_pibk_strip_hkt_suffix'); }

  if (jenis === 'PIBK' && /^\d{5}$/.test(doc)) { doc = tdPad_(doc, 6); tdCount_(stats, 'fix_nodok_pad6_pibk'); }

  if (jenis === 'IMEI' && /^\d{5}$/.test(doc)) {
    doc = tdPad_(doc, 6) + '/CD/HKT/050100/' + year;
    tdCount_(stats, 'fix_nodok_imei_expand_short');
  }
  return doc;
}

function tdFixJenisDokumen_(raw, doc, pph, ppn, stats) {
  var jenis = tdStr_(raw).trim().toUpperCase();
  if (jenis === 'CD' && /^\d{6}$/.test(doc) && pph > 0) { tdCount_(stats, 'fix_jenis_cd_to_pibk'); return 'PIBK'; }
  if (jenis === 'CD' && doc.indexOf('/CD/HKT/') >= 0 && ppn % 1000 !== 0) { tdCount_(stats, 'fix_jenis_cd_to_imei'); return 'IMEI'; }
  if (jenis === 'IMEI' && /^\d{6}$/.test(doc) && pph > 0) { tdCount_(stats, 'fix_jenis_imei_to_pibk'); return 'PIBK'; }
  if (jenis === 'PIBK' && /\/CD\/(?:T3|T2F|BCSH)\/SH\//.test(doc) && pph === 0) { tdCount_(stats, 'fix_jenis_pibk_to_cd'); return 'CD'; }
  if (jenis === 'IMEI' && /\/CD\/(?:T3|T2F|BCSH)\/SH\//.test(doc) && ppn % 1000 === 0) { tdCount_(stats, 'fix_jenis_imei_to_cd'); return 'CD'; }
  return jenis;
}

function tdFixBppm_(raw, stats, yearOpt) {
  var year = String(yearOpt || 2027);
  var b = tdStr_(raw).replace(/[\r\n]+/g, '').trim().toUpperCase();
  var before = b;
  b = b.replace(/^(2\d)020100([A-L])/, '$1050100$2');
  b = b.replace(/^(2\d)(?:6050100|0540100|5050100|05010100|0500100|0501000)([A-L])/, '$1050100$2');
  b = b.replace(/^(2\d)0501([A-L]\d{7})$/, '$1050100$2');
  b = b.replace(/^(2\d)050100BB(\d{7})$/, '$1050100B$2');
  var m = b.match(/^(2\d050100[A-L])(\d{4,6})$/);
  if (m && (m[2].length === 4 || (m[2].length === 6 && m[2].indexOf('000') !== 0))) {
    b = m[1] + tdPad_(m[2], 7);
  }
  m = b.match(/^(2\d050100[A-L])0(\d{7})$/);
  if (m) b = m[1] + m[2];
  b = b.replace(/(\/BPPM\/HKT\/)(20\d{2})\d$/, '$1$2');
  b = b.replace(/(\/BPPM\/HKT\/)202$/, '$1' + year);
  m = b.match(/^(\d{5})(\/BPPM\/HKT\/20\d{2})$/);
  if (m) b = tdPad_(m[1], 6) + m[2];
  b = b.replace(/^(\d{6})\/BPPM\/HKT\/050100\/(20\d{2})$/, '$1/BPPM/HKT/$2');
  if (b !== before) tdCount_(stats, 'fix_bppm_format_typo');
  return b;
}

/** Returns [splitValue (number or ''), jenisSplit]. */
function tdCleanSplit_(splitRaw, jsplitRaw, stats, warnings) {
  var s = tdStr_(splitRaw).trim();
  var js = tdStr_(jsplitRaw).trim();
  if (/[\r\n]/.test(s)) {
    // Multi-line split (e.g. "EDC 94.739.000\nQRIS 20.000.000"): sum the amounts.
    tdCount_(stats, 'fix_split_multiline');
    var total = 0, parts = [];
    s.split(/[\r\n]+/).forEach(function (line) {
      var t = line.trim();
      if (!t) return;
      var nm = t.match(/(?:Rp\.?\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?)/i);
      if (nm) total += tdParseIdInt_(nm[1]).value;
      parts.push(t);
    });
    warnings.push('Split multi-baris digabung: ' + parts.join(' + '));
    return [total, parts.join(' + ').toUpperCase()];
  }
  var sNum = '';
  if (s !== '') {
    var p = tdParseIdInt_(s);
    if (!p.ok) warnings.push('Split tidak valid: "' + s + '"');
    sNum = p.value;
  }
  var jsUp = js.toUpperCase();
  if (jsUp === 'EDC MANDIRI') jsUp = 'EDC';
  if (jsUp !== js) tdCount_(stats, 'fix_jenis_split');
  return [sNum, jsUp];
}

function tdCount_(stats, key) {
  if (!stats) return;
  stats[key] = (stats[key] || 0) + 1;
}

// ---------------------------------------------------------------------------
// Row cleaning
// ---------------------------------------------------------------------------

/**
 * Clean ONE raw admin row.
 * @return {{row: Array}|{skip: string}} cleaned 17-col row, or skip reason.
 *   `warnings` (array) receives human-readable warning strings.
 */
function tdCleanRow_(raw, stats, warnings, ref) {
  var r = [];
  for (var i = 0; i < 17; i++) r.push(raw && i < raw.length ? raw[i] : '');

  if (!tdStr_(r[2]).trim() && !tdStr_(r[4]).trim()) return { skip: 'empty' };

  var lap = tdParseDate_(r[0]);
  if (!lap) { warnings.push(ref + ': Tgl Laporan tidak valid "' + tdStr_(r[0]) + '" (baris dilewati)'); return { skip: 'bad_date' }; }
  var dokRaw = tdParseDate_(r[1]);
  var dok;
  if (!dokRaw) {
    warnings.push(ref + ': Tgl Dokumen tidak valid "' + tdStr_(r[1]) + '" -> diisi Tgl Laporan');
    dok = lap;
  } else {
    dok = tdFixTglDokumen_(lap, dokRaw, stats);
  }

  var nums = [5, 6, 7, 8, 11].map(function (idx) {
    var p = tdParseIdInt_(r[idx]);
    if (!p.ok) warnings.push(ref + ': angka tidak valid di kolom ' + TD_CLEAN_HEADERS[idx] + ' "' + tdStr_(r[idx]) + '"');
    return p.value;
  });
  var bm = nums[0], ppn = nums[1], pph = nums[2], bk = nums[3], jml = nums[4];
  if (bm + ppn + pph + bk !== jml) {
    warnings.push(ref + ': BM+PPN+PPH+BK (' + (bm + ppn + pph + bk) + ') != Jumlah (' + jml + ')');
    tdCount_(stats, 'warn_sum_mismatch');
  }

  var docYear = dok.y || lap.y;
  var bppm = tdFixBppm_(r[3], stats, docYear);
  var petugas = tdStr_(r[13]).trim().toUpperCase();
  var jenis = tdFixJenisDokumen_(r[4], tdPrelimDoc_(r[2]), pph, ppn, stats);
  var doc = tdFixNomorDokumen_(r[2], jenis, pph, stats, docYear);
  var sp = tdCleanSplit_(r[9], r[10], stats, warnings);
  var ket = tdStr_(r[12]).trim().toUpperCase();
  var bank = tdStr_(r[14]).trim().toUpperCase();
  if (bank === '') bank = '-';
  var admin = tdStr_(r[15]).trim().toUpperCase();
  var lokasi = tdStr_(r[16]).trim().toUpperCase();

  return {
    row: [
      tdYmdToIso_(lap), tdYmdToIso_(dok), doc, bppm, jenis,
      bm, ppn, pph, bk, sp[0], sp[1], jml,
      ket, petugas, bank, admin, lokasi
    ]
  };
}

// ---------------------------------------------------------------------------
// Dedup
// ---------------------------------------------------------------------------

/** Returns [keyFin, keyDocPpn] for a CLEAN 17-col row, or null if BPPM not usable. */
function tdDedupKeys_(row) {
  var bppm = tdStr_(row[3]).trim();
  if (!bppm || bppm === '-' || bppm === TD_BAD_BPPM) return null;
  var n = function (v) { return String(Number(v) || 0); };
  var jenis = tdStr_(row[4]).trim();
  return [
    ['F', bppm, jenis, n(row[5]), n(row[6]), n(row[7]), n(row[8]), n(row[11])].join('|'),
    ['D', bppm, tdStr_(row[2]).trim(), jenis, n(row[6])].join('|')
  ];
}

/** Build a dedup "seen" set from existing clean rows (e.g. Live DB rows of other dates). */
function tdBuildSeenKeys(cleanRows) {
  var seen = {};
  for (var i = 0; i < cleanRows.length; i++) {
    var k = tdDedupKeys_(cleanRows[i]);
    if (k) { seen[k[0]] = true; seen[k[1]] = true; }
  }
  return seen;
}

/** Sort: Tgl Laporan asc, Jumlah desc, Nomor Dokumen asc (same as Live DB). */
function tdSortRows(rows) {
  return rows.sort(function (a, b) {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[11] !== b[11]) return b[11] - a[11];
    return a[2] < b[2] ? -1 : (a[2] > b[2] ? 1 : 0);
  });
}

/**
 * Clean + dedup raw admin rows.
 * @param {Array<Array>} rawRows  raw admin rows (no header)
 * @param {Object} opts
 *   - dates: {'YYYY-MM-DD': true} only keep rows whose Tgl Laporan is in this set (optional)
 *   - seen:  dedup key set from existing data (tdBuildSeenKeys); mutated
 *   - firstRowNumber: sheet row number of rawRows[0] (for warning refs)
 * @return {{rows: Array<Array>, byDate: Object, stats: Object, warnings: Array<string>, duplicates: Array<string>}}
 */
function tdCleanAndDedup(rawRows, opts) {
  opts = opts || {};
  var dates = opts.dates || null;
  var seen = opts.seen || {};
  var base = opts.firstRowNumber || 2;
  var stats = {}, warnings = [], duplicates = [], out = [];

  for (var i = 0; i < rawRows.length; i++) {
    var raw = rawRows[i];
    if (dates) {
      // Fast pre-filter on Tgl Laporan before full cleaning
      var pd = tdParseDate_(raw[0]);
      if (!pd || !dates[tdYmdToIso_(pd)]) continue;
    }
    var ref = 'Baris ' + (base + i);
    var res = tdCleanRow_(raw, stats, warnings, ref);
    if (res.skip) { tdCount_(stats, 'skip_' + res.skip); continue; }
    var row = res.row;
    var keys = tdDedupKeys_(row);
    if (keys) {
      if (seen[keys[0]]) {
        tdCount_(stats, 'dedup_same_bppm_and_amounts');
        duplicates.push(ref + ': ' + row[3] + ' / ' + row[2] + ' (Jumlah ' + row[11] + ')');
        continue;
      }
      if (seen[keys[1]]) {
        tdCount_(stats, 'dedup_same_bppm_doc_ppn');
        duplicates.push(ref + ': ' + row[3] + ' / ' + row[2] + ' (PPN ' + row[6] + ')');
        continue;
      }
      seen[keys[0]] = true;
      seen[keys[1]] = true;
    }
    out.push(row);
  }

  tdSortRows(out);
  var byDate = {};
  out.forEach(function (row) {
    if (!byDate[row[0]]) byDate[row[0]] = { rows: [], total: 0 };
    byDate[row[0]].rows.push(row);
    byDate[row[0]].total += row[11];
  });
  return { rows: out, byDate: byDate, stats: stats, warnings: warnings, duplicates: duplicates };
}

// Node.js test support (ignored by Apps Script)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    TD_CLEAN_HEADERS: TD_CLEAN_HEADERS,
    tdCleanAndDedup: tdCleanAndDedup,
    tdBuildSeenKeys: tdBuildSeenKeys,
    tdSortRows: tdSortRows,
    tdParseIdInt_: tdParseIdInt_,
    tdParseDate_: tdParseDate_,
    tdShiftIso_: tdShiftIso_,
    tdDedupKeys_: tdDedupKeys_
  };
}
