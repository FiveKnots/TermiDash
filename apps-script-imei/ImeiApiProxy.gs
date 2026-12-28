/**
 * TermiDash IMEI — ImeiApiProxy.gs
 * ---------------------------------------------------------------------------
 * Private Backend API Proxy + Chunked Excel Upload/Merge Engine untuk
 * spreadsheet "TermiDash IMEI Live Database" (Restricted / Private).
 *
 * Fitur:
 *   1. Spreadsheet tetap RESTRICTED (Private — hanya pemilik/admin).
 *   2. Autentikasi server-side via Script Properties + token sesi HMAC-SHA256
 *      berumur 8 jam + rate-limit anti brute-force + tab privat AUDIT_LOG.
 *   3. Upload Excel per-chunk dari web (upload_start -> upload_chunk ->
 *      upload_commit) yang otomatis:
 *        - Merge anti-duplikat (atau Replace) ke DATA REKAM IMEI (13 kolom)
 *          dan DATA PENETAPAN REGIM (29 kolom), termasuk menjaga unit kembar
 *          dalam 1 QR Code dan leading zero kolom identitas/dokumen.
 *        - Menghitung ulang & memperbarui tab REKAP secara otomatis.
 *        - Membangun Drive Fast Index (.json.gz) privat agar semua perangkat
 *          (HP/laptop lain) langsung sinkron dalam ~1-2 detik.
 *   4. Versioned sync: klien cek `meta` (~500 byte); bila versi server sama
 *      dengan IndexedDB lokal, tidak perlu mengunduh ulang data.
 */

var TDI_CONFIG = {
  SPREADSHEET_ID: '1SxWVj34vsLG1CSLbE79u_GdlKboQOxKjJhQCoHICaps',
  REKAM_SHEET: 'DATA REKAM IMEI',
  PENETAPAN_SHEET: 'DATA PENETAPAN REGIM',
  REKAP_SHEET: 'REKAP',
  AUDIT_SHEET: 'AUDIT_LOG',
  TIMEZONE: 'Asia/Jakarta',
  WIB_OFFSET_MS: 7 * 3600 * 1000,
  TOKEN_TTL_SEC: 8 * 3600,
  CACHE_TTL_SEC: 21600,
  RATE_LIMIT_MAX_FAILS: 12,
  RATE_LIMIT_WINDOW_SEC: 900,
  WRITE_CHUNK_ROWS: 20000,
  BUNDLE_FILE_NAME: 'termidash_imei_bundle_v1.json.gz'
};

var TDI_REKAM_HEADERS = [
  'kodeKantor', 'nomorDokumen', 'tanggalDokumen', 'paspor', 'waktuRekam',
  'qrCode', 'nipPetugas', 'namaPetugas', 'status', 'kodeKantorPeneliti',
  'hkt1', 'hkt2', 'statusPenelitian'
];

var TDI_PENETAPAN_HEADERS = [
  'Kode Kantor', 'Qr Code', 'Nomor Identitas', 'Nama Lengkap', 'Kode Negara',
  'No Voyage', 'NIP Petugas', 'Nama Petugas', 'No Penyelesaian', 'Tanggal Penyelesaian',
  'Waktu Kedatangan', 'Waktu Rekam', 'Waktu Penetapan', 'HS Code', 'Merk/Tipe HKT',
  'Storage', 'RAM', 'Status Registrasi', 'FOB', 'Kode Kurs', 'NDPBM',
  'Nilai Pembebasan (USD)', 'Jenis Pembebasan', 'Harga Penetapan Petugas (USD)',
  'Harga Referensi (USD)', 'BM (Rp)', 'PPN (Rp)', 'PPh (Rp)', 'Total Pungutan (Rp)'
];

// ---------------------------------------------------------------------------
// Menu & Setup Kredensial
// ---------------------------------------------------------------------------

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('TermiDash IMEI')
    .addItem('Atur Login Web API...', 'menuSetImeiApiCredentials_')
    .addItem('Bangun Index Cepat & Update REKAP', 'menuRebuildImeiIndex_')
    .addItem('Putus Semua Sesi Web API', 'menuRevokeImeiSessions_')
    .addToUi();
}

