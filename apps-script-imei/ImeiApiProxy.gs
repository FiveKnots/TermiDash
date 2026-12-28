/**
 * TermiDash IMEI — ImeiApiProxy.gs (v3 — Zero-OOM Server-Side Query + Monthly Shards)
 * ---------------------------------------------------------------------------
 * Private Backend API Proxy + Server-Side Analytics & Pagination + Chunked
 * Excel Upload/Merge Engine untuk "TermiDash IMEI Live Database" (Restricted).
 *
 * Arsitektur v3 (Anti-Crash Mobile & Latensi ~1-2 Detik):
 *   1. ZERO-RAW-DOWNLOAD ke HP/Browser: Semua filter, agregasi KPI (dedup per QR),
 *      4 grafik, leaderboard petugas, pengurutan, dan paginasi dijalankan di server.
 *      Browser hanya menerima ~25 KB JSON (KPI + grafik + 100 baris chunk halaman).
 *   2. Pre-Aggregated Summary Index (termidash_imei_summary_v3.json.gz, ~60 KB):
 *      Menyimpan ringkasan analitik per bulan + 100 baris terbaru per bulan sehingga
 *      tampilan awal ("Semua Periode" / "Bulan Terakhir") selesai dalam ~1 detik
 *      tanpa mendekompresi shard penuh.
 *   3. Monthly-Sharded Drive Store (termidash_imei_shard_YYYY-MM.json.gz):
 *      Query berfilter/pencarian/sortir mendalam hanya membaca shard bulan yang
 *      masuk rentang tanggal secara streaming (hemat RAM V8).
 *   4. Upload Excel (Admin UPDATE) tetap cepat O(1 bulan) dengan incremental append
 *      ke Google Sheet + proteksi batas 10 juta sel Google Sheets.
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
  RATE_LIMIT_MAX_FAILS: 12,
  RATE_LIMIT_WINDOW_SEC: 900,
  READ_CHUNK_ROWS: 40000,
  WRITE_CHUNK_ROWS: 15000,
  MAX_SHEET_CELLS: 9200000,
  SHARD_PREFIX: 'termidash_imei_shard_',
  SUMMARY_FILE_NAME: 'termidash_imei_summary_v3.json.gz',
  SUMMARY_SAMPLE_ROWS: 100,
  QUERY_CHUNK_SIZE: 100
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
  ui.alert(msg + '\n\nLangkah berikutnya: klik "Bangun Index Cepat & Update REKAP", lalu Deploy -> Manage deployments -> Edit -> New version -> Deploy.');
}

function menuRebuildImeiIndex_() {
  var res = rebuildImeiFastIndex();
  SpreadsheetApp.getUi().alert(
    'Index Cepat v3 (Server-Side Query + Summary Index) & REKAP selesai diperbarui!\n\n' +
    'Jumlah Bulan (Shards): ' + (res.months ? res.months.length : 0) + '\n' +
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
  var manifest = tdiReadManifest_();
  var props = PropertiesService.getScriptProperties();
  var monthList = manifest && manifest.months ? Object.keys(manifest.months).sort() : [];
  return tdiJson_({
    ok: true,
    service: 'TermiDash IMEI Private API',
    version: 3,
    sharded: Boolean(manifest),
    summaryIndex: Boolean(props.getProperty('IMEI_SUMMARY_FILE_ID')),
    absenPdtt: true,
    months: monthList.length,
    dataVersion: manifest ? String(manifest.dataVersion || '0') : '0',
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
    if (action === 'query_imei') return tdiJson_(tdiHandleQueryImei_(req));
    if (action === 'export_imei') return tdiJson_(tdiHandleExportImei_(req));
    if (action === 'absen_pdtt') return tdiJson_(tdiHandleAbsenPdtt_(req));
    if (action === 'fetch_month') return tdiJson_(tdiHandleFetchMonth_(req));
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
  var manifest = tdiReadManifest_();
  return {
    ok: true,
    token: signed.token,
    username: expUser,
    expiresAt: signed.expiresAt,
    meta: manifest ? tdiBuildMetaFromManifest_(manifest) : null
  };
}

function tdiNowWib_() {
  var d = new Date(Date.now() + TDI_CONFIG.WIB_OFFSET_MS);
  var p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
    ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
}

function tdiAppendAudit_(ss, user, action, detail, count) {
  try {
    var sh = ss.getSheetByName(TDI_CONFIG.AUDIT_SHEET);
    if (!sh) {
      sh = ss.insertSheet(TDI_CONFIG.AUDIT_SHEET);
      sh.appendRow(['Timestamp (WIB)', 'User', 'Action', 'Detail', 'Results']);
      sh.setFrozenRows(1);
    }
    sh.appendRow([tdiNowWib_(), String(user || '-'), String(action || '-'), String(detail || '-').slice(0, 220), Number(count || 0)]);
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

function tdiShiftIso_(iso, deltaDays) {
  if (!iso || iso.length < 10) return '';
  var p = iso.split('-');
  var dt = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + Number(deltaDays || 0)));
  var z = function (n) { return n < 10 ? '0' + n : '' + n; };
  return dt.getUTCFullYear() + '-' + z(dt.getUTCMonth() + 1) + '-' + z(dt.getUTCDate());
}

function tdiParseTs_(val) {
  if (!val) return 0;
  var s = String(val).trim();
  var m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  return 0;
}

function tdiMonthKey_(isoDate) {
  return (isoDate && isoDate.length >= 7) ? isoDate.slice(0, 7) : 'unknown';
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

// ---------------------------------------------------------------------------
// Server-Side Analytics & Pre-Aggregated Monthly Summary Engine
// ---------------------------------------------------------------------------

function tdiFormatPenRowOut_(p) {
  var dateStr = tdiIsoDate_(p[9]) || tdiIsoDate_(p[11]) || tdiIsoDate_(p[10]);
  var tRek = tdiParseTs_(p[11]);
  var tPen = tdiParseTs_(p[12]);
  var sla = null;
  if (tRek > 0 && tPen >= tRek) {
    var diff = (tPen - tRek) / 60000;
    if (diff <= 1440) sla = Math.round(diff * 10) / 10;
  }
  var jenisB = String(p[22] || '');
  return {
    dateStr: dateStr,
    qrCode: p[1] || '-',
    identitas: String(p[2] || '-').toUpperCase(),
    nama: String(p[3] || '-').toUpperCase(),
    kodeNegara: String(p[4] || '-').toUpperCase(),
    noVoyage: String(p[5] || '-').toUpperCase(),
    namaPetugas: String(p[7] || '-').toUpperCase(),
    noPenyelesaian: p[8] || '-',
    merkTipe: String(p[14] || '-').toUpperCase(),
    storage: String(p[15] || '-').toUpperCase().replace(/\s+/g, '') || '-',
    statusReg: String(p[17] || 'PENDING').toUpperCase(),
    hargaPetugasUsd: tdiNum_(p[23]),
    hargaRefStatus: String(p[24] || 'TIDAK ADA REFERENSI HARGA').toUpperCase(),
    jenisPembebasan: jenisB,
    isPmi: jenisB.toLowerCase().indexOf('migran') !== -1,
    bm: Math.round(tdiNum_(p[25])),
    ppn: Math.round(tdiNum_(p[26])),
    pph: Math.round(tdiNum_(p[27])),
    totalPungutan: Math.round(tdiNum_(p[28])),
    slaMinutes: sla
  };
}

function tdiFormatRekamRowOut_(r) {
  var stAwal = String(r[8] || '-').toUpperCase();
  var stPen = String(r[12] || '').toUpperCase();
  return {
    dateStr: tdiIsoDate_(r[2]) || tdiIsoDate_(r[4]),
    waktuRekam: r[4] || '',
    noDok: r[1] || '-',
    qrCode: r[5] || '-',
    paspor: String(r[3] || '-').toUpperCase(),
    hkt1: String(r[10] || '-').toUpperCase(),
    hkt2: String(r[11] || '').toUpperCase(),
    statusAwal: stAwal,
    statusPenelitian: stPen,
    namaPetugas: String(r[7] || '-').toUpperCase()
  };
}

function tdiTopMapEntries_(objMap, limit) {
  var keys = Object.keys(objMap || {});
  var arr = [];
  for (var i = 0; i < keys.length; i++) arr.push({ name: keys[i], count: objMap[keys[i]] });
  arr.sort(function (a, b) { return b.count - a.count; });
  return limit ? arr.slice(0, limit) : arr;
}

function tdiComputeBucketMedian_(buckets, count) {
  if (!count) return null;
  var half = Math.floor(count / 2);
  var keys = Object.keys(buckets || {}).map(Number).sort(function (a, b) { return a - b; });
  var acc = 0;
  for (var i = 0; i < keys.length; i++) {
    acc += buckets[String(keys[i])] || 0;
    if (acc > half) return keys[i];
  }
  return null;
}

/**
 * Compute compact pre-aggregated summary for 1 month (used in Summary Index v3).
 * Deduplicates pungutan & SLA per unique QR Code inside the month.
 */
