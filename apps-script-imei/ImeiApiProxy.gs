/**
 * TermiDash IMEI — ImeiApiProxy.gs (v2 — Monthly-Sharded Drive Store)
 * ---------------------------------------------------------------------------
 * Private Backend API Proxy + Chunked Excel Upload/Merge Engine untuk
 * spreadsheet "TermiDash IMEI Live Database" (Restricted / Private).
 *
 * Arsitektur v2 (Anti-Timeout & Anti-Batas 50 MB / 10 Juta Sel):
 *   1. Penyimpanan Fast Index dipecah PER BULAN (imei_shard_YYYY-MM.json.gz)
 *      di Google Drive privat + Manifest ringan (<4 KB) di Script Properties.
 *      Upload 1 bulan baru hanya memproses shard bulan tersebut (~3-15 detik),
 *      tidak lagi membaca/menulis ulang ratusan ribu baris bulan lain.
 *   2. Penulisan ke Google Sheet bersifat INCREMENTAL APPEND (hanya menambah
 *      baris baru tanpa clearContents seluruh sheet) dan otomatis menjaga
 *      kapasitas di bawah batas 10 juta sel Google Sheets.
 *   3. Tab REKAP dihitung instan dari statistik manifest bulanan (0,1 detik).
 *   4. Sinkronisasi perangkat klien bersifat incremental per bulan (`fetch_month`):
 *      HP/laptop hanya mengunduh bulan baru atau bulan yang berubah versinya.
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
  SHARD_PREFIX: 'termidash_imei_shard_'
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
    'Index Cepat Bulanan (v2) & tab REKAP selesai diperbarui!\n\n' +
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
  var monthList = manifest && manifest.months ? Object.keys(manifest.months).sort() : [];
  return tdiJson_({
    ok: true,
    service: 'TermiDash IMEI Private API',
    version: 2,
    sharded: Boolean(manifest),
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
    if (action === 'fetch_month') return tdiJson_(tdiHandleFetchMonth_(req));
    if (action === 'fetch_bundle') return tdiJson_(tdiHandleFetchBundleCompat_(req));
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

function tdiComputeMonthRekap_(rekamRows, penRows) {
  var totalHkt = 0, bebasAwal = 0, potensiBayar = 0;
  var minDate = '', maxDate = '';
  var scan = function (d) {
    if (!d) return;
    if (!minDate || d < minDate) minDate = d;
    if (!maxDate || d > maxDate) maxDate = d;
  };
  for (var i = 0; i < rekamRows.length; i++) {
    if (rekamRows[i][10]) totalHkt++;
    if (rekamRows[i][11]) totalHkt++;
    if (String(rekamRows[i][8] || '').toUpperCase() === 'PEMBEBASAN') bebasAwal++;
    else potensiBayar++;
    scan(tdiIsoDate_(rekamRows[i][2]));
  }
  var hasRef = 0, noRef = 0, over500 = 0, under500 = 0;
  for (var j = 0; j < penRows.length; j++) {
    var ref = String(penRows[j][24] || '').toUpperCase();
    if (ref && ref !== 'TIDAK ADA REFERENSI HARGA') hasRef++;
    else noRef++;
    var usd = tdiNum_(penRows[j][23]);
    if (usd > 500) over500++;
    else if (usd > 0) under500++;
    scan(tdiIsoDate_(penRows[j][9]) || tdiIsoDate_(penRows[j][11]));
  }
  return {
    minDate: minDate,
    maxDate: maxDate,
    rekap: {
      totalHkt: totalHkt,
      bebasAwal: bebasAwal,
      potensiBayar: potensiBayar,
      hasRef: hasRef,
      noRef: noRef,
      over500: over500,
      under500: under500
    }
  };
}

// ---------------------------------------------------------------------------
// Manifest Management (Script Properties — <4 KB!)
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
    version: 2,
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
  sh.getRange(1, 1, rekapRows.length, 3).setValues(rekapRows);
  sh.setFrozenRows(1);
}

// ---------------------------------------------------------------------------
// Safe Sheet Helpers (Trim Empty Columns + Incremental Append)
// ---------------------------------------------------------------------------

function tdiTrimUnusedColumns_(sh, neededCols) {
  try {
    var maxCols = sh.getMaxColumns();
    if (maxCols > neededCols) {
      sh.deleteColumns(neededCols + 1, maxCols - neededCols);
    }
  } catch (_) {}
}

function tdiEstimateSpreadsheetCells_(ss) {
  var total = 0;
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    total += sheets[i].getMaxRows() * sheets[i].getMaxColumns();
  }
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
  if (projectedCells > TDI_CONFIG.MAX_SHEET_CELLS) {
    return false; // Mendekati batas 10 juta sel Google Sheets — aman di Drive Shards privat
  }

  if (neededExtraRows > 0) {
    sh.insertRowsAfter(sh.getMaxRows(), neededExtraRows);
  }

  var startRow = lastRow + 1;
  // Format teks hanya untuk kolom berisiko leading zero pada baris baru saja (cepat!)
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

  if (sh.getMaxRows() < rows.length + 1) {
    sh.insertRowsAfter(sh.getMaxRows(), (rows.length + 1) - sh.getMaxRows());
  }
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
// Fast Index Builder (Chunked Sheet Read -> Monthly Drive Shards)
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

  // Trash old shards & legacy monolithic bundle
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
  var newManifest = {
    version: 2,
    dataVersion: nextDataVer,
    updatedAt: tdiNowWib_(),
    months: {}
  };

  for (var m = 0; m < monthKeys.length; m++) {
    var ymKey = monthKeys[m];
    var merged = tdiMergeMonthData_([], byMonthRekam[ymKey] || [], [], byMonthPen[ymKey] || []);
    var stats = tdiComputeMonthRekap_(merged.finalRekam, merged.finalPen);
    var oldShardId = (oldManifest && oldManifest.months && oldManifest.months[ymKey])
      ? oldManifest.months[ymKey].fileId
      : null;

    var shardObj = {
      version: 2,
      ym: ymKey,
      rekamRows: merged.finalRekam,
      penetapanRows: merged.finalPen
    };
    var fileId = tdiWriteDriveGzip_(TDI_CONFIG.SHARD_PREFIX + ymKey + '.json.gz', shardObj, oldShardId);
    newManifest.months[ymKey] = {
      fileId: fileId,
      ver: nextDataVer,
      rekamCount: merged.finalRekam.length,
      penCount: merged.finalPen.length,
      minDate: stats.minDate,
      maxDate: stats.maxDate,
      rekap: stats.rekap
    };
  }

  // Trash any old month shard no longer present
  if (oldManifest && oldManifest.months) {
    Object.keys(oldManifest.months).forEach(function (oldYm) {
      if (!newManifest.months[oldYm] && oldManifest.months[oldYm].fileId) {
        try { DriveApp.getFileById(oldManifest.months[oldYm].fileId).setTrashed(true); } catch (_) {}
      }
    });
  }

  var meta = tdiSaveManifest_(newManifest);
  tdiUpdateRekapFromManifest_(ss, newManifest, 'Index v2 (' + monthKeys.length + ' bulan)');
  return meta;
}

// ---------------------------------------------------------------------------
// API Read Endpoints (Zero-Spreadsheet-on-Read!)
// ---------------------------------------------------------------------------

function tdiHandleMeta_() {
  var manifest = tdiReadManifest_();
  if (manifest) return tdiBuildMetaFromManifest_(manifest);
  return rebuildImeiFastIndex();
}

function tdiHandleFetchMonth_(req) {
  var ym = String(req.ym || '').trim();
  var part = String(req.part || 'all').toLowerCase();
  var offset = Math.max(0, Number(req.offset) || 0);
  var limit = Math.max(1000, Math.min(20000, Number(req.limit) || 15000));

  var manifest = tdiReadManifest_();
  if (!manifest) {
    rebuildImeiFastIndex();
    manifest = tdiReadManifest_();
  }
  var info = manifest && manifest.months ? manifest.months[ym] : null;
  if (!info || !info.fileId) {
    return { ok: false, code: 'MONTH_NOT_FOUND', error: 'Data bulan ' + ym + ' tidak ditemukan.' };
  }

  var shard = tdiReadDriveGzipById_(info.fileId);
  if (!shard) {
    return { ok: false, code: 'SHARD_READ_ERROR', error: 'Gagal membaca shard bulan ' + ym + '.' };
  }

  if (part === 'rekam') {
    var rAll = shard.rekamRows || [];
    var rSlice = rAll.slice(offset, offset + limit);
    return {
      ok: true,
      ym: ym,
      ver: String(info.ver || '1'),
      part: 'rekam',
      offset: offset,
      total: rAll.length,
      hasMore: offset + rSlice.length < rAll.length,
      rows: rSlice
    };
  }

  if (part === 'penetapan') {
    var pAll = shard.penetapanRows || [];
    var pSlice = pAll.slice(offset, offset + limit);
    return {
      ok: true,
      ym: ym,
      ver: String(info.ver || '1'),
      part: 'penetapan',
      offset: offset,
      total: pAll.length,
      hasMore: offset + pSlice.length < pAll.length,
      rows: pSlice
    };
  }

  return {
    ok: true,
    ym: ym,
    ver: String(info.ver || '1'),
    rekamRows: shard.rekamRows || [],
    penetapanRows: shard.penetapanRows || []
  };
}

/**
 * Legacy compatibility fallback for v1 clients calling fetch_bundle.
 */