function setImeiApiCredentials(username, password) {
  var u = String(username || '').trim();
  var p = String(password || '');
  if (!u || !p) throw new Error('Username dan password wajib diisi.');

  var props = PropertiesService.getScriptProperties();
  var salt = Utilities.getUuid().replace(/-/g, '');
  var secret = props.getProperty('IMEI_API_SIGNING_SECRET');
  if (!secret) {
    secret = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  }
  var hash = tdiSha256Hex_(salt + '::' + u.toLowerCase() + '::' + p);

  props.setProperties({
    IMEI_API_USERNAME: u,
    IMEI_API_SALT: salt,
    IMEI_API_PASSWORD_HASH: hash,
    IMEI_API_SIGNING_SECRET: secret
  });
  CacheService.getScriptCache().remove('tdi_fail_count');
  return 'Kredensial Web API IMEI tersimpan untuk user: ' + u;
}

function revokeAllImeiSessions() {
  var props = PropertiesService.getScriptProperties();
  var secret = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  props.setProperty('IMEI_API_SIGNING_SECRET', secret);
  return 'Semua sesi aktif Web API IMEI telah dicabut.';
}

function menuSetImeiApiCredentials_() {
  var ui = SpreadsheetApp.getUi();
  var r1 = ui.prompt('Login Web API IMEI (1/2)', 'Masukkan Username (samakan dengan Commodity, mis. PabeanTerminal):', ui.ButtonSet.OK_CANCEL);
  if (r1.getSelectedButton() !== ui.Button.OK) return;
  var r2 = ui.prompt('Login Web API IMEI (2/2)', 'Masukkan Password (samakan dengan Commodity agar 1x login langsung buka semua tab):', ui.ButtonSet.OK_CANCEL);
  if (r2.getSelectedButton() !== ui.Button.OK) return;
  var msg = setImeiApiCredentials(r1.getResponseText(), r2.getResponseText());
  ui.alert(msg + '\n\nLangkah berikutnya: klik "Bangun Index Cepat & Update REKAP", lalu Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone).');
}

function menuRebuildImeiIndex_() {
  var res = rebuildImeiFastIndex();
  SpreadsheetApp.getUi().alert(
    'Index Cepat IMEI & tab REKAP selesai diperbarui!\n\n' +
    'Data Rekam IMEI: ' + res.rekamCount + ' baris\n' +
    'Data Penetapan REGIM: ' + res.penetapanCount + ' baris\n' +
    'Periode: ' + (res.minDate || '-') + ' s.d. ' + (res.maxDate || '-')
  );
}

function menuRevokeImeiSessions_() {
  SpreadsheetApp.getUi().alert(revokeAllImeiSessions());
}

// ---------------------------------------------------------------------------
// HTTP Entry Points (CORS-friendly text/plain POST)
// ---------------------------------------------------------------------------

function doGet() {
  var props = PropertiesService.getScriptProperties();
  return tdiJson_({
    ok: true,
    service: 'TermiDash IMEI Private API',
    version: 1,
    fastIndex: Boolean(props.getProperty('IMEI_BUNDLE_FILE_ID')),
    dataVersion: props.getProperty('IMEI_DATA_VER') || '0',
    status: 'ready'
  });
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : '{}';
    var req = JSON.parse(raw);
    var action = String(req.action || '').trim().toLowerCase();

    if (action === 'login') {
      return tdiJson_(tdiHandleLogin_(req));
    }

    var session = tdiVerifyToken_(req.token);
    if (!session) {
      return tdiJson_({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Sesi IMEI tidak valid atau telah berakhir. Silakan masuk kembali.'
      });
    }

    if (action === 'meta') return tdiJson_(tdiHandleMeta_());
    if (action === 'fetch_bundle') return tdiJson_(tdiHandleFetchBundle_(req, session.u));
    if (action === 'upload_start') return tdiJson_(tdiHandleUploadStart_(req, session.u));
    if (action === 'upload_chunk') return tdiJson_(tdiHandleUploadChunk_(req));
    if (action === 'upload_commit') return tdiJson_(tdiHandleUploadCommit_(req, session.u));

    return tdiJson_({ ok: false, code: 'BAD_ACTION', error: 'Aksi tidak dikenal: ' + action });
  } catch (err) {
    return tdiJson_({ ok: false, code: 'SERVER_ERROR', error: String(err && err.message ? err.message : err) });
  }
}

function tdiJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ---------------------------------------------------------------------------
// Auth & Audit Helpers
// ---------------------------------------------------------------------------

function tdiSha256Hex_(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  var out = [];
  for (var i = 0; i < bytes.length; i++) {
    var v = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    out.push((v < 16 ? '0' : '') + v.toString(16));
  }
  return out.join('');
}