function tdiBuildMonthSummaryObj_(ym, ver, rekamRows, penRows) {
  var minDate = '', maxDate = '';
  var scanD = function (d) {
    if (!d) return;
    if (!minDate || d < minDate) minDate = d;
    if (!maxDate || d > maxDate) maxDate = d;
  };

  var totalHkt = 0, bebasLangsung = 0, penelitian = 0;
  var hasilBebas = 0, hasilBilling = 0, hasilBppm = 0, pending = 0;
  var dailyMap = Object.create(null);
  var officerMap = Object.create(null);
  var deviceMapRekam = Object.create(null);
  var deviceMapPen = Object.create(null);

  for (var i = 0; i < rekamRows.length; i++) {
    var r = rekamRows[i];
    var h1 = String(r[10] || '').toUpperCase();
    var h2 = String(r[11] || '').toUpperCase();
    var devCnt = (h1 ? 1 : 0) + (h2 ? 1 : 0) || 1;
    totalHkt += devCnt;

    var stAwal = String(r[8] || '').toUpperCase();
    var stPen = String(r[12] || '').toUpperCase();
    if (stAwal === 'PEMBEBASAN') bebasLangsung++;
    else {
      penelitian++;
      if (stPen === 'PEMBEBASAN') hasilBebas++;
      else if (stPen === 'BILLING') hasilBilling++;
      else if (stPen === 'BPPM') hasilBppm++;
      else pending++;
    }

    var dStr = tdiIsoDate_(r[2]) || tdiIsoDate_(r[4]);
    scanD(dStr);
    if (dStr) {
      if (!dailyMap[dStr]) dailyMap[dStr] = { date: dStr, regCount: 0, hktCount: 0, pungutan: 0 };
      dailyMap[dStr].regCount++;
      dailyMap[dStr].hktCount += devCnt;
    }

    var offName = String(r[7] || '').toUpperCase();
    if (offName && offName !== '-') {
      if (!officerMap[offName]) {
        officerMap[offName] = { name: offName, nip: String(r[6] || ''), rekamCount: 0, penQrCount: 0, penHkt: 0, billingCount: 0, underRef: 0, pungutan: 0, slaSum: 0, slaCount: 0 };
      }
      officerMap[offName].rekamCount++;
      if (!officerMap[offName].nip && r[6]) officerMap[offName].nip = String(r[6]);
    }

    if (h1 && h1 !== '-') deviceMapRekam[h1] = (deviceMapRekam[h1] || 0) + 1;
    if (h2 && h2 !== '-') deviceMapRekam[h2] = (deviceMapRekam[h2] || 0) + 1;
  }

  var regStatus = { PEMBEBASAN: 0, BILLING: 0, BPPM: 0, PENDING: 0 };
  var refStatus = { SAMA: 0, LEBIH_BESAR: 0, LEBIH_KECIL: 0, TIDAK_ADA: 0 };
  var priceOver500 = 0, priceUnderOrEq500 = 0;
  var pmiDevices = 0;
  var pmiQrSet = Object.create(null);
  var voyageMap = Object.create(null);
  var countryMap = Object.create(null);
  var seenDocs = Object.create(null);
  var offQrSeen = Object.create(null);
  var slaBuckets = Object.create(null);
  var slaSum = 0, slaCount = 0;

  for (var j = 0; j < penRows.length; j++) {
    var p = penRows[j];
    var pDate = tdiIsoDate_(p[9]) || tdiIsoDate_(p[11]) || tdiIsoDate_(p[10]);
    scanD(pDate);

    var stReg = String(p[17] || 'PENDING').toUpperCase();
    if (stReg === 'PEMBEBASAN') regStatus.PEMBEBASAN++;
    else if (stReg === 'BILLING') regStatus.BILLING++;
    else if (stReg === 'BPPM') regStatus.BPPM++;
    else regStatus.PENDING++;

    var refRaw = String(p[24] || 'TIDAK ADA REFERENSI HARGA').toUpperCase();
    if (refRaw === 'SAMA DENGAN REFERENSI') refStatus.SAMA++;
    else if (refRaw === 'LEBIH BESAR DARI REFERENSI') refStatus.LEBIH_BESAR++;
    else if (refRaw === 'LEBIH KECIL DARI REFERENSI') refStatus.LEBIH_KECIL++;
    else refStatus.TIDAK_ADA++;

    var usd = tdiNum_(p[23]);
    if (usd > 500) priceOver500++;
    else if (usd > 0) priceUnderOrEq500++;

    var qrKey = String(p[1] || p[8] || (String(p[2] || '') + '|' + pDate + '|' + String(p[11] || '')));
    if (String(p[22] || '').toLowerCase().indexOf('migran') !== -1) {
      pmiDevices++;
      pmiQrSet[qrKey] = true;
    }

    var merk = String(p[14] || '').toUpperCase();
    if (merk && merk !== '-') deviceMapPen[merk] = (deviceMapPen[merk] || 0) + 1;
    var voy = String(p[5] || '').toUpperCase();
    if (voy && voy !== '-') voyageMap[voy] = (voyageMap[voy] || 0) + 1;
    var ctry = String(p[4] || '').toUpperCase();
    if (ctry && ctry !== '-') {
      var cNorm = ctry === 'ID' ? 'IDN' : ctry;
      countryMap[cNorm] = (countryMap[cNorm] || 0) + 1;
    }

    var bm = Math.round(tdiNum_(p[25]));
    var ppn = Math.round(tdiNum_(p[26]));
    var pph = Math.round(tdiNum_(p[27]));
    var totP = Math.round(tdiNum_(p[28]));
    var pOff = String(p[7] || '').toUpperCase();

    var tRek = tdiParseTs_(p[11]);
    var tPen = tdiParseTs_(p[12]);
    var sla = null;
    if (tRek > 0 && tPen >= tRek) {
      var dm = (tPen - tRek) / 60000;
      if (dm <= 1440) sla = Math.round(dm * 10) / 10;
    }

    if (!seenDocs[qrKey]) {
      seenDocs[qrKey] = { bm: bm, ppn: ppn, pph: pph, totalPungutan: totP, dateStr: pDate, officer: pOff };
      if (sla !== null) {
        slaSum += sla;
        slaCount++;
        var bKey = String(Math.round(sla));
        slaBuckets[bKey] = (slaBuckets[bKey] || 0) + 1;
      }
    } else if (totP > seenDocs[qrKey].totalPungutan) {
      seenDocs[qrKey].bm = bm;
      seenDocs[qrKey].ppn = ppn;
      seenDocs[qrKey].pph = pph;
      seenDocs[qrKey].totalPungutan = totP;
    }

    if (pOff && pOff !== '-') {
      if (!officerMap[pOff]) {
        officerMap[pOff] = { name: pOff, nip: String(p[6] || ''), rekamCount: 0, penQrCount: 0, penHkt: 0, billingCount: 0, underRef: 0, pungutan: 0, slaSum: 0, slaCount: 0 };
      }
      var o = officerMap[pOff];
      if (!o.nip && p[6]) o.nip = String(p[6]);
      o.penHkt++;
      if (refRaw === 'LEBIH KECIL DARI REFERENSI') o.underRef++;
      var oqKey = pOff + '||' + qrKey;
      if (!offQrSeen[oqKey]) {
        offQrSeen[oqKey] = true;
        o.penQrCount++;
        if (stReg === 'BILLING' || stReg === 'BPPM') o.billingCount++;
        if (sla !== null) { o.slaSum += sla; o.slaCount++; }
      }
    }
  }

  var totalBm = 0, totalPpn = 0, totalPph = 0, totalPungutan = 0, paidDocCount = 0;
  var docKeys = Object.keys(seenDocs);
  for (var dk = 0; dk < docKeys.length; dk++) {
    var doc = seenDocs[docKeys[dk]];
    totalBm += doc.bm;
    totalPpn += doc.ppn;
    totalPph += doc.pph;
    totalPungutan += doc.totalPungutan;
    if (doc.totalPungutan > 0) paidDocCount++;
    if (doc.dateStr) {
      if (!dailyMap[doc.dateStr]) dailyMap[doc.dateStr] = { date: doc.dateStr, regCount: 0, hktCount: 0, pungutan: 0 };
      dailyMap[doc.dateStr].pungutan += doc.totalPungutan;
      if (rekamRows.length === 0) dailyMap[doc.dateStr].regCount++;
    }
    if (doc.officer && officerMap[doc.officer]) {
      officerMap[doc.officer].pungutan += doc.totalPungutan;
    }
  }

  var dailyList = Object.keys(dailyMap).sort().map(function (d) { return dailyMap[d]; });
  var activeDevMap = Object.keys(deviceMapRekam).length > 0 ? deviceMapRekam : deviceMapPen;

  // Keep top 25 devices/voyages/countries to keep summary JSON tiny (<15 KB/month!)
  var compactMap = function (m, lim) {
    var top = tdiTopMapEntries_(m, lim);
    var res = {};
    for (var k = 0; k < top.length; k++) res[top[k].name] = top[k].count;
    return res;
  };

  var limSample = TDI_CONFIG.SUMMARY_SAMPLE_ROWS;
  var samplePen = penRows.slice(0, limSample).map(tdiFormatPenRowOut_);
  var sampleRek = rekamRows.slice(0, limSample).map(tdiFormatRekamRowOut_);

  return {
    ym: ym,
    ver: String(ver || '1'),
    rekamCount: rekamRows.length,
    penCount: penRows.length,
    minDate: minDate,
    maxDate: maxDate,
    rekap: {
      totalHkt: totalHkt,
      bebasAwal: bebasLangsung,
      potensiBayar: penelitian,
      hasRef: refStatus.SAMA + refStatus.LEBIH_BESAR + refStatus.LEBIH_KECIL,
      noRef: refStatus.TIDAK_ADA,
      over500: priceOver500,
      under500: priceUnderOrEq500
    },
    analytics: {
      totalRegistrations: rekamRows.length > 0 ? rekamRows.length : docKeys.length,
      totalHkt: totalHkt > 0 ? totalHkt : penRows.length,
      totalPenetapanHkt: penRows.length,
      uniquePenetapanQr: docKeys.length,
      rekamFunnel: {
        bebasLangsung: bebasLangsung,
        penelitian: penelitian,
        hasilBebas: hasilBebas,
        hasilBilling: hasilBilling,
        hasilBppm: hasilBppm,
        pending: pending
      },
      regStatusCounts: regStatus,
      refStatusCounts: refStatus,
      priceOver500: priceOver500,
      priceUnderOrEq500: priceUnderOrEq500,
      pmiDevices: pmiDevices,
      pmiQrCount: Object.keys(pmiQrSet).length,
      totalBm: totalBm,
      totalPpn: totalPpn,
      totalPph: totalPph,
      totalPungutan: totalPungutan,
      paidDocCount: paidDocCount,
      slaSum: Math.round(slaSum * 10) / 10,
      slaCount: slaCount,
      slaBuckets: slaBuckets,
      dailySeries: dailyList,
      deviceMap: compactMap(activeDevMap, 30),
      voyageMap: compactMap(voyageMap, 30),
      countryMap: compactMap(countryMap, 25),
      officersMap: officerMap
    },
    samplePenetapan: samplePen,
    sampleRekam: sampleRek
  };
}

/**
 * Merge multiple pre-aggregated monthly summaries into 1 dashboard analytics object (<5 ms!).
 */
function tdiMergeMonthSummaries_(monthSummaryList) {
  var out = {
    totalRegistrations: 0, totalHkt: 0, totalPenetapanHkt: 0, uniquePenetapanQr: 0,
    rekamFunnel: { bebasLangsung: 0, penelitian: 0, hasilBebas: 0, hasilBilling: 0, hasilBppm: 0, pending: 0 },
    regStatusCounts: { PEMBEBASAN: 0, BILLING: 0, BPPM: 0, PENDING: 0 },
    refStatusCounts: { SAMA: 0, LEBIH_BESAR: 0, LEBIH_KECIL: 0, TIDAK_ADA: 0 },
    priceOver500: 0, priceUnderOrEq500: 0, pmiDevices: 0, pmiQrCount: 0,
    totalBm: 0, totalPpn: 0, totalPph: 0, totalPungutan: 0, paidDocCount: 0
  };
  var dailySeries = [];
  var devMap = Object.create(null);
  var voyMap = Object.create(null);
  var ctryMap = Object.create(null);
  var offMap = Object.create(null);
  var slaBuckets = Object.create(null);
  var slaSum = 0, slaCount = 0;

  for (var i = 0; i < monthSummaryList.length; i++) {
    var a = monthSummaryList[i].analytics;
    if (!a) continue;
    out.totalRegistrations += a.totalRegistrations || 0;
    out.totalHkt += a.totalHkt || 0;
    out.totalPenetapanHkt += a.totalPenetapanHkt || 0;
    out.uniquePenetapanQr += a.uniquePenetapanQr || 0;

    ['bebasLangsung', 'penelitian', 'hasilBebas', 'hasilBilling', 'hasilBppm', 'pending'].forEach(function (k) {
      out.rekamFunnel[k] += (a.rekamFunnel && a.rekamFunnel[k]) || 0;
    });
    ['PEMBEBASAN', 'BILLING', 'BPPM', 'PENDING'].forEach(function (k) {
      out.regStatusCounts[k] += (a.regStatusCounts && a.regStatusCounts[k]) || 0;
    });
    ['SAMA', 'LEBIH_BESAR', 'LEBIH_KECIL', 'TIDAK_ADA'].forEach(function (k) {
      out.refStatusCounts[k] += (a.refStatusCounts && a.refStatusCounts[k]) || 0;
    });

    out.priceOver500 += a.priceOver500 || 0;
    out.priceUnderOrEq500 += a.priceUnderOrEq500 || 0;
    out.pmiDevices += a.pmiDevices || 0;
    out.pmiQrCount += a.pmiQrCount || 0;
    out.totalBm += a.totalBm || 0;
    out.totalPpn += a.totalPpn || 0;
    out.totalPph += a.totalPph || 0;
    out.totalPungutan += a.totalPungutan || 0;
    out.paidDocCount += a.paidDocCount || 0;
    slaSum += a.slaSum || 0;
    slaCount += a.slaCount || 0;

    if (a.slaBuckets) {
      Object.keys(a.slaBuckets).forEach(function (bk) {
        slaBuckets[bk] = (slaBuckets[bk] || 0) + a.slaBuckets[bk];
      });
    }
    if (a.dailySeries) {
      for (var ds = 0; ds < a.dailySeries.length; ds++) dailySeries.push(a.dailySeries[ds]);
    }
    if (a.deviceMap) Object.keys(a.deviceMap).forEach(function (k) { devMap[k] = (devMap[k] || 0) + a.deviceMap[k]; });
    if (a.voyageMap) Object.keys(a.voyageMap).forEach(function (k) { voyMap[k] = (voyMap[k] || 0) + a.voyageMap[k]; });
    if (a.countryMap) Object.keys(a.countryMap).forEach(function (k) { ctryMap[k] = (ctryMap[k] || 0) + a.countryMap[k]; });
    if (a.officersMap) {
      Object.keys(a.officersMap).forEach(function (k) {
        var s = a.officersMap[k];
        if (!offMap[k]) {
          offMap[k] = { name: s.name, nip: s.nip || '-', rekamCount: 0, penQrCount: 0, penHkt: 0, billingCount: 0, underRef: 0, pungutan: 0, slaSum: 0, slaCount: 0 };
        }
        var d = offMap[k];
        if ((!d.nip || d.nip === '-') && s.nip) d.nip = s.nip;
        d.rekamCount += s.rekamCount || 0;
        d.penQrCount += s.penQrCount || 0;
        d.penHkt += s.penHkt || 0;
        d.billingCount += s.billingCount || 0;
        d.underRef += s.underRef || 0;
        d.pungutan += s.pungutan || 0;
        d.slaSum += s.slaSum || 0;
        d.slaCount += s.slaCount || 0;
      });
    }
  }

  dailySeries.sort(function (a, b) { return a.date > b.date ? 1 : (a.date < b.date ? -1 : 0); });
  var hasRefCount = out.refStatusCounts.SAMA + out.refStatusCounts.LEBIH_BESAR + out.refStatusCounts.LEBIH_KECIL;
  var totalRefEval = hasRefCount + out.refStatusCounts.TIDAK_ADA;

  out.hasRefCount = hasRefCount;
  out.totalRefEvaluated = totalRefEval;
  out.hasRefPct = totalRefEval > 0 ? (hasRefCount / totalRefEval) * 100 : 0;
  out.underRefPct = hasRefCount > 0 ? (out.refStatusCounts.LEBIH_KECIL / hasRefCount) * 100 : 0;
  out.medianSla = tdiComputeBucketMedian_(slaBuckets, slaCount);
  out.avgSla = slaCount > 0 ? Math.round((slaSum / slaCount) * 10) / 10 : null;
  out.dailySeries = dailySeries;
  out.topDevices = tdiTopMapEntries_(devMap, 10);
  out.topVoyages = tdiTopMapEntries_(voyMap, 10);
  out.topCountries = tdiTopMapEntries_(ctryMap, 10);
  out.officers = Object.keys(offMap).map(function (k) {
    var o = offMap[k];
    return {
      name: o.name,
      nip: o.nip || '-',
      rekamCount: o.rekamCount,
      penQrCount: o.penQrCount,
      penHkt: o.penHkt,
      billingCount: o.billingCount,
      underRef: o.underRef,
      pungutan: o.pungutan,
      medianSla: o.slaCount > 0 ? Math.round((o.slaSum / o.slaCount) * 10) / 10 : null
    };
  });

  return out;
}