function tdiHandleFetchBundleCompat_(req) {
  var manifest = tdiReadManifest_();
  if (!manifest) {
    rebuildImeiFastIndex();
    manifest = tdiReadManifest_();
  }
  var meta = tdiBuildMetaFromManifest_(manifest);
  var part = String(req.part || 'rekam').toLowerCase();
  var offset = Math.max(0, Number(req.offset) || 0);
  var limit = Math.max(1000, Math.min(20000, Number(req.limit) || 15000));

  var keys = Object.keys(manifest.months || {}).sort().reverse();
  var total = part === 'penetapan' ? meta.penetapanCount : meta.rekamCount;
  var rows = [];
  var cursor = 0;

  for (var i = 0; i < keys.length && rows.length < limit; i++) {
    var info = manifest.months[keys[i]];
    var mCount = part === 'penetapan' ? Number(info.penCount || 0) : Number(info.rekamCount || 0);
    if (cursor + mCount <= offset) {
      cursor += mCount;
      continue;
    }
    var shard = tdiReadDriveGzipById_(info.fileId);
    var src = shard ? (part === 'penetapan' ? (shard.penetapanRows || []) : (shard.rekamRows || [])) : [];
    var localStart = Math.max(0, offset - cursor);
    var take = Math.min(src.length - localStart, limit - rows.length);
    for (var k = 0; k < take; k++) rows.push(src[localStart + k]);
    cursor += mCount;
  }

  return {
    ok: true,
    meta: meta,
    part: part,
    offset: offset,
    total: total,
    hasMore: offset + rows.length < total,
    rows: rows
  };
}

