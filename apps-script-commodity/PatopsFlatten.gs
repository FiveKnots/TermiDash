/**
 * TermiDash Commodity — PatopsFlatten.gs
 * ---------------------------------------------------------------------------
 * Pure helper & transformation functions (NO Apps Script APIs here) so they
 * can be unit-tested in Node.js and shared cleanly inside Apps Script.
 *
 * Produces the exact 25-column unified schema used by:
 *   - "TermiDash Commodity Live Database" (tab COMMODITY)
 *   - scripts/patops_commodity_sync.py
 *   - js/views/CommodityView.js
 */

var TDC_HEADERS = [
  'Jenis Dokumen', 'No Dokumen', 'Tanggal', 'Lokasi', 'Nama', 'Identitas',
  'Kebangsaan', 'No Flight', 'Airline', 'Pelabuhan Asal', 'Kode Asal',
  'Pelabuhan Tujuan', 'Tgl Kedatangan', 'Status Akhir', 'No BPPM',
  'HS Code', 'Uraian Barang', 'Qty', 'Satuan', 'Nilai Pabean',
  'Pembebasan (USD)', 'BM Tarif (%)', 'Total Bayar',
  'Petugas Penetapan', 'NIP Petugas'
];

function tdcCleanText_(v, fallback) {
  var def = (fallback === undefined) ? '-' : fallback;
  if (v === null || v === undefined) return def;
  var s = String(v).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s : def;
}

function tdcCleanNum_(v, fallback) {
  var def = (fallback === undefined) ? 0 : fallback;
  if (v === null || v === undefined || v === '') return def;
  var n = Number(v);
  return isNaN(n) ? def : n;
}

function tdcCleanInt_(v, fallback) {
  return Math.round(tdcCleanNum_(v, fallback));
}

function tdcPad_(n, w) {
  var s = String(n);
  while (s.length < w) s = '0' + s;
  return s;
}

/** Shift an ISO date string ('YYYY-MM-DD') by N days. */
function tdcShiftIso_(iso, days) {
  var p = iso.split('-');
  var dt = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + days));
  return tdcPad_(dt.getUTCFullYear(), 4) + '-' + tdcPad_(dt.getUTCMonth() + 1, 2) + '-' + tdcPad_(dt.getUTCDate(), 2);
}