// ---------------------------------------------------------------------------
// Manifest & Summary File Persistence
// ---------------------------------------------------------------------------

function tdiReadManifest_() {
  var raw = PropertiesService.getScriptProperties().getProperty('IMEI_MANIFEST_JSON');
  if (!raw) return null;
  try {
    var m = JSON.parse(raw);
    return (m && m.months) ? m : null;
  } catch (_) {
    return null;
  }
}

function tdiSaveManifest_(manifest) {
  var props = PropertiesService.getScriptProperties();
  var meta = tdiBuildMetaFromManifest_(manifest);
  props.setProperties({
    IMEI_MANIFEST_JSON: JSON.stringify(manifest),
    IMEI_DATA_VER: String(manifest.dataVersion || '1'),
    IMEI_META_JSON: JSON.stringify(meta)
  });
  return meta;
}

function tdiReadSummaryIndex_() {
  var fileId = PropertiesService.getScriptProperties().getProperty('IMEI_SUMMARY_FILE_ID');
  if (!fileId) return null;
  return tdiReadDriveGzipById_(fileId);
}

function tdiSaveSummaryIndex_(summaryIdx) {
  var props = PropertiesService.getScriptProperties();
  var oldId = props.getProperty('IMEI_SUMMARY_FILE_ID');
  var newId = tdiWriteDriveGzip_(TDI_CONFIG.SUMMARY_FILE_NAME, summaryIdx, oldId);
  props.setProperty('IMEI_SUMMARY_FILE_ID', newId);
  return newId;
}

function tdiBuildMetaFromManifest_(manifest) {
  var rekamTotal = 0, penTotal = 0;
  var minDate = '', maxDate = '';
  var monthsArr = [];
  var keys = Object.keys(manifest.months || {}).sort();
  for (var i = 0; i < keys.length; i++) {
    var ym = keys[i];
    var info = manifest.months[ym];
    rekamTotal += Number(info.rekamCount || 0);
    penTotal += Number(info.penCount || 0);
    if (info.minDate && (!minDate || info.minDate < minDate)) minDate = info.minDate;
    if (info.maxDate && (!maxDate || info.maxDate > maxDate)) maxDate = info.maxDate;
    monthsArr.push({
      ym: ym,
      ver: String(info.ver || '1'),
      rekamCount: Number(info.rekamCount || 0),
      penCount: Number(info.penCount || 0),
      minDate: info.minDate || '',
      maxDate: info.maxDate || ''
    });
  }
  return {
    ok: true,
    version: 3,
    dataVersion: String(manifest.dataVersion || '1'),
    rekamCount: rekamTotal,
    penetapanCount: penTotal,
    minDate: minDate,
    maxDate: maxDate,
    updatedAt: manifest.updatedAt || tdiNowWib_(),
    months: monthsArr
  };
}

function tdiUpdateRekapFromManifest_(ss, manifest, sheetNote) {
  var totalHkt = 0, bebasAwal = 0, potensiBayar = 0;
  var hasRef = 0, noRef = 0, over500 = 0, under500 = 0, totalPax = 0;
  var keys = Object.keys(manifest.months || {});
  for (var i = 0; i < keys.length; i++) {
    var info = manifest.months[keys[i]];
    var rk = info.rekap || {};
    totalPax += Number(info.rekamCount || 0);
    totalHkt += Number(rk.totalHkt || 0);
    bebasAwal += Number(rk.bebasAwal || 0);
    potensiBayar += Number(rk.potensiBayar || 0);
    hasRef += Number(rk.hasRef || 0);
    noRef += Number(rk.noRef || 0);
    over500 += Number(rk.over500 || 0);
    under500 += Number(rk.under500 || 0);
  }

  var pct = function (a, b) { return b > 0 ? ((a / b) * 100).toFixed(2) + '%' : '-'; };
  var totalPenEval = hasRef + noRef;
  var totalPriceEval = over500 + under500;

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
    ['Jumlah Bulan Tersimpan (Shards)', keys.length, '-'],
    ['Terakhir Diperbarui (WIB)', tdiNowWib_(), sheetNote || 'Sinkron']
  ];

  var sh = ss.getSheetByName(TDI_CONFIG.REKAP_SHEET);
  if (!sh) sh = ss.insertSheet(TDI_CONFIG.REKAP_SHEET);
  sh.clearContents();
  // Ensure numeric cells never inherit date formatting
  sh.getRange(2, 2, 9, 1).setNumberFormat('#,##0');
  sh.getRange(11, 2, 1, 1).setNumberFormat('@');
  sh.getRange(1, 1, rekapRows.length, 3).setValues(rekapRows);
  sh.setFrozenRows(1);
}

// ---------------------------------------------------------------------------
// Safe Sheet Helpers (Trim Empty Columns + Incremental Append)
// ---------------------------------------------------------------------------

function tdiTrimUnusedColumns_(sh, neededCols) {
  try {
    var maxCols = sh.getMaxColumns();
    if (maxCols > neededCols) sh.deleteColumns(neededCols + 1, maxCols - neededCols);
  } catch (_) {}
}

function tdiEstimateSpreadsheetCells_(ss) {
  var total = 0;
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) total += sheets[i].getMaxRows() * sheets[i].getMaxColumns();
  return total;
}

function tdiAppendSheetRows_(ss, sheetName, headers, newRows, textCols1Based) {
  if (!newRows || !newRows.length) return true;
  var sh = ss.getSheetByName(sheetName);
  if (!sh) {
    sh = ss.insertSheet(sheetName);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.setFrozenRows(1);
  }
  tdiTrimUnusedColumns_(sh, headers.length);

  var lastRow = Math.max(1, sh.getLastRow());
  var neededExtraRows = Math.max(0, (lastRow + newRows.length) - sh.getMaxRows());
  var projectedCells = tdiEstimateSpreadsheetCells_(ss) + neededExtraRows * headers.length;
  if (projectedCells > TDI_CONFIG.MAX_SHEET_CELLS) return false;

  if (neededExtraRows > 0) sh.insertRowsAfter(sh.getMaxRows(), neededExtraRows);
  var startRow = lastRow + 1;
  for (var c = 0; c < textCols1Based.length; c++) {
    sh.getRange(startRow, textCols1Based[c], newRows.length, 1).setNumberFormat('@');
  }

  var chunk = TDI_CONFIG.WRITE_CHUNK_ROWS;
  for (var s = 0; s < newRows.length; s += chunk) {
    var slice = newRows.slice(s, Math.min(newRows.length, s + chunk));
    sh.getRange(startRow + s, 1, slice.length, headers.length).setValues(slice);
  }
  return true;
}

function tdiReplaceSheetRows_(ss, sheetName, headers, rows, textCols1Based) {
  var sh = ss.getSheetByName(sheetName);
  if (!sh) sh = ss.insertSheet(sheetName);
  tdiTrimUnusedColumns_(sh, headers.length);
  sh.clearContents();
  sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  sh.setFrozenRows(1);
  if (!rows.length) return true;

  var projectedCells = tdiEstimateSpreadsheetCells_(ss) + Math.max(0, (rows.length + 1) - sh.getMaxRows()) * headers.length;
  if (projectedCells > TDI_CONFIG.MAX_SHEET_CELLS) return false;

  if (sh.getMaxRows() < rows.length + 1) sh.insertRowsAfter(sh.getMaxRows(), (rows.length + 1) - sh.getMaxRows());
  for (var c = 0; c < textCols1Based.length; c++) {
    sh.getRange(2, textCols1Based[c], rows.length, 1).setNumberFormat('@');
  }
  var chunk = TDI_CONFIG.WRITE_CHUNK_ROWS;
  for (var s = 0; s < rows.length; s += chunk) {
    var slice = rows.slice(s, Math.min(rows.length, s + chunk));
    sh.getRange(2 + s, 1, slice.length, headers.length).setValues(slice);
  }
  return true;
}

// ---------------------------------------------------------------------------
// Per-Month Merge Helper
// ---------------------------------------------------------------------------