function tdiB64UrlEnc_(str) {
  return Utilities.base64EncodeWebSafe(str, Utilities.Charset.UTF_8).replace(/=+$/, '');
}

function tdiB64UrlDec_(b64) {
  var pad = b64.length % 4;
  var bytes = Utilities.base64DecodeWebSafe(b64 + (pad ? '===='.slice(pad) : ''));
  return Utilities.newBlob(bytes).getDataAsString('UTF-8');
}

function tdiConstEq_(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  if (sa.length !== sb.length) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}

function tdiSignToken_(username) {
  var secret = PropertiesService.getScriptProperties().getProperty('IMEI_API_SIGNING_SECRET');
  if (!secret) throw new Error('IMEI_API_SIGNING_SECRET belum dikonfigurasi.');
  var nowSec = Math.floor(Date.now() / 1000);
  var payload = { u: username, iat: nowSec, exp: nowSec + TDI_CONFIG.TOKEN_TTL_SEC };
  var p64 = tdiB64UrlEnc_(JSON.stringify(payload));
  var sig = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(p64, secret, Utilities.Charset.UTF_8)
  ).replace(/=+$/, '');
  return { token: p64 + '.' + sig, expiresAt: payload.exp * 1000 };
}

function tdiVerifyToken_(token) {
  if (!token || typeof token !== 'string') return null;
  var parts = token.split('.');
  if (parts.length !== 2) return null;
  var secret = PropertiesService.getScriptProperties().getProperty('IMEI_API_SIGNING_SECRET');
  if (!secret) return null;
  var expSig = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(parts[0], secret, Utilities.Charset.UTF_8)
  ).replace(/=+$/, '');
  if (!tdiConstEq_(parts[1], expSig)) return null;
  try {
    var payload = JSON.parse(tdiB64UrlDec_(parts[0]));
    if (!payload || !payload.u || !payload.exp || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

function tdiHandleLogin_(req) {
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('tdi_fail_count') || '0');
  if (fails >= TDI_CONFIG.RATE_LIMIT_MAX_FAILS) {
    return { ok: false, code: 'RATE_LIMITED', error: 'Terlalu banyak percobaan login gagal. Coba lagi 15 menit.' };
  }

  var props = PropertiesService.getScriptProperties();
  var expUser = props.getProperty('IMEI_API_USERNAME') || '';
  var salt = props.getProperty('IMEI_API_SALT') || '';
  var expHash = props.getProperty('IMEI_API_PASSWORD_HASH') || '';
  if (!expUser || !salt || !expHash) {
    return { ok: false, code: 'NOT_CONFIGURED', error: 'Login Web API IMEI belum diatur. Jalankan menu "TermiDash IMEI -> Atur Login Web API...".' };
  }

  var u = String(req.username || '').trim();
  var p = String(req.password || '');
  var actualHash = tdiSha256Hex_(salt + '::' + u.toLowerCase() + '::' + p);
  if (!u || !p || u.toLowerCase() !== expUser.toLowerCase() || !tdiConstEq_(actualHash, expHash)) {
    cache.put('tdi_fail_count', String(fails + 1), TDI_CONFIG.RATE_LIMIT_WINDOW_SEC);
    return { ok: false, code: 'INVALID_CREDENTIALS', error: 'Username atau password tidak sesuai.' };
  }

  cache.remove('tdi_fail_count');
  var signed = tdiSignToken_(expUser);
  return {
    ok: true,
    token: signed.token,
    username: expUser,
    expiresAt: signed.expiresAt,
    meta: tdiReadCachedMeta_()
  };
}

function tdiNowWib_() {
  var d = new Date(Date.now() + TDI_CONFIG.WIB_OFFSET_MS);
  var p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
    ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
}

function tdiAppendAudit_(user, action, detail, count) {
  try {
    var ss = tdiGetSpreadsheet_();
    var sh = ss.getSheetByName(TDI_CONFIG.AUDIT_SHEET);
    if (!sh) {
      sh = ss.insertSheet(TDI_CONFIG.AUDIT_SHEET);
      sh.appendRow(['Timestamp (WIB)', 'User', 'Action', 'Detail', 'Results']);
      sh.setFrozenRows(1);
    }
    sh.appendRow([tdiNowWib_(), String(user || '-'), String(action || '-'), String(detail || '-').slice(0, 200), Number(count || 0)]);
  } catch (_) {}
}

// ---------------------------------------------------------------------------
// Spreadsheet, Date, Dedup & Drive Helpers
// ---------------------------------------------------------------------------

function tdiGetSpreadsheet_() {
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  return SpreadsheetApp.openById(TDI_CONFIG.SPREADSHEET_ID);
}

function tdiCleanStr_(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date || Object.prototype.toString.call(v) === '[object Date]') {
    var t = v.getTime();
    if (isNaN(t)) return '';
    var d = new Date(t + TDI_CONFIG.WIB_OFFSET_MS);
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    var datePart = p(d.getUTCDate()) + '-' + p(d.getUTCMonth() + 1) + '-' + d.getUTCFullYear();
    var hh = d.getUTCHours(), mm = d.getUTCMinutes(), ss = d.getUTCSeconds();
    if (hh === 0 && mm === 0 && ss === 0) return datePart;
    return datePart + ' ' + p(hh) + ':' + p(mm) + ':' + p(ss);
  }
  return String(v).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function tdiIsoDate_(v) {
  if (!v) return '';
  if (v instanceof Date || Object.prototype.toString.call(v) === '[object Date]') {
    var t = v.getTime();
    if (isNaN(t)) return '';
    var d = new Date(t + TDI_CONFIG.WIB_OFFSET_MS);
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
  }
  var s = String(v).trim();
  var mIso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (mIso) return mIso[1] + '-' + (mIso[2].length === 1 ? '0' + mIso[2] : mIso[2]) + '-' + (mIso[3].length === 1 ? '0' + mIso[3] : mIso[3]);
  var mId = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (mId) return mId[3] + '-' + (mId[2].length === 1 ? '0' + mId[2] : mId[2]) + '-' + (mId[1].length === 1 ? '0' + mId[1] : mId[1]);
  return '';
}

function tdiNum_(v) {
  if (typeof v === 'number') return isNaN(v) ? 0 : v;
  if (v === null || v === undefined || v === '') return 0;
  var s = String(v).replace(/[^\d.,-]/g, '').trim();
  if (!s) return 0;
  if (/^-?\d+\.\d+$/.test(s)) return Number(s) || 0;
  if (/^-?\d+,\d{1,2}$/.test(s)) return Number(s.replace(',', '.')) || 0;
  return Number(s.replace(/[.,]/g, '')) || 0;
}

function tdiNormalizeRekamArr_(r) {
  var arr = [];
  for (var i = 0; i < 13; i++) arr.push(tdiCleanStr_(r[i]));
  return arr;
}

function tdiNormalizePenArr_(r) {
  var arr = [];
  for (var i = 0; i < 29; i++) {
    if (i === 18 || i === 20 || i === 21 || i === 23 || i === 25 || i === 26 || i === 27 || i === 28) {
      arr.push(r[i] === '' || r[i] === null || r[i] === undefined ? '' : tdiNum_(r[i]));
    } else {
      arr.push(tdiCleanStr_(r[i]));
    }
  }
  return arr;
}

function tdiRekamKey_(r) {
  var qr = tdiCleanStr_(r[5]);
  if (qr) return qr;
  return tdiCleanStr_(r[1]) + '|' + tdiCleanStr_(r[3]).toUpperCase() + '|' + tdiIsoDate_(r[2]);
}

function tdiPenBaseSig_(r) {
  var qr = tdiCleanStr_(r[1]) || tdiCleanStr_(r[8]) || tdiCleanStr_(r[2]).toUpperCase();
  var merk = tdiCleanStr_(r[14]).toUpperCase();
  var storage = tdiCleanStr_(r[15]).toUpperCase().replace(/\s+/g, '');
  var fob = tdiNum_(r[18]);
  return qr + '|' + merk + '|' + storage + '|' + fob;
}

function tdiAssignPenKeys_(rows) {
  var occ = Object.create(null);
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var sig = tdiPenBaseSig_(rows[i]);
    var n = occ[sig] || 0;
    occ[sig] = n + 1;
    out.push({ key: sig + '#' + n, row: rows[i] });
  }
  return out;
}