// ---------------------------------------------------------------------------
// Chunked Excel Upload & Fast O(1-month) Merge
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
    // 1. Group uploaded chunks by YYYY-MM month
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

    // 2. Load or initialize Monthly Manifest
    var manifest = tdiReadManifest_();
    if (sess.mode === 'replace') {
      if (manifest && manifest.months) {
        Object.keys(manifest.months).forEach(function (k) {
          if (manifest.months[k].fileId) {
            try { DriveApp.getFileById(manifest.months[k].fileId).setTrashed(true); } catch (_) {}
          }
        });
      }
      manifest = { version: 2, dataVersion: '0', updatedAt: tdiNowWib_(), months: {} };
    } else if (!manifest) {
      // First time upgrading from v1 -> build v2 manifest from existing sheet first
      rebuildImeiFastIndex();
      manifest = tdiReadManifest_() || { version: 2, dataVersion: '0', updatedAt: tdiNowWib_(), months: {} };
    }

    var props = PropertiesService.getScriptProperties();
    var nextVer = String((Number(props.getProperty('IMEI_DATA_VER') || manifest.dataVersion || '0') || 0) + 1);
    manifest.dataVersion = nextVer;
    manifest.updatedAt = tdiNowWib_();

    // 3. Merge ONLY touched month shard(s) — O(1 month)!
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
      var mStats = tdiComputeMonthRekap_(merged.finalRekam, merged.finalPen);

      var newShardId = tdiWriteDriveGzip_(
        TDI_CONFIG.SHARD_PREFIX + ym + '.json.gz',
        { version: 2, ym: ym, rekamRows: merged.finalRekam, penetapanRows: merged.finalPen },
        prevInfo ? prevInfo.fileId : null
      );

      manifest.months[ym] = {
        fileId: newShardId,
        ver: nextVer,
        rekamCount: merged.finalRekam.length,
        penCount: merged.finalPen.length,
        minDate: mStats.minDate,
        maxDate: mStats.maxDate,
        rekap: mStats.rekap
      };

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

    // 4. Persist lightweight manifest FIRST (guaranteed durable in Drive Shards!)
    var meta = tdiSaveManifest_(manifest);

    // 5. Incremental Append to Google Sheet (fast O(Δ) — never rewrites old months!)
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
      if (!sheetSynced) {
        sheetNote = 'Arsip penuh di Drive Shards (batas 10 juta sel Sheets)';
      }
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