function tdiMergeMonthData_(existingRekam, incomingRekam, existingPen, incomingPen) {
  var rekamMap = Object.create(null);
  var rekamOrder = [];
  for (var er = 0; er < existingRekam.length; er++) {
    var rk = tdiRekamKey_(existingRekam[er]);
    if (!rekamMap[rk]) rekamOrder.push(rk);
    rekamMap[rk] = existingRekam[er];
  }
  var rekamAddedRows = [];
  var rekamUpdated = 0;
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
      rekamAddedRows.push(incomingRekam[ir]);
    }
  }
  var finalRekam = [];
  for (var fr = 0; fr < rekamOrder.length; fr++) finalRekam.push(rekamMap[rekamOrder[fr]]);
  finalRekam.sort(function (a, b) {
    var da = tdiIsoDate_(a[2]), db = tdiIsoDate_(b[2]);
    if (db !== da) return db > da ? 1 : -1;
    return String(b[4] || '').localeCompare(String(a[4] || ''));
  });

  var penMap = Object.create(null);
  var penOrder = [];
  var exPenKeyed = tdiAssignPenKeys_(existingPen);
  for (var ep = 0; ep < exPenKeyed.length; ep++) {
    if (!penMap[exPenKeyed[ep].key]) penOrder.push(exPenKeyed[ep].key);
    penMap[exPenKeyed[ep].key] = exPenKeyed[ep].row;
  }
  var penAddedRows = [];
  var penUpdated = 0;
  var inPenKeyed = tdiAssignPenKeys_(incomingPen);
  for (var ip = 0; ip < inPenKeyed.length; ip++) {
    var pk = inPenKeyed[ip].key;
    if (penMap[pk]) {
      penMap[pk] = inPenKeyed[ip].row;
      penUpdated++;
    } else {
      penOrder.push(pk);
      penMap[pk] = inPenKeyed[ip].row;
      penAddedRows.push(inPenKeyed[ip].row);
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

  return {
    finalRekam: finalRekam,
    finalPen: finalPen,
    rekamAddedRows: rekamAddedRows,
    rekamUpdated: rekamUpdated,
    penAddedRows: penAddedRows,
    penUpdated: penUpdated
  };
}

// ---------------------------------------------------------------------------
// Fast Index Builder v3 (Builds Monthly Shards + Pre-Aggregated Summary Index)
// ---------------------------------------------------------------------------

function rebuildImeiFastIndex() {
  var ss = tdiGetSpreadsheet_();
  var rekamSh = ss.getSheetByName(TDI_CONFIG.REKAM_SHEET);
  var penSh = ss.getSheetByName(TDI_CONFIG.PENETAPAN_SHEET);

  if (rekamSh) tdiTrimUnusedColumns_(rekamSh, 13);
  if (penSh) tdiTrimUnusedColumns_(penSh, 29);

  var byMonthRekam = Object.create(null);
  var byMonthPen = Object.create(null);
  var readChunk = TDI_CONFIG.READ_CHUNK_ROWS;

  if (rekamSh && rekamSh.getLastRow() >= 2) {
    var lastR = rekamSh.getLastRow();
    for (var rStart = 2; rStart <= lastR; rStart += readChunk) {
      var nRows = Math.min(readChunk, lastR - rStart + 1);
      var vals = rekamSh.getRange(rStart, 1, nRows, 13).getDisplayValues();
      for (var i = 0; i < vals.length; i++) {
        var row = tdiNormalizeRekamArr_(vals[i]);
        if (!row[5] && !row[1] && !row[3] && !row[10]) continue;
        var ym = tdiMonthKey_(tdiIsoDate_(row[2]) || tdiIsoDate_(row[4]));
        if (!byMonthRekam[ym]) byMonthRekam[ym] = [];
        byMonthRekam[ym].push(row);
      }
    }
  }

  if (penSh && penSh.getLastRow() >= 2) {
    var lastP = penSh.getLastRow();
    for (var pStart = 2; pStart <= lastP; pStart += readChunk) {
      var pRows = Math.min(readChunk, lastP - pStart + 1);
      var pVals = penSh.getRange(pStart, 1, pRows, 29).getValues();
      for (var j = 0; j < pVals.length; j++) {
        var prow = tdiNormalizePenArr_(pVals[j]);
        if (!prow[1] && !prow[2] && !prow[14]) continue;
        var pym = tdiMonthKey_(tdiIsoDate_(prow[9]) || tdiIsoDate_(prow[11]) || tdiIsoDate_(prow[10]));
        if (!byMonthPen[pym]) byMonthPen[pym] = [];
        byMonthPen[pym].push(prow);
      }
    }
  }

  var props = PropertiesService.getScriptProperties();
  var oldManifest = tdiReadManifest_();
  var oldMonolithId = props.getProperty('IMEI_BUNDLE_FILE_ID');
  if (oldMonolithId) {
    try { DriveApp.getFileById(oldMonolithId).setTrashed(true); } catch (_) {}
    props.deleteProperty('IMEI_BUNDLE_FILE_ID');
  }

  var allMonthsSet = Object.create(null);
  Object.keys(byMonthRekam).forEach(function (k) { allMonthsSet[k] = true; });
  Object.keys(byMonthPen).forEach(function (k) { allMonthsSet[k] = true; });
  var monthKeys = Object.keys(allMonthsSet).sort();

  var nextDataVer = String((Number(props.getProperty('IMEI_DATA_VER') || '0') || 0) + 1);
  var newManifest = { version: 3, dataVersion: nextDataVer, updatedAt: tdiNowWib_(), months: {} };
  var newSummaryIdx = { version: 3, dataVersion: nextDataVer, updatedAt: newManifest.updatedAt, months: {} };

  for (var m = 0; m < monthKeys.length; m++) {
    var ymKey = monthKeys[m];
    var merged = tdiMergeMonthData_([], byMonthRekam[ymKey] || [], [], byMonthPen[ymKey] || []);
    var mSummary = tdiBuildMonthSummaryObj_(ymKey, nextDataVer, merged.finalRekam, merged.finalPen);

    var oldShardId = (oldManifest && oldManifest.months && oldManifest.months[ymKey])
      ? oldManifest.months[ymKey].fileId
      : null;

    var fileId = tdiWriteDriveGzip_(
      TDI_CONFIG.SHARD_PREFIX + ymKey + '.json.gz',
      { version: 3, ym: ymKey, rekamRows: merged.finalRekam, penetapanRows: merged.finalPen },
      oldShardId
    );

    newManifest.months[ymKey] = {
      fileId: fileId,
      ver: nextDataVer,
      rekamCount: merged.finalRekam.length,
      penCount: merged.finalPen.length,
      minDate: mSummary.minDate,
      maxDate: mSummary.maxDate,
      rekap: mSummary.rekap
    };
    newSummaryIdx.months[ymKey] = mSummary;
  }

  if (oldManifest && oldManifest.months) {
    Object.keys(oldManifest.months).forEach(function (oldYm) {
      if (!newManifest.months[oldYm] && oldManifest.months[oldYm].fileId) {
        try { DriveApp.getFileById(oldManifest.months[oldYm].fileId).setTrashed(true); } catch (_) {}
      }
    });
  }

  tdiSaveSummaryIndex_(newSummaryIdx);
  var meta = tdiSaveManifest_(newManifest);
  tdiUpdateRekapFromManifest_(ss, newManifest, 'Index v3 (' + monthKeys.length + ' bulan)');
  return meta;
}

/**
 * Fast summary-index builder from existing v2 Drive shards (if summary file doesn't exist yet).
 */
function tdiEnsureSummaryIndex_(manifest) {
  var existing = tdiReadSummaryIndex_();
  if (existing && existing.months && String(existing.dataVersion || '') === String(manifest.dataVersion || '')) {
    return existing;
  }
  var sumIdx = { version: 3, dataVersion: String(manifest.dataVersion || '1'), updatedAt: manifest.updatedAt || tdiNowWib_(), months: {} };
  var keys = Object.keys(manifest.months || {}).sort();
  for (var i = 0; i < keys.length; i++) {
    var ym = keys[i];
    var info = manifest.months[ym];
    var shard = info && info.fileId ? tdiReadDriveGzipById_(info.fileId) : null;
    if (shard) {
      sumIdx.months[ym] = tdiBuildMonthSummaryObj_(ym, info.ver, shard.rekamRows || [], shard.penetapanRows || []);
    }
  }
  tdiSaveSummaryIndex_(sumIdx);
  return sumIdx;
}

// ---------------------------------------------------------------------------
// v3 ZERO-OOM SERVER-SIDE QUERY ENGINE (Returns ~25 KB JSON!)
// ---------------------------------------------------------------------------

function tdiHandleMeta_() {
  var manifest = tdiReadManifest_();
  if (manifest) return tdiBuildMetaFromManifest_(manifest);
  return rebuildImeiFastIndex();
}

function tdiResolveQueryRange_(preset, dateFrom, dateTo, minDate, maxDate) {
  var p = String(preset || '').toLowerCase();
  if (p === 'all') return { from: minDate || '', to: maxDate || '' };
  if (maxDate) {
    if (p === 'today') return { from: maxDate, to: maxDate };
    if (p === '7d') return { from: tdiShiftIso_(maxDate, -6), to: maxDate };
    if (p === '30d') return { from: tdiShiftIso_(maxDate, -29), to: maxDate };
    if (p === 'month') return { from: maxDate.slice(0, 7) + '-01', to: maxDate };
  }
  return { from: String(dateFrom || ''), to: String(dateTo || '') };
}

function tdiHandleQueryImei_(req) {
  var manifest = tdiReadManifest_();
  if (!manifest) {
    rebuildImeiFastIndex();
    manifest = tdiReadManifest_();
  }
  if (!manifest || !manifest.months || Object.keys(manifest.months).length === 0) {
    return { ok: true, empty: true, meta: { dataVersion: '0', rekamCount: 0, penetapanCount: 0, minDate: '', maxDate: '', months: [] } };
  }

  var meta = tdiBuildMetaFromManifest_(manifest);
  var preset = String(req.preset || '').toLowerCase();
  var range = tdiResolveQueryRange_(preset, req.dateFrom, req.dateTo, meta.minDate, meta.maxDate);
  var from = range.from;
  var to = range.to;
  var status = String(req.status || 'ALL').toUpperCase();
  var refFilter = String(req.ref || 'ALL').toUpperCase();
  var q = String(req.search || '').trim().toLowerCase();
  var subtab = String(req.subtab || 'penetapan').toLowerCase();
  var sortMode = String(req.sort || 'date').toLowerCase();
  var page = Math.max(1, Number(req.page) || 1);
  var pageSize = 20;
  var chunkSize = TDI_CONFIG.QUERY_CHUNK_SIZE; // 100 rows = 5 pages
  var chunkStart = Math.floor(((page - 1) * pageSize) / chunkSize) * chunkSize;

  var allMonthKeys = Object.keys(manifest.months).sort();
  var matchingMonths = allMonthKeys.filter(function (ym) {
    var info = manifest.months[ym];
    if (from && info.maxDate && info.maxDate < from) return false;
    if (to && info.minDate && info.minDate > to) return false;
    return true;
  });

  // FAST PATH (~1s!): No status/ref/search filter + full-month alignment + within first 100 rows (date sort) OR officers subtab
  var isWholeMonthRange = true;
  for (var wm = 0; wm < matchingMonths.length; wm++) {
    var mi = manifest.months[matchingMonths[wm]];
    if (from && mi.minDate && from > mi.minDate) { isWholeMonthRange = false; break; }
    if (to && mi.maxDate && to < mi.maxDate) { isWholeMonthRange = false; break; }
  }

  var canUseSummaryFastPath =
    status === 'ALL' &&
    refFilter === 'ALL' &&
    !q &&
    isWholeMonthRange &&
    (subtab === 'officers' || (sortMode === 'date' && chunkStart === 0));

  if (canUseSummaryFastPath) {
    var sumIdx = tdiEnsureSummaryIndex_(manifest);
    var selectedSummaries = [];
    for (var si = 0; si < matchingMonths.length; si++) {
      if (sumIdx.months[matchingMonths[si]]) selectedSummaries.push(sumIdx.months[matchingMonths[si]]);
    }
    var mergedAnalytics = tdiMergeMonthSummaries_(selectedSummaries);

    // Collect top 100 latest rows across matching months (descending month order)
    var tableRows = [];
    var tableTotal = 0;
    if (subtab === 'officers') {
      var offs = mergedAnalytics.officers.slice().sort(function (a, b) {
        if (sortMode === 'underref') return b.underRef - a.underRef || b.penQrCount - a.penQrCount;
        if (sortMode === 'pungutan') return b.pungutan - a.pungutan;
        return (b.penQrCount + b.rekamCount) - (a.penQrCount + a.rekamCount);
      });
      tableTotal = offs.length;
      tableRows = offs.slice(chunkStart, chunkStart + chunkSize);
    } else {
      var revMonths = matchingMonths.slice().reverse();
      for (var rm = 0; rm < revMonths.length && tableRows.length < chunkSize; rm++) {
        var ms = sumIdx.months[revMonths[rm]];
        if (!ms) continue;
        var src = subtab === 'rekam' ? (ms.sampleRekam || []) : (ms.samplePenetapan || []);
        for (var sr = 0; sr < src.length && tableRows.length < chunkSize; sr++) {
          tableRows.push(src[sr]);
        }
      }
      tableTotal = subtab === 'rekam' ? mergedAnalytics.totalRegistrations : mergedAnalytics.totalPenetapanHkt;
    }

    // Strip heavy officers array from analytics payload when not needed
    var lightAnalytics = tdiShallowCloneWithoutOfficers_(mergedAnalytics);

    return {
      ok: true,
      fastPath: true,
      meta: meta,
      resolvedFrom: from,
      resolvedTo: to,
      filteredRekamCount: mergedAnalytics.totalRegistrations,
      filteredPenetapanCount: mergedAnalytics.totalPenetapanHkt,
      analytics: lightAnalytics,
      subtab: subtab,
      chunkStart: chunkStart,
      tableTotal: tableTotal,
      tableRows: tableRows
    };
  }

  // STREAMING SHARD PATH: Load ONLY matching month shard(s) 1-by-1 so RAM stays tiny!
  var filteredRekamOut = [];
  var filteredPenOut = [];
  var totalHkt = 0, bebasLangsung = 0, penelitian = 0;
  var hasilBebas = 0, hasilBilling = 0, hasilBppm = 0, pending = 0;
  var regStatus = { PEMBEBASAN: 0, BILLING: 0, BPPM: 0, PENDING: 0 };
  var refStatus = { SAMA: 0, LEBIH_BESAR: 0, LEBIH_KECIL: 0, TIDAK_ADA: 0 };
  var priceOver500 = 0, priceUnderOrEq500 = 0, pmiDevices = 0;
  var pmiQrSet = Object.create(null);
  var dailyMap = Object.create(null);
  var devRekamMap = Object.create(null);
  var devPenMap = Object.create(null);
  var voyMap = Object.create(null);
  var ctryMap = Object.create(null);
  var offMap = Object.create(null);
  var seenDocs = Object.create(null);
  var offQrSeen = Object.create(null);
  var slaBuckets = Object.create(null);
  var slaSum = 0, slaCount = 0;
  var rekamMatchCount = 0, penMatchCount = 0;

  // Iterate months newest-first so date-sorted rows naturally arrive newest-first
  var descMonths = matchingMonths.slice().reverse();
  for (var miIdx = 0; miIdx < descMonths.length; miIdx++) {
    var ymKey = descMonths[miIdx];
    var mInfo = manifest.months[ymKey];
    var shard = (mInfo && mInfo.fileId) ? tdiReadDriveGzipById_(mInfo.fileId) : null;
    if (!shard) continue;

    // 1. Scan Rekam in this month shard
    var rRows = shard.rekamRows || [];
    for (var ri = 0; ri < rRows.length; ri++) {
      var r = rRows[ri];
      var rd = tdiIsoDate_(r[2]) || tdiIsoDate_(r[4]);
      if (from && (!rd || rd < from)) continue;
      if (to && (!rd || rd > to)) continue;
      var stA = String(r[8] || '').toUpperCase();
      var stP = String(r[12] || '').toUpperCase();
      var effSt = stP || (stA === 'PEMBEBASAN' ? 'PEMBEBASAN' : 'PENDING');
      if (status !== 'ALL' && effSt !== status) continue;
      if (q) {
        var rBlob = (String(r[1]) + ' ' + String(r[5]) + ' ' + String(r[3]) + ' ' + String(r[7]) + ' ' + String(r[10]) + ' ' + String(r[11]) + ' ' + stA + ' ' + stP).toLowerCase();
        if (rBlob.indexOf(q) === -1) continue;
      }

      rekamMatchCount++;
      var h1 = String(r[10] || '').toUpperCase();
      var h2 = String(r[11] || '').toUpperCase();
      var dCnt = (h1 ? 1 : 0) + (h2 ? 1 : 0) || 1;
      totalHkt += dCnt;
      if (stA === 'PEMBEBASAN') bebasLangsung++;
      else {
        penelitian++;
        if (stP === 'PEMBEBASAN') hasilBebas++;
        else if (stP === 'BILLING') hasilBilling++;
        else if (stP === 'BPPM') hasilBppm++;
        else pending++;
      }
      if (rd) {
        if (!dailyMap[rd]) dailyMap[rd] = { date: rd, regCount: 0, hktCount: 0, pungutan: 0 };
        dailyMap[rd].regCount++;
        dailyMap[rd].hktCount += dCnt;
      }
      var rOff = String(r[7] || '').toUpperCase();
      if (rOff && rOff !== '-') {
        if (!offMap[rOff]) offMap[rOff] = { name: rOff, nip: String(r[6] || ''), rekamCount: 0, penQrCount: 0, penHkt: 0, billingCount: 0, underRef: 0, pungutan: 0, slaSum: 0, slaCount: 0 };
        offMap[rOff].rekamCount++;
        if (!offMap[rOff].nip && r[6]) offMap[rOff].nip = String(r[6]);
      }
      if (h1 && h1 !== '-') devRekamMap[h1] = (devRekamMap[h1] || 0) + 1;
      if (h2 && h2 !== '-') devRekamMap[h2] = (devRekamMap[h2] || 0) + 1;

      if (subtab === 'rekam') {
        if (rekamMatchCount > chunkStart && filteredRekamOut.length < chunkSize) {
          filteredRekamOut.push(tdiFormatRekamRowOut_(r));
        }
      }
    }

    // 2. Scan Penetapan in this month shard
    var pRows = shard.penetapanRows || [];
    for (var pi = 0; pi < pRows.length; pi++) {
      var p = pRows[pi];
      var pd = tdiIsoDate_(p[9]) || tdiIsoDate_(p[11]) || tdiIsoDate_(p[10]);
      if (from && (!pd || pd < from)) continue;
      if (to && (!pd || pd > to)) continue;
      var pSt = String(p[17] || 'PENDING').toUpperCase();
      if (status !== 'ALL' && pSt !== status) continue;
      var pRef = String(p[24] || 'TIDAK ADA REFERENSI HARGA').toUpperCase();
      if (refFilter !== 'ALL' && pRef !== refFilter) continue;
      if (q) {
        var pBlob = (String(p[1]) + ' ' + String(p[2]) + ' ' + String(p[3]) + ' ' + String(p[5]) + ' ' + String(p[8]) + ' ' + String(p[14]) + ' ' + String(p[15]) + ' ' + String(p[7]) + ' ' + pSt + ' ' + pRef + ' ' + String(p[22])).toLowerCase();
        if (pBlob.indexOf(q) === -1) continue;
      }

      penMatchCount++;
      if (pSt === 'PEMBEBASAN') regStatus.PEMBEBASAN++;
      else if (pSt === 'BILLING') regStatus.BILLING++;
      else if (pSt === 'BPPM') regStatus.BPPM++;
      else regStatus.PENDING++;

      if (pRef === 'SAMA DENGAN REFERENSI') refStatus.SAMA++;
      else if (pRef === 'LEBIH BESAR DARI REFERENSI') refStatus.LEBIH_BESAR++;
      else if (pRef === 'LEBIH KECIL DARI REFERENSI') refStatus.LEBIH_KECIL++;
      else refStatus.TIDAK_ADA++;

      var usd = tdiNum_(p[23]);
      if (usd > 500) priceOver500++;
      else if (usd > 0) priceUnderOrEq500++;

      var qrKey = String(p[1] || p[8] || (String(p[2] || '') + '|' + pd + '|' + String(p[11] || '')));
      if (String(p[22] || '').toLowerCase().indexOf('migran') !== -1) {
        pmiDevices++;
        pmiQrSet[qrKey] = true;
      }

      var merk = String(p[14] || '').toUpperCase();
      if (merk && merk !== '-') devPenMap[merk] = (devPenMap[merk] || 0) + 1;
      var voy = String(p[5] || '').toUpperCase();
      if (voy && voy !== '-') voyMap[voy] = (voyMap[voy] || 0) + 1;
      var ctry = String(p[4] || '').toUpperCase();
      if (ctry && ctry !== '-') {
        var cn = ctry === 'ID' ? 'IDN' : ctry;
        ctryMap[cn] = (ctryMap[cn] || 0) + 1;
      }

      var bm = Math.round(tdiNum_(p[25]));
      var ppn = Math.round(tdiNum_(p[26]));
      var pph = Math.round(tdiNum_(p[27]));
      var totP = Math.round(tdiNum_(p[28]));
      var pOff = String(p[7] || '').toUpperCase();

      var tRek = tdiParseTs_(p[11]);
      var tPen = tdiParseTs_(p[12]);
      var sla = null;
      if (tRek > 0 && tPen >= tRek) {
        var dMin = (tPen - tRek) / 60000;
        if (dMin <= 1440) sla = Math.round(dMin * 10) / 10;
      }

      if (!seenDocs[qrKey]) {
        seenDocs[qrKey] = { bm: bm, ppn: ppn, pph: pph, totalPungutan: totP, dateStr: pd, officer: pOff };
        if (sla !== null) {
          slaSum += sla;
          slaCount++;
          var bk = String(Math.round(sla));
          slaBuckets[bk] = (slaBuckets[bk] || 0) + 1;
        }
      } else if (totP > seenDocs[qrKey].totalPungutan) {
        seenDocs[qrKey].bm = bm;
        seenDocs[qrKey].ppn = ppn;
        seenDocs[qrKey].pph = pph;
        seenDocs[qrKey].totalPungutan = totP;
      }

      if (pOff && pOff !== '-') {
        if (!offMap[pOff]) offMap[pOff] = { name: pOff, nip: String(p[6] || ''), rekamCount: 0, penQrCount: 0, penHkt: 0, billingCount: 0, underRef: 0, pungutan: 0, slaSum: 0, slaCount: 0 };
        var oo = offMap[pOff];
        if (!oo.nip && p[6]) oo.nip = String(p[6]);
        oo.penHkt++;
        if (pRef === 'LEBIH KECIL DARI REFERENSI') oo.underRef++;
        var oqk = pOff + '||' + qrKey;
        if (!offQrSeen[oqk]) {
          offQrSeen[oqk] = true;
          oo.penQrCount++;
          if (pSt === 'BILLING' || pSt === 'BPPM') oo.billingCount++;
          if (sla !== null) { oo.slaSum += sla; oo.slaCount++; }
        }
      }

      if (subtab === 'penetapan') {
        if (sortMode === 'date') {
          if (penMatchCount > chunkStart && filteredPenOut.length < chunkSize) {
            filteredPenOut.push(tdiFormatPenRowOut_(p));
          }
        } else {
          // Keep bounded candidate pool for custom sort (pungutan / usd / underref)
          filteredPenOut.push(tdiFormatPenRowOut_(p));
        }
      }
    }
  }

  var totalBm = 0, totalPpn = 0, totalPph = 0, totalPungutan = 0, paidDocCount = 0;
  var docKeys = Object.keys(seenDocs);
  for (var dk = 0; dk < docKeys.length; dk++) {
    var dObj = seenDocs[docKeys[dk]];
    totalBm += dObj.bm;
    totalPpn += dObj.ppn;
    totalPph += dObj.pph;
    totalPungutan += dObj.totalPungutan;
    if (dObj.totalPungutan > 0) paidDocCount++;
    if (dObj.dateStr) {
      if (!dailyMap[dObj.dateStr]) dailyMap[dObj.dateStr] = { date: dObj.dateStr, regCount: 0, hktCount: 0, pungutan: 0 };
      dailyMap[dObj.dateStr].pungutan += dObj.totalPungutan;
      if (rekamMatchCount === 0) dailyMap[dObj.dateStr].regCount++;
    }
    if (dObj.officer && offMap[dObj.officer]) offMap[dObj.officer].pungutan += dObj.totalPungutan;
  }

  var hasRefCount = refStatus.SAMA + refStatus.LEBIH_BESAR + refStatus.LEBIH_KECIL;
  var totalRefEval = hasRefCount + refStatus.TIDAK_ADA;
  var activeDevMap = Object.keys(devRekamMap).length > 0 ? devRekamMap : devPenMap;

  var analytics = {
    totalRegistrations: rekamMatchCount > 0 ? rekamMatchCount : docKeys.length,
    totalHkt: totalHkt > 0 ? totalHkt : penMatchCount,
    totalPenetapanHkt: penMatchCount,
    uniquePenetapanQr: docKeys.length,
    rekamFunnel: { bebasLangsung: bebasLangsung, penelitian: penelitian, hasilBebas: hasilBebas, hasilBilling: hasilBilling, hasilBppm: hasilBppm, pending: pending },
    regStatusCounts: regStatus,
    refStatusCounts: refStatus,
    hasRefCount: hasRefCount,
    totalRefEvaluated: totalRefEval,
    hasRefPct: totalRefEval > 0 ? (hasRefCount / totalRefEval) * 100 : 0,
    underRefPct: hasRefCount > 0 ? (refStatus.LEBIH_KECIL / hasRefCount) * 100 : 0,
    priceOver500: priceOver500,
    priceUnderOrEq500: priceUnderOrEq500,
    pmiDevices: pmiDevices,
    pmiQrCount: Object.keys(pmiQrSet).length,
    totalBm: totalBm,
    totalPpn: totalPpn,
    totalPph: totalPph,
    totalPungutan: totalPungutan,
    paidDocCount: paidDocCount,
    medianSla: tdiComputeBucketMedian_(slaBuckets, slaCount),
    avgSla: slaCount > 0 ? Math.round((slaSum / slaCount) * 10) / 10 : null,
    dailySeries: Object.keys(dailyMap).sort().map(function (d) { return dailyMap[d]; }),
    topDevices: tdiTopMapEntries_(activeDevMap, 10),
    topVoyages: tdiTopMapEntries_(voyMap, 10),
    topCountries: tdiTopMapEntries_(ctryMap, 10)
  };

  var finalTableRows = [];
  var finalTableTotal = 0;

  if (subtab === 'officers') {
    var offsList = Object.keys(offMap).map(function (k) {
      var o = offMap[k];
      return {
        name: o.name, nip: o.nip || '-', rekamCount: o.rekamCount,
        penQrCount: o.penQrCount, penHkt: o.penHkt, billingCount: o.billingCount,
        underRef: o.underRef, pungutan: o.pungutan,
        medianSla: o.slaCount > 0 ? Math.round((o.slaSum / o.slaCount) * 10) / 10 : null
      };
    });
    offsList.sort(function (a, b) {
      if (sortMode === 'underref') return b.underRef - a.underRef || b.penQrCount - a.penQrCount;
      if (sortMode === 'pungutan') return b.pungutan - a.pungutan;
      return (b.penQrCount + b.rekamCount) - (a.penQrCount + a.rekamCount);
    });
    finalTableTotal = offsList.length;
    finalTableRows = offsList.slice(chunkStart, chunkStart + chunkSize);
  } else if (subtab === 'rekam') {
    finalTableTotal = rekamMatchCount;
    finalTableRows = filteredRekamOut;
  } else {
    if (sortMode !== 'date') {
      filteredPenOut.sort(function (a, b) {
        if (sortMode === 'pungutan') return b.totalPungutan - a.totalPungutan || b.hargaPetugasUsd - a.hargaPetugasUsd;
        if (sortMode === 'usd') return b.hargaPetugasUsd - a.hargaPetugasUsd;
        if (sortMode === 'underref') {
          var ua = a.hargaRefStatus === 'LEBIH KECIL DARI REFERENSI' ? 1 : 0;
          var ub = b.hargaRefStatus === 'LEBIH KECIL DARI REFERENSI' ? 1 : 0;
          if (ub !== ua) return ub - ua;
          return b.hargaPetugasUsd - a.hargaPetugasUsd;
        }
        return (b.dateStr || '').localeCompare(a.dateStr || '') || b.totalPungutan - a.totalPungutan;
      });
      finalTableRows = filteredPenOut.slice(chunkStart, chunkStart + chunkSize);
    } else {
      finalTableRows = filteredPenOut;
    }
    finalTableTotal = penMatchCount;
  }

  return {
    ok: true,
    fastPath: false,
    meta: meta,
    resolvedFrom: from,
    resolvedTo: to,
    filteredRekamCount: rekamMatchCount,
    filteredPenetapanCount: penMatchCount,
    analytics: analytics,
    subtab: subtab,
    chunkStart: chunkStart,
    tableTotal: finalTableTotal,
    tableRows: finalTableRows
  };
}

function tdiShallowCloneWithoutOfficers_(a) {
  var out = {};
  Object.keys(a).forEach(function (k) { if (k !== 'officers') out[k] = a[k]; });
  return out;
}

/**
 * On-demand export endpoint (caps at max 15,000 rows per request to stay fast on mobile).
 */
function tdiHandleExportImei_(req) {
  var manifest = tdiReadManifest_();
  if (!manifest) return { ok: false, error: 'Database IMEI belum siap.' };
  var meta = tdiBuildMetaFromManifest_(manifest);
  var range = tdiResolveQueryRange_(req.preset, req.dateFrom, req.dateTo, meta.minDate, meta.maxDate);
  var from = range.from, to = range.to;
  var status = String(req.status || 'ALL').toUpperCase();
  var refFilter = String(req.ref || 'ALL').toUpperCase();
  var q = String(req.search || '').trim().toLowerCase();
  var subtab = String(req.subtab || 'penetapan').toLowerCase();
  var maxRows = Math.max(500, Math.min(15000, Number(req.limit) || 10000));

  var descMonths = Object.keys(manifest.months).sort().reverse().filter(function (ym) {
    var info = manifest.months[ym];
    if (from && info.maxDate && info.maxDate < from) return false;
    if (to && info.minDate && info.minDate > to) return false;
    return true;
  });

  var rows = [];
  var truncated = false;
  for (var i = 0; i < descMonths.length && !truncated; i++) {
    var info = manifest.months[descMonths[i]];
    var shard = info && info.fileId ? tdiReadDriveGzipById_(info.fileId) : null;
    if (!shard) continue;

    if (subtab === 'rekam') {
      var rr = shard.rekamRows || [];
      for (var ri = 0; ri < rr.length; ri++) {
        var r = rr[ri];
        var rd = tdiIsoDate_(r[2]) || tdiIsoDate_(r[4]);
        if (from && (!rd || rd < from)) continue;
        if (to && (!rd || rd > to)) continue;
        var stA = String(r[8] || '').toUpperCase();
        var stP = String(r[12] || '').toUpperCase();
        var effSt = stP || (stA === 'PEMBEBASAN' ? 'PEMBEBASAN' : 'PENDING');
        if (status !== 'ALL' && effSt !== status) continue;
        if (q && (String(r[1]) + ' ' + String(r[5]) + ' ' + String(r[3]) + ' ' + String(r[7]) + ' ' + String(r[10]) + ' ' + String(r[11])).toLowerCase().indexOf(q) === -1) continue;
        rows.push(tdiFormatRekamRowOut_(r));
        if (rows.length >= maxRows) { truncated = true; break; }
      }
    } else {
      var pr = shard.penetapanRows || [];
      for (var pi = 0; pi < pr.length; pi++) {
        var p = pr[pi];
        var pd = tdiIsoDate_(p[9]) || tdiIsoDate_(p[11]) || tdiIsoDate_(p[10]);
        if (from && (!pd || pd < from)) continue;
        if (to && (!pd || pd > to)) continue;
        var pSt = String(p[17] || 'PENDING').toUpperCase();
        if (status !== 'ALL' && pSt !== status) continue;
        var pRef = String(p[24] || 'TIDAK ADA REFERENSI HARGA').toUpperCase();
        if (refFilter !== 'ALL' && pRef !== refFilter) continue;
        if (q && (String(p[1]) + ' ' + String(p[2]) + ' ' + String(p[3]) + ' ' + String(p[5]) + ' ' + String(p[8]) + ' ' + String(p[14]) + ' ' + String(p[7])).toLowerCase().indexOf(q) === -1) continue;
        rows.push(tdiFormatPenRowOut_(p));
        if (rows.length >= maxRows) { truncated = true; break; }
      }
    }
  }

  return { ok: true, subtab: subtab, rows: rows, truncated: truncated, resolvedFrom: from, resolvedTo: to };
}

function tdiHandleFetchMonth_(req) {
  var ym = String(req.ym || '').trim();
  var part = String(req.part || 'all').toLowerCase();
  var offset = Math.max(0, Number(req.offset) || 0);
  var limit = Math.max(1000, Math.min(20000, Number(req.limit) || 15000));

  var manifest = tdiReadManifest_();
  var info = manifest && manifest.months ? manifest.months[ym] : null;
  if (!info || !info.fileId) return { ok: false, code: 'MONTH_NOT_FOUND', error: 'Data bulan ' + ym + ' tidak ditemukan.' };

  var shard = tdiReadDriveGzipById_(info.fileId);
  if (!shard) return { ok: false, code: 'SHARD_READ_ERROR', error: 'Gagal membaca shard bulan ' + ym + '.' };

  if (part === 'rekam') {
    var rAll = shard.rekamRows || [];
    var rSlice = rAll.slice(offset, offset + limit);
    return { ok: true, ym: ym, ver: String(info.ver || '1'), part: 'rekam', offset: offset, total: rAll.length, hasMore: offset + rSlice.length < rAll.length, rows: rSlice };
  }
  if (part === 'penetapan') {
    var pAll = shard.penetapanRows || [];
    var pSlice = pAll.slice(offset, offset + limit);
    return { ok: true, ym: ym, ver: String(info.ver || '1'), part: 'penetapan', offset: offset, total: pAll.length, hasMore: offset + pSlice.length < pAll.length, rows: pSlice };
  }
  return { ok: true, ym: ym, ver: String(info.ver || '1'), rekamRows: shard.rekamRows || [], penetapanRows: shard.penetapanRows || [] };
}

// ---------------------------------------------------------------------------
// Chunked Excel Upload & Fast O(1-month) Merge (Updates Shards + Summary Index)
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
    var inRekamByMonth = Object.create(null);
    var inPenByMonth = Object.create(null);
    var touchedMonths = Object.create(null);

    for (var i = 0; i < sess.rekamChunkIds.length; i++) {
      var rc = tdiReadDriveGzipById_(sess.rekamChunkIds[i]) || [];
      for (var ri = 0; ri < rc.length; ri++) {
        var rRow = tdiNormalizeRekamArr_(rc[ri]);
        if (!rRow[5] && !rRow[1] && !rRow[3] && !rRow[10]) continue;
        var rYm = tdiMonthKey_(tdiIsoDate_(rRow[2]) || tdiIsoDate_(rRow[4]));
        if (!inRekamByMonth[rYm]) inRekamByMonth[rYm] = [];
        inRekamByMonth[rYm].push(rRow);
        touchedMonths[rYm] = true;
      }
    }

    for (var j = 0; j < sess.penChunkIds.length; j++) {
      var pc = tdiReadDriveGzipById_(sess.penChunkIds[j]) || [];
      for (var pi = 0; pi < pc.length; pi++) {
        var pRow = tdiNormalizePenArr_(pc[pi]);
        if (!pRow[1] && !pRow[2] && !pRow[14]) continue;
        var pYm = tdiMonthKey_(tdiIsoDate_(pRow[9]) || tdiIsoDate_(pRow[11]) || tdiIsoDate_(pRow[10]));
        if (!inPenByMonth[pYm]) inPenByMonth[pYm] = [];
        inPenByMonth[pYm].push(pRow);
        touchedMonths[pYm] = true;
      }
    }

    var manifest = tdiReadManifest_();
    var summaryIdx = null;
    if (sess.mode === 'replace') {
      if (manifest && manifest.months) {
        Object.keys(manifest.months).forEach(function (k) {
          if (manifest.months[k].fileId) {
            try { DriveApp.getFileById(manifest.months[k].fileId).setTrashed(true); } catch (_) {}
          }
        });
      }
      manifest = { version: 3, dataVersion: '0', updatedAt: tdiNowWib_(), months: {} };
      summaryIdx = { version: 3, dataVersion: '0', updatedAt: manifest.updatedAt, months: {} };
    } else {
      if (!manifest) {
        rebuildImeiFastIndex();
        manifest = tdiReadManifest_() || { version: 3, dataVersion: '0', updatedAt: tdiNowWib_(), months: {} };
      }
      summaryIdx = tdiEnsureSummaryIndex_(manifest);
    }

    var props = PropertiesService.getScriptProperties();
    var nextVer = String((Number(props.getProperty('IMEI_DATA_VER') || manifest.dataVersion || '0') || 0) + 1);
    manifest.dataVersion = nextVer;
    manifest.updatedAt = tdiNowWib_();
    summaryIdx.dataVersion = nextVer;
    summaryIdx.updatedAt = manifest.updatedAt;

    var totalRekamAdded = 0, totalRekamUpdated = 0;
    var totalPenAdded = 0, totalPenUpdated = 0;
    var allAddedRekamRows = [];
    var allAddedPenRows = [];
    var allFinalRekamReplace = [];
    var allFinalPenReplace = [];

    var ymKeys = Object.keys(touchedMonths).sort();
    for (var m = 0; m < ymKeys.length; m++) {
      var ym = ymKeys[m];
      var prevInfo = manifest.months[ym] || null;
      var exShard = (prevInfo && prevInfo.fileId) ? tdiReadDriveGzipById_(prevInfo.fileId) : null;
      var exRekam = exShard ? (exShard.rekamRows || []) : [];
      var exPen = exShard ? (exShard.penetapanRows || []) : [];

      var merged = tdiMergeMonthData_(exRekam, inRekamByMonth[ym] || [], exPen, inPenByMonth[ym] || []);
      var mSummary = tdiBuildMonthSummaryObj_(ym, nextVer, merged.finalRekam, merged.finalPen);

      var newShardId = tdiWriteDriveGzip_(
        TDI_CONFIG.SHARD_PREFIX + ym + '.json.gz',
        { version: 3, ym: ym, rekamRows: merged.finalRekam, penetapanRows: merged.finalPen },
        prevInfo ? prevInfo.fileId : null
      );

      manifest.months[ym] = {
        fileId: newShardId,
        ver: nextVer,
        rekamCount: merged.finalRekam.length,
        penCount: merged.finalPen.length,
        minDate: mSummary.minDate,
        maxDate: mSummary.maxDate,
        rekap: mSummary.rekap
      };
      summaryIdx.months[ym] = mSummary;

      totalRekamAdded += merged.rekamAddedRows.length;
      totalRekamUpdated += merged.rekamUpdated;
      totalPenAdded += merged.penAddedRows.length;
      totalPenUpdated += merged.penUpdated;

      if (sess.mode === 'replace') {
        allFinalRekamReplace = allFinalRekamReplace.concat(merged.finalRekam);
        allFinalPenReplace = allFinalPenReplace.concat(merged.finalPen);
      } else {
        allAddedRekamRows = allAddedRekamRows.concat(merged.rekamAddedRows);
        allAddedPenRows = allAddedPenRows.concat(merged.penAddedRows);
      }
    }

    tdiSaveSummaryIndex_(summaryIdx);
    var meta = tdiSaveManifest_(manifest);

    var ss = tdiGetSpreadsheet_();
    var sheetSynced = true;
    var sheetNote = 'Sinkron';
    try {
      if (sess.mode === 'replace') {
        var rOk = tdiReplaceSheetRows_(ss, TDI_CONFIG.REKAM_SHEET, TDI_REKAM_HEADERS, allFinalRekamReplace, [1, 2, 3, 4, 7]);
        var pOk = tdiReplaceSheetRows_(ss, TDI_CONFIG.PENETAPAN_SHEET, TDI_PENETAPAN_HEADERS, allFinalPenReplace, [1, 2, 3, 7, 10, 14]);
        sheetSynced = rOk && pOk;
      } else {
        var raOk = tdiAppendSheetRows_(ss, TDI_CONFIG.REKAM_SHEET, TDI_REKAM_HEADERS, allAddedRekamRows, [1, 2, 3, 4, 7]);
        var paOk = tdiAppendSheetRows_(ss, TDI_CONFIG.PENETAPAN_SHEET, TDI_PENETAPAN_HEADERS, allAddedPenRows, [1, 2, 3, 7, 10, 14]);
        sheetSynced = raOk && paOk;
      }
      if (!sheetSynced) sheetNote = 'Arsip penuh di Drive Shards (batas 10 juta sel Sheets)';
      tdiUpdateRekapFromManifest_(ss, manifest, sheetNote);
      tdiAppendAudit_(
        ss,
        username,
        'UPLOAD_' + sess.mode.toUpperCase(),
        'months=' + ymKeys.join(',') + ' | files=' + sess.files.join(',') + ' | +rekam=' + totalRekamAdded + ' +pen=' + totalPenAdded + (sheetSynced ? '' : ' [DRIVE_ARCHIVE]'),
        meta.rekamCount + meta.penetapanCount
      );
    } catch (sheetErr) {
      sheetSynced = false;
      sheetNote = 'Tersimpan di Drive Shards (Sheet warning: ' + String(sheetErr) + ')';
      try { tdiUpdateRekapFromManifest_(ss, manifest, 'Drive Shards Aktif'); } catch (_) {}
    }

    return {
      ok: true,
      meta: meta,
      sheetSynced: sheetSynced,
      sheetNote: sheetNote,
      stats: {
        monthsTouched: ymKeys,
        rekamAdded: totalRekamAdded,
        rekamUpdated: totalRekamUpdated,
        rekamTotal: meta.rekamCount,
        penetapanAdded: totalPenAdded,
        penetapanUpdated: totalPenUpdated,
        penetapanTotal: meta.penetapanCount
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

// ---------------------------------------------------------------------------
// Absen PDTT — Server-Side Shift Mapping from Live IMEI (DATA REKAM IMEI)
// Exact roster logic:
//   PG 07:30-16:15 | SR 15:30-00:15 | DH 23:30-08:15 (Indeks: DH=0, PG=1, SR=2)
//   Overlap windows (07:30-08:15, 15:30-16:15, 23:30-00:15) dialokasikan penuh
//   ke shift non-irisan mayoritas petugas pada transisi terkait (tie -> shift baru).
//   Boundary +-1 hari dipindai agar DH 23:30-24:00 (H-1) & SR 00:00-00:15 (H+1)
//   masuk tepat pada tanggal mulai shift.
// ---------------------------------------------------------------------------

function tdiParseWaktuRekam_(v) {
  if (!v) return null;
  if (v instanceof Date || Object.prototype.toString.call(v) === '[object Date]') {
    var t = v.getTime();
    if (isNaN(t)) return null;
    var d = new Date(t + TDI_CONFIG.WIB_OFFSET_MS);
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return {
      key: d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()),
      sec: d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds()
    };
  }
  var s = String(v).trim();
  // Format 1: DD-MM-YYYY HH:MM[:SS] atau DD/MM/YYYY HH:MM[:SS]
  var m = s.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    var d1 = m[1].length === 1 ? '0' + m[1] : m[1];
    var mo1 = m[2].length === 1 ? '0' + m[2] : m[2];
    return {
      key: m[3] + '-' + mo1 + '-' + d1,
      sec: (+m[4]) * 3600 + (+m[5]) * 60 + (+(m[6] || 0))
    };
  }
  // Format 2: YYYY-MM-DD HH:MM[:SS] atau YYYY/MM/DD HH:MM[:SS]
  m = s.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    var mo2 = m[2].length === 1 ? '0' + m[2] : m[2];
    var d2 = m[3].length === 1 ? '0' + m[3] : m[3];
    return {
      key: m[1] + '-' + mo2 + '-' + d2,
      sec: (+m[4]) * 3600 + (+m[5]) * 60 + (+(m[6] || 0))
    };
  }
  return null;
}