function tdiWriteDriveGzip_(name, obj, oldFileId) {
  var blob = Utilities.gzip(Utilities.newBlob(JSON.stringify(obj), 'application/json', name));
  blob.setName(name);
  var f = DriveApp.createFile(blob);
  var newId = f.getId();
  if (oldFileId && oldFileId !== newId) {
    try { DriveApp.getFileById(oldFileId).setTrashed(true); } catch (_) {}
  }
  return newId;
}

function tdiReadDriveGzipById_(fileId) {
  if (!fileId) return null;
  try {
    var blob = DriveApp.getFileById(fileId).getBlob();
    blob.setContentType('application/x-gzip');
    return JSON.parse(Utilities.ungzip(blob).getDataAsString('UTF-8'));
  } catch (err) {
    Logger.log('Gagal baca Drive gzip ' + fileId + ': ' + err);
    return null;
  }
}

function tdiWriteSheetRows_(ss, sheetName, headers, rows, textCols1Based) {
  var sh = ss.getSheetByName(sheetName);
  if (!sh) sh = ss.insertSheet(sheetName);
  sh.clearContents();

  var totalRows = rows.length + 1;
  if (sh.getMaxRows() < totalRows) {
    sh.insertRowsAfter(sh.getMaxRows(), totalRows - sh.getMaxRows());
  }
  if (sh.getMaxColumns() < headers.length) {
    sh.insertColumnsAfter(sh.getMaxColumns(), headers.length - sh.getMaxColumns());
  }

  sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  sh.setFrozenRows(1);

  if (rows.length > 0) {
    for (var c = 0; c < textCols1Based.length; c++) {
      sh.getRange(2, textCols1Based[c], rows.length, 1).setNumberFormat('@');
    }
    var chunk = TDI_CONFIG.WRITE_CHUNK_ROWS;
    for (var s = 0; s < rows.length; s += chunk) {
      var slice = rows.slice(s, Math.min(rows.length, s + chunk));
      sh.getRange(2 + s, 1, slice.length, headers.length).setValues(slice);
    }
  }
}