/** Normalize PATOPS date string to 'YYYY-MM-DD' or ''. */
function tdcIsoDate_(v) {
  var s = tdcCleanText_(v, '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

/**
 * Parse Set-Cookie headers from UrlFetchApp getAllHeaders() into a cookie jar object.
 * Handles both String (single cookie) and Array<String> (multiple cookies).
 */
function tdcMergeSetCookies_(allHeaders, jar) {
  if (!allHeaders) return jar;
  var raw = null;
  for (var k in allHeaders) {
    if (Object.prototype.hasOwnProperty.call(allHeaders, k) && k.toLowerCase() === 'set-cookie') {
      raw = allHeaders[k];
      break;
    }
  }
  if (!raw) return jar;
  var list = Array.isArray(raw) ? raw : [raw];
  for (var i = 0; i < list.length; i++) {
    var firstPart = String(list[i]).split(';')[0];
    var eq = firstPart.indexOf('=');
    if (eq > 0) {
      var name = firstPart.slice(0, eq).trim();
      var val = firstPart.slice(eq + 1).trim();
      if (name) jar[name] = val;
    }
  }
  return jar;
}

function tdcCookieHeader_(jar) {
  var parts = [];
  for (var k in jar) {
    if (Object.prototype.hasOwnProperty.call(jar, k)) {
      parts.push(k + '=' + jar[k]);
    }
  }
  return parts.join('; ');
}

/**
 * Build a stable upsert key for a document row (23-col array or [jenis, noDok, tgl, _, nama, identitas]).
 * Uses (Jenis, No Dokumen) when No Dokumen is valid, or fallback composite key when No Dokumen is '-'.
 */
function tdcRowDocKey_(row) {
  var jenis = tdcCleanText_(row[0], '').toUpperCase();
  var noDok = tdcCleanText_(row[1], '-');
  if (noDok && noDok !== '-') {
    return jenis + '|' + noDok;
  }
  return jenis + '|-|' + tdcIsoDate_(row[2]) + '|' + tdcCleanText_(row[4], '-').toUpperCase() + '|' + tdcCleanText_(row[5], '-').toUpperCase();
}

/**
 * Extract Petugas Penetapan (Nama + NIP) from PATOPS item.status.data array.
 * Prioritizes status === 'PENETAPAN'; falls back to latest status entry with user.data.
 */
function tdcExtractOfficer_(item) {
  var stList = (item && item.status && Array.isArray(item.status.data)) ? item.status.data : [];
  var chosen = null;
  var fallback = null;
  for (var i = 0; i < stList.length; i++) {
    var st = stList[i];
    if (!st || !st.user || !st.user.data) continue;
    var u = st.user.data;
    var nm = tdcCleanText_(u.name || u.username, '');
    if (!nm) continue;
    if (!fallback) fallback = u;
    if (String(st.status || '').trim().toUpperCase() === 'PENETAPAN') {
      chosen = u;
      break;
    }
  }
  var target = chosen || fallback;
  if (!target) return { name: '-', nip: '-' };
  return {
    name: tdcCleanText_(target.name || target.username, '-').toUpperCase(),
    nip: tdcCleanText_(target.nip, '-')
  };
}

/**
 * Flatten raw PATOPS API items (from /cd or /pibk) into clean 25-column rows.
 * @param {string} endpoint  'cd' or 'pibk'
 * @param {Array<Object>} apiItems  array from response.data
 * @param {Object} opts  { minDate: 'YYYY-MM-DD', maxDate: 'YYYY-MM-DD', seenDocs: {} }
 * @return {{rows: Array<Array>, docsKept: number, docsSkippedFuture: number, docsSkippedOld: number, oldestIso: string}}
 */
function tdcFlattenApiItems(endpoint, apiItems, opts) {
  opts = opts || {};
  var isCd = endpoint === 'cd';
  var jenis = isCd ? 'CD' : 'PIBK';
  var minDate = opts.minDate || '';
  var maxDate = opts.maxDate || '';
  var seenDocs = opts.seenDocs || {};

  var rows = [];
  var docsKept = 0;
  var docsSkippedFuture = 0;
  var docsSkippedOld = 0;
  var oldestIso = '';

  for (var i = 0; i < (apiItems || []).length; i++) {
    var item = apiItems[i];
    if (!item) continue;

    var tglIso = tdcIsoDate_(item.tgl_dok);
    if (tglIso && tglIso >= '2020-01-01') {
      if (!oldestIso || tglIso < oldestIso) oldestIso = tglIso;
    }

    if (maxDate && tglIso && tglIso > maxDate) {
      docsSkippedFuture++;
      continue;
    }
    if (minDate && (!tglIso || tglIso < minDate)) {
      docsSkippedOld++;
      continue;
    }

    var idKey = jenis + '#' + String(item.id);
    if (seenDocs[idKey]) continue;
    seenDocs[idKey] = true;
    docsKept++;

    var personObj = ((isCd ? item.penumpang : item.importir) || {}).data || {};
    var negaraObj = (personObj.negara || {}).data || {};
    var asalObj = (item.pelabuhan_asal || {}).data || {};
    var tujuanObj = (item.pelabuhan_tujuan || {}).data || {};
    var bppmObj = (item.bppm || {}).data || {};
    var officerObj = tdcExtractOfficer_(item);

    var lokasi = '-';
    if (item.lokasi && typeof item.lokasi === 'object') {
      var ld = item.lokasi.data || {};
      lokasi = tdcCleanText_(ld.kode || ld.nama, '-').toUpperCase();
    } else {
      lokasi = tdcCleanText_(item.lokasi, '-').toUpperCase();
    }

    var noDok = tdcCleanText_(item.nomor_lengkap, '-');
    var tgl = tglIso || tdcCleanText_(item.tgl_dok, '-');
    var nama = tdcCleanText_(personObj.nama, '-').toUpperCase();
    var identitas = tdcCleanText_(personObj.no_paspor || personObj.nik || personObj.npwp || item.npwp, '-').toUpperCase();
    var kebangsaan = tdcCleanText_(negaraObj.uraian || personObj.kebangsaan, '-');
    var flight = tdcCleanText_(item.no_flight, '-').toUpperCase();
    var airline = tdcCleanText_(item.kd_airline, '').toUpperCase();
    if (!airline && flight !== '-' && /^[A-Z]{2}/.test(flight)) {
      airline = flight.slice(0, 2);
    }
    if (!airline) airline = '-';

    var namaAsal = tdcCleanText_(asalObj.nama || item.kd_pelabuhan_asal, '-');
    var kdAsal = tdcCleanText_(asalObj.kode || item.kd_pelabuhan_asal, '-').toUpperCase();
    var namaTujuan = tdcCleanText_(tujuanObj.nama || item.kd_pelabuhan_tujuan, '-');
    var tglDatang = tdcIsoDate_(item.tgl_kedatangan) || tdcCleanText_(item.tgl_kedatangan, '-');
    var statusAkhir = tdcCleanText_((item.last_status || {}).status, '-').toUpperCase();
    var noBppm = tdcCleanText_(bppmObj.nomor_lengkap, '-').toUpperCase();
    var totalBayar = tdcCleanInt_(item.total_bayar, 0);

    var details = ((item.details || {}).data) || [];
    if (details.length === 0) {
      rows.push([
        jenis, noDok, tgl, lokasi, nama, identitas, kebangsaan,
        flight, airline, namaAsal, kdAsal, namaTujuan,
        tglDatang, statusAkhir, noBppm, '-', '-', 0, '-',
        0, isCd ? tdcCleanNum_(item.pembebasan, 0) : 0, 0, totalBayar,
        officerObj.name, officerObj.nip
      ]);
      continue;
    }

    var seenDet = {};
    for (var j = 0; j < details.length; j++) {
      var d = details[j];
      if (!d) continue;
      if (d.id !== undefined && d.id !== null) {
        if (seenDet[d.id]) continue;
        seenDet[d.id] = true;
      }

      var hsObj = (d.hs || {}).data || {};
      var satObj = (d.satuan || {}).data || {};
      var kemObj = (d.kemasan || {}).data || {};

      var hsCode = tdcCleanText_(hsObj.raw_code || hsObj.kode, '-');
      var uraian = tdcCleanText_(d.uraian, '-');

      var qtyRaw = d.jumlah_satuan;
      var sat = tdcCleanText_(satObj.kode || d.jenis_satuan, '');
      if (qtyRaw === null || qtyRaw === undefined || tdcCleanNum_(qtyRaw, 0) <= 0) {
        qtyRaw = d.jumlah_kemasan;
        if (!sat) sat = tdcCleanText_(kemObj.kode || d.jenis_kemasan, 'PK');
      }
      var qty = tdcCleanNum_(qtyRaw, 1);
      sat = (sat || 'PK').toUpperCase();

      var nilaiPabean = tdcCleanInt_(d.nilai_pabean, 0);
      var pembebasan = tdcCleanNum_(d.pembebasan, 0);
      var bmTarif = tdcCleanNum_(hsObj.bm_tarif, 0);

      rows.push([
        jenis, noDok, tgl, lokasi, nama, identitas, kebangsaan,
        flight, airline, namaAsal, kdAsal, namaTujuan,
        tglDatang, statusAkhir, noBppm, hsCode, uraian, qty, sat,
        nilaiPabean, pembebasan, bmTarif, j === 0 ? totalBayar : 0,
        officerObj.name, officerObj.nip
      ]);
    }
  }

  return {
    rows: rows,
    docsKept: docsKept,
    docsSkippedFuture: docsSkippedFuture,
    docsSkippedOld: docsSkippedOld,
    oldestIso: oldestIso
  };
}

/** Sort rows newest first: Tanggal desc, Jenis desc, No Dokumen desc. */
function tdcSortRowsDesc(rows) {
  return rows.sort(function (a, b) {
    if (a[2] !== b[2]) return a[2] > b[2] ? -1 : 1;
    if (a[0] !== b[0]) return a[0] > b[0] ? -1 : 1;
    return a[1] > b[1] ? -1 : (a[1] < b[1] ? 1 : 0);
  });
}

// Node.js test export (ignored in Apps Script)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    TDC_HEADERS: TDC_HEADERS,
    tdcShiftIso_: tdcShiftIso_,
    tdcIsoDate_: tdcIsoDate_,
    tdcMergeSetCookies_: tdcMergeSetCookies_,
    tdcCookieHeader_: tdcCookieHeader_,
    tdcRowDocKey_: tdcRowDocKey_,
    tdcExtractOfficer_: tdcExtractOfficer_,
    tdcFlattenApiItems: tdcFlattenApiItems,
    tdcSortRowsDesc: tdcSortRowsDesc
  };
}