function tdiClassifyPdttShift_(key, sec) {
  var t0015 = 15 * 60;
  var t0730 = 7 * 3600 + 30 * 60;
  var t0815 = 8 * 3600 + 15 * 60;
  var t1530 = 15 * 3600 + 30 * 60;
  var t1615 = 16 * 3600 + 15 * 60;
  var t2330 = 23 * 3600 + 30 * 60;

  if (sec >= t0015 && sec < t0730) return { base: [0, key] };
  if (sec >= t0815 && sec < t1530) return { base: [1, key] };
  if (sec >= t1615 && sec < t2330) return { base: [2, key] };

  if (sec >= t0730 && sec < t0815) {
    return { overlap: 'DH-PG', a: [0, key], b: [1, key], tie: 1 };
  }
  if (sec >= t1530 && sec < t1615) {
    return { overlap: 'PG-SR', a: [1, key], b: [2, key], tie: 2 };
  }
  if (sec >= t2330) {
    return { overlap: 'SR-DH', a: [2, key], b: [0, tdiShiftIso_(key, 1)], tie: 0 };
  }
  return { overlap: 'SR-DH', a: [2, tdiShiftIso_(key, -1)], b: [0, key], tie: 0 };
}

function tdiResolvePdttRange_(preset, dateFrom, dateTo, minDate, maxDate) {
  var p = String(preset || 'week').toLowerCase();
  var from = String(dateFrom || '').trim();
  var to = String(dateTo || '').trim();

  if (p === 'custom' && (from || to)) {
    if (!from) from = minDate || to;
    if (!to) to = maxDate || from;
    if (from > to) { var tmp = from; from = to; to = tmp; }
    return { from: from, to: to };
  }

  if (maxDate) {
    if (p === 'prev_week') {
      var parts = maxDate.split('-');
      var dt = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
      var dow = dt.getUTCDay(); // 0=Min, 1=Sen .. 6=Sab
      var endSun = dow === 0 ? maxDate : tdiShiftIso_(maxDate, -dow);
      var startMon = tdiShiftIso_(endSun, -6);
      if (minDate && endSun < minDate) {
        startMon = minDate;
        endSun = tdiShiftIso_(minDate, 6);
        if (endSun > maxDate) endSun = maxDate;
      } else if (minDate && startMon < minDate) {
        startMon = minDate;
      }
      return { from: startMon, to: endSun };
    }
    if (p === '14d') {
      var f14 = tdiShiftIso_(maxDate, -13);
      if (minDate && f14 < minDate) f14 = minDate;
      return { from: f14, to: maxDate };
    }
    if (p === 'month') {
      var fm = maxDate.slice(0, 7) + '-01';
      if (minDate && fm < minDate) fm = minDate;
      return { from: fm, to: maxDate };
    }
    // Default 'week': 7 hari terakhir
    var f7 = tdiShiftIso_(maxDate, -6);
    if (minDate && f7 < minDate) f7 = minDate;
    return { from: f7, to: maxDate };
  }

  return { from: from, to: to };
}