function tdiUpdateRekapSheet_(ss, rekamRows, penRows) {
  var totalHkt = 0;
  var bebasAwal = 0;
  var potensiBayar = 0;
  for (var i = 0; i < rekamRows.length; i++) {
    if (rekamRows[i][10]) totalHkt++;
    if (rekamRows[i][11]) totalHkt++;
    if (String(rekamRows[i][8] || '').toUpperCase() === 'PEMBEBASAN') bebasAwal++;
    else potensiBayar++;
  }

  var hasRef = 0;
  var noRef = 0;
  var over500 = 0;
  var under500 = 0;
  for (var j = 0; j < penRows.length; j++) {
    var ref = String(penRows[j][24] || '').toUpperCase();
    if (ref && ref !== 'TIDAK ADA REFERENSI HARGA') hasRef++;
    else noRef++;
    var usd = tdiNum_(penRows[j][23]);
    if (usd > 500) over500++;
    else if (usd > 0) under500++;
  }

  var pct = function (a, b) { return b > 0 ? ((a / b) * 100).toFixed(2) + '%' : '-'; };
  var totalPenEval = hasRef + noRef;
  var totalPriceEval = over500 + under500;
  var totalPax = rekamRows.length;

  var rekapRows = [
    ['keterangan', 'jumlah', 'persentase'],
    ['Total HKT', totalHkt, '-'],
    ['Memiliki Referensi Harga (REGIM)', hasRef, pct(hasRef, totalPenEval)],
    ['Belum Memiliki Referensi Harga (REGIM)', noRef, pct(noRef, totalPenEval)],
    ['Harga diatas USD 500', over500, pct(over500, totalPriceEval)],
    ['Harga dibawah/sama USD 500', under500, pct(under500, totalPriceEval)],
    ['Total Penumpang', totalPax, '-'],
    ['Pembebasan Langsung', bebasAwal, pct(bebasAwal, totalPax)],
    ['Potensi Bayar / Penelitian', potensiBayar, pct(potensiBayar, totalPax)],
    ['Terakhir Diperbarui (WIB)', tdiNowWib_(), '-']
  ];

  var sh = ss.getSheetByName(TDI_CONFIG.REKAP_SHEET);
  if (!sh) sh = ss.insertSheet(TDI_CONFIG.REKAP_SHEET);
  sh.clearContents();
  sh.getRange(1, 1, rekapRows.length, 3).setValues(rekapRows);
  sh.setFrozenRows(1);
}

// ---------------------------------------------------------------------------
// Fast Index Builder & Metadata
// ---------------------------------------------------------------------------

function tdiReadCachedMeta_() {
  var props = PropertiesService.getScriptProperties();
  var raw = props.getProperty('IMEI_META_JSON');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (_) { return null; }
}

function rebuildImeiFastIndex() {
  var ss = tdiGetSpreadsheet_();
  var rekamSh = ss.getSheetByName(TDI_CONFIG.REKAM_SHEET);
  var penSh = ss.getSheetByName(TDI_CONFIG.PENETAPAN_SHEET);

  var rekamRows = (rekamSh && rekamSh.getLastRow() >= 2)
    ? rekamSh.getRange(2, 1, rekamSh.getLastRow() - 1, 13).getDisplayValues().map(tdiNormalizeRekamArr_)
    : [];
  var penRows = (penSh && penSh.getLastRow() >= 2)
    ? penSh.getRange(2, 1, penSh.getLastRow() - 1, 29).getValues().map(tdiNormalizePenArr_)
    : [];

  tdiUpdateRekapSheet_(ss, rekamRows, penRows);
  return tdiPersistBundle_(rekamRows, penRows);
}

function tdiPersistBundle_(rekamRows, penRows) {
  var minDate = '';
  var maxDate = '';
  var scanDate = function (d) {
    if (!d) return;
    if (!minDate || d < minDate) minDate = d;
    if (!maxDate || d > maxDate) maxDate = d;
  };
  for (var i = 0; i < rekamRows.length; i++) scanDate(tdiIsoDate_(rekamRows[i][2]));
  for (var j = 0; j < penRows.length; j++) scanDate(tdiIsoDate_(penRows[j][9]) || tdiIsoDate_(penRows[j][11]));

  var props = PropertiesService.getScriptProperties();
  var nextVer = String((Number(props.getProperty('IMEI_DATA_VER') || '0') || 0) + 1);
  var meta = {
    ok: true,
    dataVersion: nextVer,
    rekamCount: rekamRows.length,
    penetapanCount: penRows.length,
    minDate: minDate,
    maxDate: maxDate,
    updatedAt: tdiNowWib_()
  };

  var bundle = {
    version: 1,
    meta: meta,
    rekamHeaders: TDI_REKAM_HEADERS,
    rekamRows: rekamRows,
    penetapanHeaders: TDI_PENETAPAN_HEADERS,
    penetapanRows: penRows
  };

  var oldId = props.getProperty('IMEI_BUNDLE_FILE_ID');
  var newId = tdiWriteDriveGzip_(TDI_CONFIG.BUNDLE_FILE_NAME, bundle, oldId);

  props.setProperties({
    IMEI_BUNDLE_FILE_ID: newId,
    IMEI_DATA_VER: nextVer,
    IMEI_META_JSON: JSON.stringify(meta)
  });

  return meta;
}

function tdiHandleMeta_() {
  var meta = tdiReadCachedMeta_();
  if (meta) return meta;
  return rebuildImeiFastIndex();
}

function tdiHandleFetchBundle_(req, username) {
  var props = PropertiesService.getScriptProperties();
  var fileId = props.getProperty('IMEI_BUNDLE_FILE_ID');
  var bundle = tdiReadDriveGzipById_(fileId);
  if (!bundle) {
    rebuildImeiFastIndex();
    bundle = tdiReadDriveGzipById_(props.getProperty('IMEI_BUNDLE_FILE_ID'));
  }
  if (!bundle) {
    return { ok: false, code: 'EMPTY', error: 'Belum ada data IMEI di database.' };
  }

  // Dukungan pengambilan per-bagian agar respons JSON tidak terlalu besar pada dataset multi-bulan
  var part = String(req.part || 'all').toLowerCase();
  var offset = Math.max(0, Number(req.offset) || 0);
  var limit = Math.max(1000, Math.min(20000, Number(req.limit) || 15000));

  if (part === 'rekam') {
    var rSlice = bundle.rekamRows.slice(offset, offset + limit);
    return {
      ok: true,
      meta: bundle.meta,
      part: 'rekam',
      offset: offset,
      total: bundle.rekamRows.length,
      hasMore: offset + rSlice.length < bundle.rekamRows.length,
      rows: rSlice
    };
  }
  if (part === 'penetapan') {
    var pSlice = bundle.penetapanRows.slice(offset, offset + limit);
    return {
      ok: true,
      meta: bundle.meta,
      part: 'penetapan',
      offset: offset,
      total: bundle.penetapanRows.length,
      hasMore: offset + pSlice.length < bundle.penetapanRows.length,
      rows: pSlice
    };
  }

  return {
    ok: true,
    meta: bundle.meta,
    rekamRows: bundle.rekamRows,
    penetapanRows: bundle.penetapanRows
  };
}