function tdiCalendarSpanDays_(fromIso, toIso) {
  if (!fromIso || !toIso || fromIso > toIso) return [];
  var out = [];
  var cur = fromIso;
  var guard = 0;
  while (cur <= toIso && guard < 40) {
    out.push(cur);
    cur = tdiShiftIso_(cur, 1);
    guard++;
  }
  return out;
}

function tdiHandleAbsenPdtt_(req) {
  var manifest = tdiReadManifest_();
  if (!manifest) {
    rebuildImeiFastIndex();
    manifest = tdiReadManifest_();
  }
  if (!manifest || !manifest.months || Object.keys(manifest.months).length === 0) {
    return {
      ok: true,
      empty: true,
      meta: { dataVersion: '0', rekamCount: 0, penetapanCount: 0, minDate: '', maxDate: '', months: [] },
      range: { from: '', to: '' },
      dates: [],
      officers: [],
      dailyTotals: [],
      summary: { totalOfficers: 0, totalDocs: 0, totalShifts: 0, dhDocs: 0, pgDocs: 0, srDocs: 0, dhShifts: 0, pgShifts: 0, srShifts: 0, skippedRows: 0, dayCount: 0 }
    };
  }

  var meta = tdiBuildMetaFromManifest_(manifest);
  var allMonthKeys = Object.keys(manifest.months).sort();
  var rekamMinDate = '', rekamMaxDate = '';
  for (var rm = 0; rm < allMonthKeys.length; rm++) {
    var rInfo = manifest.months[allMonthKeys[rm]];
    if (Number(rInfo.rekamCount || 0) > 0) {
      if (rInfo.minDate && (!rekamMinDate || rInfo.minDate < rekamMinDate)) rekamMinDate = rInfo.minDate;
      if (rInfo.maxDate && (!rekamMaxDate || rInfo.maxDate > rekamMaxDate)) rekamMaxDate = rInfo.maxDate;
    }
  }
  var effMin = rekamMinDate || meta.minDate;
  var effMax = rekamMaxDate || meta.maxDate;

  var preset = String(req.preset || 'week').toLowerCase();
  var range = tdiResolvePdttRange_(preset, req.dateFrom, req.dateTo, effMin, effMax);
  var from = range.from;
  var to = range.to;
  var scanFrom = from ? tdiShiftIso_(from, -1) : '';
  var scanTo = to ? tdiShiftIso_(to, 1) : '';

  var matchingMonths = allMonthKeys.filter(function (ym) {
    var info = manifest.months[ym];
    if (scanFrom && info.maxDate && info.maxDate < scanFrom) return false;
    if (scanTo && info.minDate && info.minDate > scanTo) return false;
    return true;
  });

  var counts = Object.create(null);
  var overlaps = Object.create(null);
  var nameByNip = Object.create(null);
  var activeDates = Object.create(null);
  var skippedRows = 0;
  var missingNameNips = Object.create(null);

  for (var mi = 0; mi < matchingMonths.length; mi++) {
    var info = manifest.months[matchingMonths[mi]];
    var shard = tdiReadDriveGzipById_(info.fileId);
    if (!shard) continue;

    var rList = shard.rekamRows || shard.rekam || [];
    for (var i = 0; i < rList.length; i++) {
      var r = rList[i];
      var nip = tdiCleanStr_(r[6]);
      var parsed = tdiParseWaktuRekam_(r[4]);
      if (!nip || !parsed) {
        var docIso = tdiIsoDate_(r[2]);
        if ((!from || !docIso || docIso >= from) && (!to || !docIso || docIso <= to)) {
          skippedRows++;
        }
        continue;
      }
      if ((scanFrom && parsed.key < scanFrom) || (scanTo && parsed.key > scanTo)) continue;

      var nm = tdiCleanStr_(r[7]);
      if (nm && nm !== '-') {
        var upNm = nm.toUpperCase();
        if (!nameByNip[nip] || upNm.length > nameByNip[nip].length) {
          nameByNip[nip] = upNm;
        }
      } else if (!nameByNip[nip]) {
        missingNameNips[nip] = true;
      }

      var cl = tdiClassifyPdttShift_(parsed.key, parsed.sec);
      if (cl.base) {
        var sh = cl.base[0];
        var dk = cl.base[1];
        if (!counts[nip]) counts[nip] = Object.create(null);
        if (!counts[nip][dk]) counts[nip][dk] = [0, 0, 0];
        counts[nip][dk][sh]++;
        activeDates[dk] = true;
      } else {
        var gKey = nip + '|' + cl.overlap + '|' + cl.a[1];
        var grp = overlaps[gKey];
        if (!grp) {
          grp = { nip: nip, a: cl.a, b: cl.b, tie: cl.tie, count: 0 };
          overlaps[gKey] = grp;
        }
        grp.count++;
      }
    }

    // Fallback nama petugas dari DATA PENETAPAN REGIM jika ada NIP tanpa nama di rekam
    var missingKeys = Object.keys(missingNameNips);
    var pList = shard.penetapanRows || shard.penetapan || [];
    if (missingKeys.length > 0 && pList.length > 0) {
      for (var pi = 0; pi < pList.length; pi++) {
        var pNip = tdiCleanStr_(pList[pi][6]);
        if (pNip && missingNameNips[pNip] && !nameByNip[pNip]) {
          var pNm = tdiCleanStr_(pList[pi][7]);
          if (pNm && pNm !== '-') {
            nameByNip[pNip] = pNm.toUpperCase();
            delete missingNameNips[pNip];
          }
        }
      }
    }
  }

  // Resolusi seluruh jam irisan ke shift non-irisan mayoritas per petugas pada transisi terkait
  // Dua fase (hitung winner dulu dari base non-irisan, baru tambahkan ke counts) agar bebas bias urutan
  var ovKeys = Object.keys(overlaps);
  var resolvedOverlaps = [];
  for (var oi = 0; oi < ovKeys.length; oi++) {
    var g = overlaps[ovKeys[oi]];
    var aCount = (counts[g.nip] && counts[g.nip][g.a[1]]) ? (counts[g.nip][g.a[1]][g.a[0]] || 0) : 0;
    var bCount = (counts[g.nip] && counts[g.nip][g.b[1]]) ? (counts[g.nip][g.b[1]][g.b[0]] || 0) : 0;
    var winner = aCount > bCount ? g.a : (bCount > aCount ? g.b : (g.tie === g.a[0] ? g.a : g.b));
    resolvedOverlaps.push({ nip: g.nip, winner: winner, count: g.count });
  }
  for (var ro = 0; ro < resolvedOverlaps.length; ro++) {
    var item = resolvedOverlaps[ro];
    if (!counts[item.nip]) counts[item.nip] = Object.create(null);
    if (!counts[item.nip][item.winner[1]]) counts[item.nip][item.winner[1]] = [0, 0, 0];
    counts[item.nip][item.winner[1]][item.winner[0]] += item.count;
    activeDates[item.winner[1]] = true;
  }

  // Susun daftar tanggal dalam rentang [from..to]
  var dateList = [];
  if (from && to) {
    var calSpan = tdiCalendarSpanDays_(from, to);
    if (calSpan.length > 0 && calSpan.length <= 31) {
      dateList = calSpan;
    } else {
      dateList = Object.keys(activeDates).filter(function (d) {
        return d >= from && d <= to;
      }).sort();
    }
  } else {
    dateList = Object.keys(activeDates).filter(function (d) {
      if (from && d < from) return false;
      if (to && d > to) return false;
      return true;
    }).sort();
  }

  // Susun rekap per petugas (hanya yang memiliki dokumen dalam rentang tanggal)
  var officers = [];
  var dailyMap = Object.create(null);
  for (var di = 0; di < dateList.length; di++) {
    dailyMap[dateList[di]] = { date: dateList[di], dh: 0, pg: 0, sr: 0, total: 0, activeOfficers: 0, dhOfficers: 0, pgOfficers: 0, srOfficers: 0 };
  }

  var sumTotalDocs = 0, sumTotalShifts = 0;
  var sumDhDocs = 0, sumPgDocs = 0, sumSrDocs = 0;
  var sumDhShifts = 0, sumPgShifts = 0, sumSrShifts = 0;

  var allNips = Object.keys(counts);
  for (var ni = 0; ni < allNips.length; ni++) {
    var nipKey = allNips[ni];
    var byDate = counts[nipKey];
    var daysOut = Object.create(null);
    var totalDocs = 0, shiftCount = 0;
    var dhDocs = 0, pgDocs = 0, srDocs = 0;
    var dhShifts = 0, pgShifts = 0, srShifts = 0;

    for (var dj = 0; dj < dateList.length; dj++) {
      var dk2 = dateList[dj];
      var triple = byDate[dk2];
      if (!triple) continue;
      var v0 = triple[0] || 0;
      var v1 = triple[1] || 0;
      var v2 = triple[2] || 0;
      var daySum = v0 + v1 + v2;
      if (daySum <= 0) continue;

      daysOut[dk2] = [v0, v1, v2];
      totalDocs += daySum;
      dhDocs += v0;
      pgDocs += v1;
      srDocs += v2;

      var dStat = dailyMap[dk2];
      dStat.dh += v0;
      dStat.pg += v1;
      dStat.sr += v2;
      dStat.total += daySum;
      dStat.activeOfficers++;

      if (v0 > 0) { shiftCount++; dhShifts++; dStat.dhOfficers++; }
      if (v1 > 0) { shiftCount++; pgShifts++; dStat.pgOfficers++; }
      if (v2 > 0) { shiftCount++; srShifts++; dStat.srOfficers++; }
    }

    if (totalDocs <= 0) continue;

    sumTotalDocs += totalDocs;
    sumTotalShifts += shiftCount;
    sumDhDocs += dhDocs;
    sumPgDocs += pgDocs;
    sumSrDocs += srDocs;
    sumDhShifts += dhShifts;
    sumPgShifts += pgShifts;
    sumSrShifts += srShifts;

    officers.push({
      no: 0,
      nip: nipKey,
      name: nameByNip[nipKey] || '-',
      days: daysOut,
      shiftCount: shiftCount,
      dhShifts: dhShifts,
      pgShifts: pgShifts,
      srShifts: srShifts,
      dhDocs: dhDocs,
      pgDocs: pgDocs,
      srDocs: srDocs,
      totalDocs: totalDocs
    });
  }

  // Default urut berdasarkan Nama Petugas (A-Z), tie-break NIP
  officers.sort(function (a, b) {
    var na = (a.name && a.name !== '-') ? a.name : ('ZZZ_' + a.nip);
    var nb = (b.name && b.name !== '-') ? b.name : ('ZZZ_' + b.nip);
    if (na < nb) return -1;
    if (na > nb) return 1;
    return a.nip < b.nip ? -1 : (a.nip > b.nip ? 1 : 0);
  });
  for (var oi2 = 0; oi2 < officers.length; oi2++) {
    officers[oi2].no = oi2 + 1;
  }

  var dailyTotals = dateList.map(function (d) { return dailyMap[d]; });

  return {
    ok: true,
    empty: false,
    meta: meta,
    preset: preset,
    range: { from: from, to: to },
    dates: dateList,
    officers: officers,
    dailyTotals: dailyTotals,
    summary: {
      totalOfficers: officers.length,
      totalDocs: sumTotalDocs,
      totalShifts: sumTotalShifts,
      dhDocs: sumDhDocs,
      pgDocs: sumPgDocs,
      srDocs: sumSrDocs,
      dhShifts: sumDhShifts,
      pgShifts: sumPgShifts,
      srShifts: sumSrShifts,
      skippedRows: skippedRows,
      dayCount: dateList.length
    }
  };
}