// ---------------------------------------------------------------------------
// Chunked Excel Upload & Dedup Merge directly into Google Sheets
// ---------------------------------------------------------------------------

function tdiHandleUploadStart_(req, username) {
  var uploadId = 'up_' + Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  var sessionObj = {
    uploadId: uploadId,
    user: username,
    mode: String(req.mode || 'merge').toLowerCase() === 'replace' ? 'replace' : 'merge',
    files: Array.isArray(req.files) ? req.files.slice(0, 20) : [],
    rekamChunkIds: [],
    penChunkIds: [],
    createdAt: Date.now()
  };
  CacheService.getScriptCache().put('tdi_' + uploadId, JSON.stringify(sessionObj), 1800);
  return { ok: true, uploadId: uploadId };
}

function tdiHandleUploadChunk_(req) {
  var uploadId = String(req.uploadId || '').trim();
  var kind = String(req.kind || '').trim().toLowerCase();
  var rows = Array.isArray(req.rows) ? req.rows : [];
  var cache = CacheService.getScriptCache();
  var raw = cache.get('tdi_' + uploadId);
  if (!raw) return { ok: false, code: 'UPLOAD_EXPIRED', error: 'Sesi upload tidak ditemukan atau kedaluwarsa. Silakan ulangi upload.' };

  var sess = JSON.parse(raw);
  if (rows.length > 0) {
    var chunkFileId = tdiWriteDriveGzip_('tmp_' + uploadId + '_' + kind + '_' + Number(req.chunkIdx || 0) + '.json.gz', rows, null);
    if (kind === 'rekam') sess.rekamChunkIds.push(chunkFileId);
    else if (kind === 'penetapan') sess.penChunkIds.push(chunkFileId);
  }
  cache.put('tdi_' + uploadId, JSON.stringify(sess), 1800);
  return { ok: true, received: rows.length };
}

function tdiHandleUploadCommit_(req, username) {
  var uploadId = String(req.uploadId || '').trim();
  var cache = CacheService.getScriptCache();
  var raw = cache.get('tdi_' + uploadId);
  if (!raw) return { ok: false, code: 'UPLOAD_EXPIRED', error: 'Sesi upload tidak ditemukan atau kedaluwarsa.' };

  var sess = JSON.parse(raw);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    return { ok: false, code: 'BUSY', error: 'Proses penyimpanan data IMEI lain sedang berjalan. Coba lagi sebentar.' };
  }

  var tmpIds = sess.rekamChunkIds.concat(sess.penChunkIds);
  try {
    var incomingRekam = [];
    for (var i = 0; i < sess.rekamChunkIds.length; i++) {
      var rc = tdiReadDriveGzipById_(sess.rekamChunkIds[i]) || [];
      for (var ri = 0; ri < rc.length; ri++) incomingRekam.push(tdiNormalizeRekamArr_(rc[ri]));
    }
    var incomingPen = [];
    for (var j = 0; j < sess.penChunkIds.length; j++) {
      var pc = tdiReadDriveGzipById_(sess.penChunkIds[j]) || [];
      for (var pi = 0; pi < pc.length; pi++) incomingPen.push(tdiNormalizePenArr_(pc[pi]));
    }

    var ss = tdiGetSpreadsheet_();
    var existingRekam = [];
    var existingPen = [];

    if (sess.mode === 'merge') {
      var rSh = ss.getSheetByName(TDI_CONFIG.REKAM_SHEET);
      if (rSh && rSh.getLastRow() >= 2) {
        existingRekam = rSh.getRange(2, 1, rSh.getLastRow() - 1, 13).getDisplayValues().map(tdiNormalizeRekamArr_);
      }
      var pSh = ss.getSheetByName(TDI_CONFIG.PENETAPAN_SHEET);
      if (pSh && pSh.getLastRow() >= 2) {
        existingPen = pSh.getRange(2, 1, pSh.getLastRow() - 1, 29).getValues().map(tdiNormalizePenArr_);
      }
    }

    // Merge Rekam (dedup by qrCode; upgrade pending -> filled statusPenelitian)
    var rekamMap = Object.create(null);
    var rekamOrder = [];
    for (var er = 0; er < existingRekam.length; er++) {
      var rk = tdiRekamKey_(existingRekam[er]);
      if (!rekamMap[rk]) rekamOrder.push(rk);
      rekamMap[rk] = existingRekam[er];
    }
    var rekamAdded = 0, rekamUpdated = 0;
    for (var ir = 0; ir < incomingRekam.length; ir++) {
      var ink = tdiRekamKey_(incomingRekam[ir]);
      if (rekamMap[ink]) {
        var prevR = rekamMap[ink];
        if (!prevR[12] && incomingRekam[ir][12]) {
          rekamMap[ink] = incomingRekam[ir];
          rekamUpdated++;
        } else if (incomingRekam[ir][12] || !prevR[12]) {
          rekamMap[ink] = incomingRekam[ir];
          rekamUpdated++;
        }
      } else {
        rekamOrder.push(ink);
        rekamMap[ink] = incomingRekam[ir];
        rekamAdded++;
      }
    }
    var finalRekam = [];
    for (var fr = 0; fr < rekamOrder.length; fr++) finalRekam.push(rekamMap[rekamOrder[fr]]);
    finalRekam.sort(function (a, b) {
      var da = tdiIsoDate_(a[2]), db = tdiIsoDate_(b[2]);
      if (db !== da) return db > da ? 1 : -1;
      return String(b[4] || '').localeCompare(String(a[4] || ''));
    });

    // Merge Penetapan (preserve twin identical devices per QR via #occ)
    var penMap = Object.create(null);
    var penOrder = [];
    var exPenKeyed = tdiAssignPenKeys_(existingPen);
    for (var ep = 0; ep < exPenKeyed.length; ep++) {
      if (!penMap[exPenKeyed[ep].key]) penOrder.push(exPenKeyed[ep].key);
      penMap[exPenKeyed[ep].key] = exPenKeyed[ep].row;
    }
    var penAdded = 0, penUpdated = 0;
    var inPenKeyed = tdiAssignPenKeys_(incomingPen);
    for (var ip = 0; ip < inPenKeyed.length; ip++) {
      var pk = inPenKeyed[ip].key;
      if (penMap[pk]) {
        penMap[pk] = inPenKeyed[ip].row;
        penUpdated++;
      } else {
        penOrder.push(pk);
        penMap[pk] = inPenKeyed[ip].row;
        penAdded++;
      }
    }
    var finalPen = [];
    for (var fp = 0; fp < penOrder.length; fp++) finalPen.push(penMap[penOrder[fp]]);
    finalPen.sort(function (a, b) {
      var da = tdiIsoDate_(a[9]) || tdiIsoDate_(a[11]);
      var db = tdiIsoDate_(b[9]) || tdiIsoDate_(b[11]);
      if (db !== da) return db > da ? 1 : -1;
      return String(b[12] || '').localeCompare(String(a[12] || ''));
    });

    // Tulis ulang sheet yang berubah (jaga format teks '@' agar leading zero aman)
    if (incomingRekam.length > 0 || sess.mode === 'replace') {
      tdiWriteSheetRows_(ss, TDI_CONFIG.REKAM_SHEET, TDI_REKAM_HEADERS, finalRekam, [1, 2, 3, 4, 5, 6, 7, 10]);
    }
    if (incomingPen.length > 0 || sess.mode === 'replace') {
      tdiWriteSheetRows_(ss, TDI_CONFIG.PENETAPAN_SHEET, TDI_PENETAPAN_HEADERS, finalPen, [1, 2, 3, 6, 7, 9, 10, 11, 12, 13, 14]);
    }
    tdiUpdateRekapSheet_(ss, finalRekam, finalPen);
    SpreadsheetApp.flush();

    var meta = tdiPersistBundle_(finalRekam, finalPen);
    tdiAppendAudit_(
      username,
      'UPLOAD_' + sess.mode.toUpperCase(),
      'files=' + sess.files.join(',') + ' | +rekam=' + rekamAdded + ' +pen=' + penAdded,
      finalRekam.length + finalPen.length
    );

    return {
      ok: true,
      meta: meta,
      stats: {
        rekamAdded: rekamAdded,
        rekamUpdated: rekamUpdated,
        rekamTotal: finalRekam.length,
        penetapanAdded: penAdded,
        penetapanUpdated: penUpdated,
        penetapanTotal: finalPen.length
      }
    };
  } finally {
    cache.remove('tdi_' + uploadId);
    for (var ti = 0; ti < tmpIds.length; ti++) {
      try { DriveApp.getFileById(tmpIds[ti]).setTrashed(true); } catch (_) {}
    }
    lock.releaseLock();
  }
}
