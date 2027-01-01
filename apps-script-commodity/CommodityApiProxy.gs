/**
 * TermiDash Commodity — CommodityApiProxy.gs (v3 — Drive Fast Index + Buffered Audit)
 * ---------------------------------------------------------------------------
 * Private Backend API Proxy berkecepatan tinggi untuk halaman "Commodity"
 * & "Cari Penumpang".
 *
 * Arsitektur Zero-Spreadsheet-on-Read:
 *   1. Spreadsheet "TermiDash Commodity Live Database" tetap RESTRICTED (Private).
 *   2. Cron harian (dan menu 1-klik "Bangun Index Cepat API Sekarang") membaca
 *      tab COMMODITY sekali lalu menyimpan 2 file terkompresi (.json.gz) privat
 *      di Google Drive Anda:
 *        - termidash_api_presets_v3.json.gz (~25 KB): meta + 5 preset Commodity
 *        - termidash_api_docs_v3.json.gz    (~1 MB) : indeks tuple semua dokumen
 *   3. Saat user login, buka Commodity, atau Cari Penumpang, Apps Script TIDAK
 *      perlu membuka workbook 70.000+ baris lewat SpreadsheetApp — semua dilayani
 *      dari CacheService (TTL 6 jam) atau file .gz di Drive (~0.5–1.8 detik!).
 *   4. Audit log dibuffer ringan di ScriptProperties (~5 ms) dan di-flush ke
 *      tab AUDIT_LOG secara batch / saat cron harian sehingga login & pencarian
 *      tidak pernah terhambat oleh penulisan SpreadsheetApp.
 *   5. Bila indeks Drive belum pernah dibangun, otomatis fallback ke SpreadsheetApp.
 */

var TD_API_CONFIG = {
  SHEET_NAME: 'COMMODITY',
  AUDIT_SHEET_NAME: 'AUDIT_LOG',
  TIMEZONE: 'Asia/Jakarta',
  WIB_OFFSET_MS: 7 * 3600 * 1000,
  TOKEN_TTL_SEC: 8 * 3600,       // Sesi berlaku 8 jam (1 shift kerja)
  CACHE_TTL_SEC: 21600,          // CacheService maksimal 6 jam (21600 detik)
  RATE_LIMIT_MAX_FAILS: 12,      // Maks gagal login berturut-turut per 15 menit
  RATE_LIMIT_WINDOW_SEC: 900,
  MAX_SEARCH_DOCS: 500,          // Batas dokumen per query Cari Penumpang
  MAX_EXPORT_ROWS: 15000,        // Batas baris per unduhan Excel/CSV
  DEFAULT_PAGE_SIZE: 20,
  CHUNK_PAGES: 5,                // 100 baris (5 halaman) per chunk
  AUDIT_BUFFER_MAX_CHARS: 6200,  // Auto-flush ke sheet sebelum batas 9KB ScriptProperties
  PRESETS_FILE_NAME: 'termidash_api_presets_v3.json.gz',
  DOCS_FILE_NAME: 'termidash_api_docs_v3.json.gz'
};

// ---------------------------------------------------------------------------
// Setup Kredensial, Fast Index & Menu Helpers
// ---------------------------------------------------------------------------

function setApiCredentials(username, password) {
  var u = String(username || '').trim();
  var p = String(password || '');
  if (!u || !p) {
    throw new Error('Username dan password Web API wajib diisi.');
  }
  var props = PropertiesService.getScriptProperties();
  var salt = Utilities.getUuid().replace(/-/g, '');
  var signingSecret = props.getProperty('API_SIGNING_SECRET');
  if (!signingSecret) {
    signingSecret = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  }
  var hash = tdApiSha256Hex_(salt + '::' + u.toLowerCase() + '::' + p);

  props.setProperties({
    API_USERNAME: u,
    API_SALT: salt,
    API_PASSWORD_HASH: hash,
    API_SIGNING_SECRET: signingSecret
  });

  CacheService.getScriptCache().remove('td_api_fail_count');
  Logger.log('Kredensial Web API berhasil disimpan di Script Properties untuk user: ' + u);
  return 'Kredensial Web API tersimpan untuk user: ' + u;
}

function revokeAllApiSessions() {
  var props = PropertiesService.getScriptProperties();
  var newSecret = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  props.setProperty('API_SIGNING_SECRET', newSecret);
  Logger.log('Semua sesi aktif Web API telah dicabut.');
  return 'Semua sesi aktif Web API berhasil dicabut.';
}

function tdApiGetCacheVer_() {
  try {
    return PropertiesService.getScriptProperties().getProperty('API_CACHE_VER') || '1';
  } catch (_) {
    return '1';
  }
}

function tdApiInvalidateMetaCache_() {
  try {
    var props = PropertiesService.getScriptProperties();
    var nextVer = String((Number(props.getProperty('API_CACHE_VER') || '1') || 1) + 1);
    props.setProperty('API_CACHE_VER', nextVer);
  } catch (_) {}
}

/**
 * JALANKAN SEKALI (dan otomatis dijalankan setiap pagi oleh cron syncPatopsDaily):
 * Membaca tab COMMODITY sekali lalu menyusun indeks cepat terkompresi (.json.gz)
 * di Google Drive privat + menghangatkan CacheService 6 jam.
 */
function rebuildFastIndex() {
  var t0 = Date.now();
  var sheet = tdApiGetCommoditySheet_();
  var lastRow = sheet.getLastRow();
  var numCols = Math.min(25, Math.max(23, sheet.getLastColumn()));
  var values = (lastRow >= 2) ? sheet.getRange(2, 1, lastRow - 1, numCols).getValues() : [];

  var allItems = [];
  var docMap = Object.create(null);
  var docList = [];
  var yearSet = Object.create(null);
  var minDate = '';
  var maxDate = '';

  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    var it = tdApiNormalizeRow_(r);
    if (!it) continue;
    allItems.push(it);

    var d = it.dateStr;
    if (d && d >= '2020-01-01' && d <= '2030-12-31') {
      if (!minDate || d < minDate) minDate = d;
      if (!maxDate || d > maxDate) maxDate = d;
      yearSet[d.slice(0, 4)] = 1;
    }

    var docKey = (it.noDok && it.noDok !== '-')
      ? (it.jenis + '|' + it.noDok + '|' + it.dateStr)
      : (it.jenis + '|-|' + it.dateStr + '|' + it.passport + '|' + it.passengerName);

    var doc = docMap[docKey];
    if (!doc) {
      var sLower = (it.passport + ' ' + it.passengerName + ' ' + it.noDok + ' ' + it.bppm + ' ' + it.officerName + ' ' + it.officerNip).toLowerCase();
      // Compact 20-element tuple:
      // [0]jenis [1]noDok [2]dateStr [3]lokasi [4]nama [5]passport [6]nat [7]flight
      // [8]airline [9]originPort [10]originCode [11]destPort [12]arrivalDate
      // [13]status [14]bppm [15]totalBayar [16]items[] [17]searchLower
      // [18]officerName [19]officerNip
      doc = [
        it.jenis, it.noDok, it.dateStr, it.lokasi, it.passengerName, it.passport,
        it.nationality, it.flight, it.airline, it.originPort, it.originCode,
        it.destPort, it.arrivalDate, it.status, it.bppm, 0, [], sLower,
        it.officerName, it.officerNip
      ];
      docMap[docKey] = doc;
      docList.push(doc);
    } else if ((!doc[18] || doc[18] === '-') && it.officerName && it.officerName !== '-') {
      doc[18] = it.officerName;
      doc[19] = it.officerNip;
    }
    doc[15] += (it.totalBayar || 0);
    doc[16].push([
      it.hsCode, it.desc, it.qty, it.unit,
      it.customsValue, it.exemptionUsd, it.bmTariff, it.estimasiBm
    ]);
  }

  docList.sort(function (a, b) {
    if (b[2] !== a[2]) return b[2] > a[2] ? 1 : -1;
    return b[15] - a[15];
  });

  var meta = {
    ok: true,
    totalItems: allItems.length,
    totalDocs: docList.length,
    years: Object.keys(yearSet).sort().reverse(),
    minDate: minDate,
    maxDate: maxDate,
    builtAt: tdApiNowWibString_()
  };

  // Pre-compute semua 5 preset default Commodity (2026, 30d, 90d, 2025, all)
  var presetNames = ['2026', '30d', '90d', '2025', 'all'];
  var presets = {};
  for (var p = 0; p < presetNames.length; p++) {
    var pname = presetNames[p];
    var resolved = tdApiResolvePresetDates_(pname, minDate, maxDate);
    var subset = tdApiFilterItems_(allItems, resolved.from, resolved.to, 'ALL', '');
    presets[pname] = tdApiAggregateItems_(subset, {
      datasetTotalItems: allItems.length,
      resolvedFrom: resolved.from,
      resolvedTo: resolved.to,
      minDate: minDate,
      maxDate: maxDate,
      profMode: 'jastip',
      itemSort: 'value',
      profPage: 1,
      itemPage: 1,
      pageSize: TD_API_CONFIG.DEFAULT_PAGE_SIZE
    });
  }

  var presetsBundle = { version: 3, meta: meta, presets: presets };
  var docsBundle = { version: 3, meta: meta, docs: docList };

  var props = PropertiesService.getScriptProperties();
  var presetsFileId = tdApiWriteDriveGzip_(TD_API_CONFIG.PRESETS_FILE_NAME, presetsBundle, props.getProperty('API_PRESETS_FILE_ID'));
  var docsFileId = tdApiWriteDriveGzip_(TD_API_CONFIG.DOCS_FILE_NAME, docsBundle, props.getProperty('API_DOCS_FILE_ID'));

  var nextVer = String((Number(props.getProperty('API_CACHE_VER') || '1') || 1) + 1);
  props.setProperties({
    API_PRESETS_FILE_ID: presetsFileId,
    API_DOCS_FILE_ID: docsFileId,
    API_CACHE_VER: nextVer
  });

  // Hangatkan CacheService (6 jam) agar request berikutnya 0 DriveApp & 0 SpreadsheetApp!
  var cache = CacheService.getScriptCache();
  try {
    cache.put('td_meta_' + nextVer, JSON.stringify(meta), TD_API_CONFIG.CACHE_TTL_SEC);
    for (var k = 0; k < presetNames.length; k++) {
      var pn = presetNames[k];
      var ck = tdApiCommodityCacheKey_(nextVer, pn, '', '', 'ALL', '', 'jastip', 0, 'value', 0, TD_API_CONFIG.DEFAULT_PAGE_SIZE);
      var ser = JSON.stringify(presets[pn]);
      if (ser.length < 95000) cache.put(ck, ser, TD_API_CONFIG.CACHE_TTL_SEC);
    }
  } catch (_) {}

  // Sekaligus flush buffered audit logs bila ada
  tdApiFlushAuditLogs_();

  var elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
  var msg = 'Index Cepat API selesai dibangun dalam ' + elapsedSec + ' detik!\n' +
    'Total: ' + allItems.length + ' item (' + docList.length + ' dokumen), 5 preset Commodity siap & ter-cache 6 jam.';
  Logger.log(msg);
  return msg;
}

function menuSetApiCredentials_() {
  var ui = SpreadsheetApp.getUi();
  var r1 = ui.prompt(
    'Login Web API Commodity & Cari Penumpang (1/2)',
    'Masukkan Username akses web (contoh: PabeanTerminal):',
    ui.ButtonSet.OK_CANCEL
  );
  if (r1.getSelectedButton() !== ui.Button.OK) return;
  var r2 = ui.prompt(
    'Login Web API Commodity & Cari Penumpang (2/2)',
    'Masukkan Password akses web (disimpan ter-hash di Script Properties):',
    ui.ButtonSet.OK_CANCEL
  );
  if (r2.getSelectedButton() !== ui.Button.OK) return;
  var msg = setApiCredentials(r1.getResponseText(), r2.getResponseText());
  ui.alert(msg + '\n\nLangkah berikutnya: jalankan "Bangun Index Cepat API Sekarang", lalu Deploy -> Manage deployments -> Edit -> New version -> Deploy.');
}

function menuRebuildFastIndex_() {
  var msg = rebuildFastIndex();
  SpreadsheetApp.getUi().alert(msg);
}

function menuFlushAuditLogs_() {
  var n = tdApiFlushAuditLogs_();
  SpreadsheetApp.getUi().alert('Audit log berhasil di-flush ke tab AUDIT_LOG: ' + n + ' baris.');
}

function menuRevokeApiSessions_() {
  SpreadsheetApp.getUi().alert(revokeAllApiSessions());
}

// ---------------------------------------------------------------------------
// Drive Gzip Storage Helpers (Private to Owner via drive.file scope)
// ---------------------------------------------------------------------------

function tdApiWriteDriveGzip_(fileName, obj, oldFileId) {
  var jsonStr = JSON.stringify(obj);
  var gzBlob = Utilities.gzip(Utilities.newBlob(jsonStr, 'application/json', fileName));
  gzBlob.setName(fileName);
  var newFile = DriveApp.createFile(gzBlob);
  var newId = newFile.getId();

  if (oldFileId && oldFileId !== newId) {
    try { DriveApp.getFileById(oldFileId).setTrashed(true); } catch (_) {}
  }
  return newId;
}

function tdApiReadDriveGzip_(propKey) {
  var fileId = PropertiesService.getScriptProperties().getProperty(propKey);
  if (!fileId) return null;
  try {
    var blob = DriveApp.getFileById(fileId).getBlob();
    blob.setContentType('application/x-gzip');
    var jsonStr = Utilities.ungzip(blob).getDataAsString('UTF-8');
    return JSON.parse(jsonStr);
  } catch (err) {
    Logger.log('Gagal baca Drive index (' + propKey + '): ' + err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Web App HTTP Entry Points
// ---------------------------------------------------------------------------

function doGet() {
  var hasIndex = Boolean(PropertiesService.getScriptProperties().getProperty('API_DOCS_FILE_ID'));
  return tdApiJsonResponse_({
    ok: true,
    service: 'TermiDash Commodity Private API',
    version: 3,
    fastIndex: hasIndex,
    officerStats: true,
    status: 'ready'
  });
}

function doPost(e) {
  try {
    var rawBody = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : '{}';
    var req = JSON.parse(rawBody);
    var action = String(req.action || '').trim().toLowerCase();

    if (action === 'login') {
      return tdApiJsonResponse_(tdApiHandleLogin_(req));
    }

    var session = tdApiVerifyToken_(req.token);
    if (!session) {
      return tdApiJsonResponse_({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Sesi tidak valid atau telah berakhir. Silakan masuk kembali.'
      });
    }

    if (action === 'verify') {
      return tdApiJsonResponse_({ ok: true, username: session.u, expiresAt: session.exp * 1000 });
    }
    if (action === 'meta') {
      return tdApiJsonResponse_(tdApiHandleMeta_(req));
    }
    if (action === 'search') {
      return tdApiJsonResponse_(tdApiHandleSearch_(req, session.u));
    }
    if (action === 'commodity') {
      return tdApiJsonResponse_(tdApiHandleCommodity_(req, session.u));
    }
    if (action === 'commodity_export') {
      return tdApiJsonResponse_(tdApiHandleCommodityExport_(req, session.u));
    }

    return tdApiJsonResponse_({
      ok: false,
      code: 'BAD_ACTION',
      error: 'Aksi API tidak dikenal: ' + action
    });
  } catch (err) {
    return tdApiJsonResponse_({
      ok: false,
      code: 'SERVER_ERROR',
      error: String(err && err.message ? err.message : err)
    });
  }
}

function tdApiJsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ---------------------------------------------------------------------------
// Auth, Crypto & Non-Blocking Buffered Audit Log
// ---------------------------------------------------------------------------

function tdApiSha256Hex_(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  var hex = [];
  for (var i = 0; i < bytes.length; i++) {
    var v = (bytes[i] < 0) ? bytes[i] + 256 : bytes[i];
    hex.push((v < 16 ? '0' : '') + v.toString(16));
  }
  return hex.join('');
}

function tdApiBase64UrlEncode_(str) {
  return Utilities.base64EncodeWebSafe(str, Utilities.Charset.UTF_8).replace(/=+$/, '');
}

function tdApiBase64UrlDecode_(b64) {
  var pad = b64.length % 4;
  var padded = b64 + (pad ? '===='.slice(pad) : '');
  var bytes = Utilities.base64DecodeWebSafe(padded);
  return Utilities.newBlob(bytes).getDataAsString('UTF-8');
}

function tdApiConstantTimeEqual_(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  if (sa.length !== sb.length) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function tdApiSignToken_(username) {
  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('API_SIGNING_SECRET');
  if (!secret) throw new Error('API_SIGNING_SECRET belum dikonfigurasi.');

  var nowSec = Math.floor(Date.now() / 1000);
  var payloadObj = { u: username, iat: nowSec, exp: nowSec + TD_API_CONFIG.TOKEN_TTL_SEC };
  var payloadB64 = tdApiBase64UrlEncode_(JSON.stringify(payloadObj));
  var sigBytes = Utilities.computeHmacSha256Signature(payloadB64, secret, Utilities.Charset.UTF_8);
  var sigB64 = Utilities.base64EncodeWebSafe(sigBytes).replace(/=+$/, '');
  return { token: payloadB64 + '.' + sigB64, expiresAt: payloadObj.exp * 1000 };
}

function tdApiVerifyToken_(token) {
  if (!token || typeof token !== 'string') return null;
  var parts = token.split('.');
  if (parts.length !== 2) return null;

  var secret = PropertiesService.getScriptProperties().getProperty('API_SIGNING_SECRET');
  if (!secret) return null;

  var expectedBytes = Utilities.computeHmacSha256Signature(parts[0], secret, Utilities.Charset.UTF_8);
  var expectedB64 = Utilities.base64EncodeWebSafe(expectedBytes).replace(/=+$/, '');
  if (!tdApiConstantTimeEqual_(parts[1], expectedB64)) return null;

  try {
    var payload = JSON.parse(tdApiBase64UrlDecode_(parts[0]));
    var nowSec = Math.floor(Date.now() / 1000);
    if (!payload || !payload.u || !payload.exp || payload.exp <= nowSec) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

function tdApiHandleLogin_(req) {
  var cache = CacheService.getScriptCache();
  var failCount = Number(cache.get('td_api_fail_count') || '0');
  if (failCount >= TD_API_CONFIG.RATE_LIMIT_MAX_FAILS) {
    return {
      ok: false,
      code: 'RATE_LIMITED',
      error: 'Terlalu banyak percobaan login gagal. Coba lagi dalam 15 menit.'
    };
  }

  var props = PropertiesService.getScriptProperties();
  var expectedUser = props.getProperty('API_USERNAME') || '';
  var salt = props.getProperty('API_SALT') || '';
  var expectedHash = props.getProperty('API_PASSWORD_HASH') || '';

  if (!expectedUser || !salt || !expectedHash) {
    return {
      ok: false,
      code: 'NOT_CONFIGURED',
      error: 'Login Web API belum diatur oleh admin. Jalankan menu "TermiDash Commodity -> Atur Login Web API..." di Google Sheets.'
    };
  }

  var u = String(req.username || '').trim();
  var p = String(req.password || '');
  var actualHash = tdApiSha256Hex_(salt + '::' + u.toLowerCase() + '::' + p);

  if (!u || !p || u.toLowerCase() !== expectedUser.toLowerCase() || !tdApiConstantTimeEqual_(actualHash, expectedHash)) {
    cache.put('td_api_fail_count', String(failCount + 1), TD_API_CONFIG.RATE_LIMIT_WINDOW_SEC);
    tdApiLogAudit_(u || '(kosong)', 'LOGIN_FAIL', 'Kredensial tidak sesuai', 0);
    return {
      ok: false,
      code: 'INVALID_CREDENTIALS',
      error: 'Username atau password tidak sesuai. Silakan periksa kembali.'
    };
  }

  cache.remove('td_api_fail_count');
  var signed = tdApiSignToken_(expectedUser);
  tdApiLogAudit_(expectedUser, 'LOGIN_OK', 'Sesi token 8 jam diterbitkan', 1);

  // Sertakan meta dari CacheService / 25KB Drive presets (ZERO SpreadsheetApp!)
  var meta = null;
  try {
    var ver = tdApiGetCacheVer_();
    var rawMeta = cache.get('td_meta_' + ver);
    if (rawMeta) {
      meta = JSON.parse(rawMeta);
    } else {
      var bundle = tdApiReadDriveGzip_('API_PRESETS_FILE_ID');
      if (bundle && bundle.meta) {
        meta = bundle.meta;
        cache.put('td_meta_' + ver, JSON.stringify(meta), TD_API_CONFIG.CACHE_TTL_SEC);
      }
    }
  } catch (_) {}

  return {
    ok: true,
    token: signed.token,
    username: expectedUser,
    expiresAt: signed.expiresAt,
    meta: meta
  };
}

function tdApiNowWibString_() {
  var d = new Date(Date.now() + TD_API_CONFIG.WIB_OFFSET_MS);
  var p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
    ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
}

/**
 * Buffered audit log (~5 ms, ZERO SpreadsheetApp saat request berlangsung).
 * Otomatis di-flush ke tab AUDIT_LOG saat buffer penuh atau saat cron harian.
 */
function tdApiLogAudit_(user, action, detail, resultCount) {
  try {
    var props = PropertiesService.getScriptProperties();
    var raw = props.getProperty('API_AUDIT_BUFFER') || '[]';
    var arr = JSON.parse(raw);
    arr.push([
      tdApiNowWibString_(),
      String(user || '-'),
      String(action || '-'),
      String(detail || '-').slice(0, 160),
      Number(resultCount || 0)
    ]);
    var nextStr = JSON.stringify(arr);
    if (nextStr.length >= TD_API_CONFIG.AUDIT_BUFFER_MAX_CHARS) {
      tdApiWriteAuditRows_(arr);
      props.setProperty('API_AUDIT_BUFFER', '[]');
    } else {
      props.setProperty('API_AUDIT_BUFFER', nextStr);
    }
  } catch (_) {}
}

function tdApiFlushAuditLogs_() {
  try {
    var props = PropertiesService.getScriptProperties();
    var raw = props.getProperty('API_AUDIT_BUFFER') || '[]';
    var arr = JSON.parse(raw);
    if (!arr.length) return 0;
    tdApiWriteAuditRows_(arr);
    props.setProperty('API_AUDIT_BUFFER', '[]');
    return arr.length;
  } catch (_) {
    return 0;
  }
}

function tdApiWriteAuditRows_(rows) {
  if (!rows || !rows.length) return;
  var ss = tdApiGetSpreadsheet_();
  var sheet = ss.getSheetByName(TD_API_CONFIG.AUDIT_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(TD_API_CONFIG.AUDIT_SHEET_NAME);
    sheet.appendRow(['Timestamp (WIB)', 'User', 'Action', 'Detail', 'Results']);
    sheet.setFrozenRows(1);
  }
  var startRow = sheet.getLastRow() + 1;
  sheet.getRange(startRow, 1, rows.length, 5).setValues(rows);
}

// ---------------------------------------------------------------------------
// Fast Pure-V8 Sheet & Tuple Helpers
// ---------------------------------------------------------------------------

function tdApiGetSpreadsheet_() {
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  if (typeof TDC_CONFIG !== 'undefined' && TDC_CONFIG.LIVE_SPREADSHEET_ID) {
    return SpreadsheetApp.openById(TDC_CONFIG.LIVE_SPREADSHEET_ID);
  }
  throw new Error('Spreadsheet Commodity tidak ditemukan.');
}

function tdApiGetCommoditySheet_() {
  var ss = tdApiGetSpreadsheet_();
  var sheet = ss.getSheetByName(TD_API_CONFIG.SHEET_NAME);
  if (!sheet) throw new Error('Tab "' + TD_API_CONFIG.SHEET_NAME + '" tidak ditemukan.');
  return sheet;
}

function tdApiCellStr_(v, fallback) {
  if (v === null || v === undefined || v === '') return (fallback === undefined) ? '-' : fallback;
  var s = (typeof v === 'string') ? v.trim() : String(v).trim();
  return s ? s : ((fallback === undefined) ? '-' : fallback);
}

function tdApiCellDate_(v) {
  if (!v) return '';
  if (typeof v === 'string') {
    var s = v.length > 10 ? v.trim().slice(0, 10) : v.trim();
    if (s.length === 10 && s.charCodeAt(4) === 45 && s.charCodeAt(7) === 45) return s;
    return '';
  }
  if (v instanceof Date || Object.prototype.toString.call(v) === '[object Date]') {
    var t = v.getTime();
    if (isNaN(t)) return '';
    var d = new Date(t + TD_API_CONFIG.WIB_OFFSET_MS);
    var m = d.getUTCMonth() + 1;
    var day = d.getUTCDate();
    return d.getUTCFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
  }
  return '';
}

function tdApiCellNum_(v) {
  if (typeof v === 'number') return isNaN(v) ? 0 : v;
  if (v === null || v === undefined || v === '') return 0;
  var s = String(v).replace(/[^\d.,-]/g, '').trim();
  if (!s) return 0;
  if (/^\-?\d+\.\d+$/.test(s)) return Number(s) || 0;
  if (/^\-?\d+,\d{1,2}$/.test(s)) return Number(s.replace(',', '.')) || 0;
  return Number(s.replace(/[.,]/g, '')) || 0;
}

function tdApiCellFloat_(v) {
  if (typeof v === 'number') return isNaN(v) ? 0 : v;
  if (v === null || v === undefined || v === '') return 0;
  return Number(String(v).replace(',', '.').trim()) || 0;
}

function tdApiBuildRoute_(airline, flight, originCode) {
  var head = (airline && airline !== '-')
    ? (airline + (flight && flight !== '-' ? ' ' + flight : ''))
    : (flight && flight !== '-' ? flight : '-');
  return head + ' (' + (originCode || '-') + ')';
}

function tdApiNormalizeRow_(r, preJenis, preDate) {
  var jenis = (preJenis !== undefined) ? preJenis : tdApiCellStr_(r[0], '').toUpperCase();
  var noDok = tdApiCellStr_(r[1], '-');
  if (!jenis && noDok === '-') return null;

  var dateStr = (preDate !== undefined) ? preDate : tdApiCellDate_(r[2]);
  var lokasi = tdApiCellStr_(r[3], '-');
  var nama = tdApiCellStr_(r[4], '-');
  var identitas = tdApiCellStr_(r[5], '-');
  var kebangsaan = tdApiCellStr_(r[6], '-');
  var flight = tdApiCellStr_(r[7], '-');
  var airline = tdApiCellStr_(r[8], '');
  var originPort = tdApiCellStr_(r[9], '-');
  var originCode = tdApiCellStr_(r[10], '-');
  var destPort = tdApiCellStr_(r[11], '-');
  var arrivalDate = tdApiCellDate_(r[12]) || tdApiCellStr_(r[12], '-');
  var status = tdApiCellStr_(r[13], '-');
  var bppm = tdApiCellStr_(r[14], '-');
  var hsCode = tdApiCellStr_(r[15], '-');
  var desc = tdApiCellStr_(r[16], '-');
  var qty = tdApiCellFloat_(r[17]);
  var unit = tdApiCellStr_(r[18], 'PK');
  var customsValue = tdApiCellNum_(r[19]);
  var exemptionUsd = tdApiCellFloat_(r[20]);
  var bmTariff = tdApiCellFloat_(r[21]);
  var totalBayar = tdApiCellNum_(r[22]);
  var officerName = tdApiCellStr_(r[23], '-').toUpperCase();
  var officerNip = tdApiCellStr_(r[24], '-');

  return {
    jenis: jenis,
    noDok: noDok,
    dateStr: dateStr,
    year: dateStr ? dateStr.slice(0, 4) : '',
    lokasi: lokasi,
    passengerName: nama,
    passport: identitas,
    nationality: kebangsaan,
    flight: flight,
    airline: airline,
    originPort: originPort,
    originCode: originCode,
    destPort: destPort,
    arrivalDate: arrivalDate,
    status: status,
    bppm: bppm,
    route: tdApiBuildRoute_(airline, flight, originCode),
    hsCode: hsCode,
    desc: desc,
    qty: qty,
    unit: unit,
    customsValue: customsValue,
    exemptionUsd: exemptionUsd,
    bmTariff: bmTariff,
    estimasiBm: Math.round((customsValue > 0 ? customsValue : 0) * (bmTariff / 100)),
    totalBayar: totalBayar,
    officerName: officerName,
    officerNip: officerNip
  };
}

function tdApiShiftDateIso_(iso, deltaDays) {
  var p = iso.split('-');
  var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + deltaDays));
  var m = d.getUTCMonth() + 1;
  var day = d.getUTCDate();
  return d.getUTCFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
}

function tdApiResolvePresetDates_(preset, minDate, maxDate) {
  var effMin = minDate || '2020-09-01';
  var effMax = maxDate || '2026-12-31';
  var from = effMin;
  var to = effMax;
  if (preset === '30d') from = tdApiShiftDateIso_(effMax, -29);
  else if (preset === '90d') from = tdApiShiftDateIso_(effMax, -89);
  else if (preset === '2026') { from = '2026-01-01'; to = effMax; }
  else if (preset === '2025') { from = '2025-01-01'; to = '2025-12-31'; }
  return { from: from, to: to };
}

function tdApiExpandDocsToFilteredItems_(docs, from, to, jenisFilter, searchQ) {
  var out = [];
  for (var i = 0; i < docs.length; i++) {
    var d = docs[i];
    if (jenisFilter !== 'ALL' && d[0] !== jenisFilter) continue;
    var dStr = d[2];
    if (from && (!dStr || dStr < from)) continue;
    if (to && (!dStr || dStr > to)) continue;

    var route = tdApiBuildRoute_(d[8], d[7], d[10]);
    var offName = (d.length > 18 && d[18]) ? d[18] : '-';
    var offNip = (d.length > 19 && d[19]) ? d[19] : '-';
    var docMatch = false;
    if (searchQ) {
      var docBlob = (d[0] + ' ' + d[17] + ' ' + d[7] + ' ' + d[9] + ' ' + d[10] + ' ' + offName + ' ' + offNip).toLowerCase();
      docMatch = docBlob.indexOf(searchQ) !== -1;
    }

    var items = d[16];
    for (var j = 0; j < items.length; j++) {
      var it = items[j];
      if (searchQ && !docMatch) {
        if ((it[0] + ' ' + it[1]).toLowerCase().indexOf(searchQ) === -1) continue;
      }
      out.push({
        jenis: d[0],
        noDok: d[1],
        dateStr: dStr,
        lokasi: d[3],
        passengerName: d[4],
        passport: d[5],
        nationality: d[6],
        flight: d[7],
        airline: d[8],
        originPort: d[9],
        originCode: d[10],
        destPort: d[11],
        arrivalDate: d[12],
        status: d[13],
        bppm: d[14],
        route: route,
        hsCode: it[0],
        desc: it[1],
        qty: it[2],
        unit: it[3],
        customsValue: it[4],
        exemptionUsd: it[5],
        bmTariff: it[6],
        estimasiBm: it[7],
        totalBayar: j === 0 ? (d[15] || 0) : 0,
        officerName: offName,
        officerNip: offNip
      });
    }
  }
  return out;
}

function tdApiFilterItems_(items, from, to, jenisFilter, searchQ) {
  var out = [];
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (jenisFilter !== 'ALL' && it.jenis !== jenisFilter) continue;
    if (from && (!it.dateStr || it.dateStr < from)) continue;
    if (to && (!it.dateStr || it.dateStr > to)) continue;
    if (searchQ) {
      var blob = (it.jenis + ' ' + it.noDok + ' ' + it.passengerName + ' ' + it.passport + ' ' +
        it.flight + ' ' + it.originPort + ' ' + it.originCode + ' ' + it.hsCode + ' ' + it.desc + ' ' +
        (it.officerName || '') + ' ' + (it.officerNip || '')).toLowerCase();
      if (blob.indexOf(searchQ) === -1) continue;
    }
    out.push(it);
  }
  return out;
}

function tdApiCommodityCacheKey_(ver, preset, from, to, jenis, searchQ, profMode, profChunk, itemSort, itemChunk, pageSize) {
  return 'td_c_' + ver + '_' + tdApiSha256Hex_(
    [preset, from, to, jenis, searchQ, profMode, profChunk, itemSort, itemChunk, pageSize].join('|')
  ).slice(0, 24);
}

// ---------------------------------------------------------------------------
// Shared Commodity Aggregator
// ---------------------------------------------------------------------------

function tdApiAggregateItems_(filtered, opts) {
  var uniqueDocSet = Object.create(null);
  var hsMap = Object.create(null);
  var portMap = Object.create(null);
  var idDocMap = Object.create(null);
  var docMetaMap = Object.create(null);
  var totalValue = 0;
  var valueCount = 0;
  var highestItem = null;

  for (var i = 0; i < filtered.length; i++) {
    var it = filtered[i];
    var docSig = (it.noDok && it.noDok !== '-')
      ? (it.jenis + '|' + it.noDok + '|' + it.dateStr)
      : (it.jenis + '|-|' + it.dateStr + '|' + it.passport + '|' + it.passengerName);
    uniqueDocSet[docSig] = 1;

    var dm = docMetaMap[docSig];
    if (!dm) {
      dm = {
        jenis: it.jenis,
        lokasi: String(it.lokasi || '-').toUpperCase(),
        officerName: (it.officerName && it.officerName !== '-') ? it.officerName : '',
        officerNip: (it.officerNip && it.officerNip !== '-') ? it.officerNip : '',
        itemCount: 0,
        totalValue: 0,
        totalBayar: 0
      };
      docMetaMap[docSig] = dm;
    } else if (!dm.officerName && it.officerName && it.officerName !== '-') {
      dm.officerName = it.officerName;
      dm.officerNip = (it.officerNip && it.officerNip !== '-') ? it.officerNip : '';
    }
    dm.itemCount++;
    dm.totalValue += (it.customsValue || 0);
    dm.totalBayar += (it.totalBayar || 0);

    if (it.hsCode && it.hsCode !== '-') {
      var h = hsMap[it.hsCode];
      if (!h) {
        h = { code: it.hsCode, count: 0, qty: 0, val: 0, desc: it.desc };
        hsMap[it.hsCode] = h;
      }
      h.count++;
      h.qty += it.qty;
      h.val += it.customsValue;
      if (h.desc === '-' && it.desc !== '-') h.desc = it.desc;
    }

    if (it.originPort && it.originPort !== '-') {
      var p = portMap[it.originPort];
      if (!p) {
        p = { name: it.originPort, code: it.originCode, count: 0 };
        portMap[it.originPort] = p;
      }
      p.count++;
    }

    if (it.passport && it.passport !== '-' && it.passport.length >= 4) {
      if (!idDocMap[it.passport]) idDocMap[it.passport] = Object.create(null);
      idDocMap[it.passport][docSig] = 1;
    }

    if (it.customsValue > 0) {
      totalValue += it.customsValue;
      valueCount++;
    }
    if (!highestItem || it.customsValue > highestItem.customsValue) {
      highestItem = it;
    }
  }

  // Sebaran Petugas Penetapan PATOPS (agregasi level dokumen agar multi-item = 1 dok)
  var officerMap = Object.create(null);
  var assignedDocs = 0;
  var unassignedDocs = 0;
  var docKeys = Object.keys(docMetaMap);
  for (var dk = 0; dk < docKeys.length; dk++) {
    var dObj = docMetaMap[docKeys[dk]];
    if (!dObj.officerName) {
      unassignedDocs++;
      continue;
    }
    assignedDocs++;
    var oKey = dObj.officerNip || dObj.officerName;
    var oRec = officerMap[oKey];
    if (!oRec) {
      oRec = {
        name: dObj.officerName,
        nip: dObj.officerNip || '-',
        totalDocs: 0,
        cdDocs: 0,
        pibkDocs: 0,
        itemCount: 0,
        totalValue: 0,
        totalBayar: 0,
        t3Docs: 0,
        t2fDocs: 0,
        otherLocDocs: 0
      };
      officerMap[oKey] = oRec;
    } else if (dObj.officerName.length > oRec.name.length) {
      oRec.name = dObj.officerName;
    }
    oRec.totalDocs++;
    if (dObj.jenis === 'CD') oRec.cdDocs++;
    else if (dObj.jenis === 'PIBK') oRec.pibkDocs++;
    oRec.itemCount += dObj.itemCount;
    oRec.totalValue += dObj.totalValue;
    oRec.totalBayar += dObj.totalBayar;
    if (dObj.lokasi.indexOf('T3') !== -1) oRec.t3Docs++;
    else if (dObj.lokasi.indexOf('T2F') !== -1 || dObj.lokasi.indexOf('2F') !== -1) oRec.t2fDocs++;
    else oRec.otherLocDocs++;
  }

  var officerStats = Object.keys(officerMap).map(function (k) {
    var o = officerMap[k];
    o.sharePct = assignedDocs > 0 ? Math.round((o.totalDocs / assignedDocs) * 1000) / 10 : 0;
    return o;
  }).sort(function (a, b) {
    return (b.totalDocs - a.totalDocs) || (b.totalValue - a.totalValue) || (a.name < b.name ? -1 : 1);
  });

  var officerSummary = {
    totalOfficers: officerStats.length,
    assignedDocs: assignedDocs,
    unassignedDocs: unassignedDocs,
    totalDocs: docKeys.length
  };

  var freqByPassport = Object.create(null);
  var repeatCount = 0;
  var passKeys = Object.keys(idDocMap);
  for (var pi = 0; pi < passKeys.length; pi++) {
    var f = Object.keys(idDocMap[passKeys[pi]]).length;
    freqByPassport[passKeys[pi]] = f;
    if (f >= 3) repeatCount++;
  }

  var hsSorted = Object.keys(hsMap).map(function (c) { return hsMap[c]; })
    .sort(function (a, b) { return b.count - a.count; });
  var portSorted = Object.keys(portMap).map(function (n) { return portMap[n]; })
    .sort(function (a, b) { return b.count - a.count; });

  var top6Ports = portSorted.slice(0, 6);
  var otherPortsCount = 0;
  for (var op = 6; op < portSorted.length; op++) otherPortsCount += portSorted[op].count;

  var pageSize = opts.pageSize || TD_API_CONFIG.DEFAULT_PAGE_SIZE;
  var chunkSize = pageSize * TD_API_CONFIG.CHUNK_PAGES;
  var profPage = opts.profPage || 1;
  var itemPage = opts.itemPage || 1;
  var profChunkStart = Math.floor((profPage - 1) / TD_API_CONFIG.CHUNK_PAGES) * chunkSize;
  var itemChunkStart = Math.floor((itemPage - 1) / TD_API_CONFIG.CHUNK_PAGES) * chunkSize;

  var profMode = opts.profMode || 'jastip';
  var profSorted = filtered.slice().sort(function (a, b) {
    var fa = freqByPassport[a.passport] || 1;
    var fb = freqByPassport[b.passport] || 1;
    if (profMode === 'jastip') {
      if (fb !== fa) return fb - fa;
      if (b.qty !== a.qty) return b.qty - a.qty;
      return b.dateStr > a.dateStr ? 1 : (b.dateStr < a.dateStr ? -1 : 0);
    }
    if (profMode === 'qty') return (b.qty - a.qty) || (b.customsValue - a.customsValue);
    return b.dateStr > a.dateStr ? 1 : (b.dateStr < a.dateStr ? -1 : 0);
  });

  var profRows = profSorted.slice(profChunkStart, profChunkStart + chunkSize).map(function (it) {
    return {
      passengerName: it.passengerName,
      passport: it.passport,
      freq: freqByPassport[it.passport] || 1,
      route: it.route,
      desc: it.desc,
      qty: it.qty,
      unit: it.unit
    };
  });

  var itemSort = opts.itemSort || 'value';
  var itemSorted = filtered.slice().sort(function (a, b) {
    if (itemSort === 'date') {
      if (b.dateStr !== a.dateStr) return b.dateStr > a.dateStr ? 1 : -1;
      return b.customsValue - a.customsValue;
    }
    if (itemSort === 'bm') return (b.estimasiBm - a.estimasiBm) || (b.customsValue - a.customsValue);
    return b.customsValue - a.customsValue;
  });

  var itemRows = itemSorted.slice(itemChunkStart, itemChunkStart + chunkSize).map(function (it) {
    return {
      dateStr: it.dateStr,
      jenis: it.jenis,
      noDok: it.noDok,
      hsCode: it.hsCode,
      desc: it.desc,
      customsValue: it.customsValue,
      exemptionUsd: it.exemptionUsd,
      bmTariff: it.bmTariff,
      estimasiBm: it.estimasiBm,
      officerName: it.officerName || '-',
      officerNip: it.officerNip || '-'
    };
  });

  return {
    ok: true,
    datasetTotalItems: opts.datasetTotalItems || filtered.length,
    resolvedFrom: opts.resolvedFrom || '',
    resolvedTo: opts.resolvedTo || '',
    minDate: opts.minDate || '',
    maxDate: opts.maxDate || '',
    filteredCount: filtered.length,
    uniqueDocs: Object.keys(uniqueDocSet).length,
    totalValue: totalValue,
    avgValue: valueCount > 0 ? Math.round(totalValue / valueCount) : 0,
    repeatCount: repeatCount,
    topHs: hsSorted[0] || null,
    topPort: portSorted[0] || null,
    highestItem: highestItem ? {
      customsValue: highestItem.customsValue,
      desc: highestItem.desc,
      jenis: highestItem.jenis,
      noDok: highestItem.noDok
    } : null,
    top8Hs: hsSorted.slice(0, 8),
    originPorts: top6Ports,
    otherPortsCount: otherPortsCount,
    officerSummary: officerSummary,
    officerStats: officerStats,
    pageSize: pageSize,
    chunkPages: TD_API_CONFIG.CHUNK_PAGES,
    profPage: profPage,
    profChunkStart: profChunkStart,
    profTotal: profSorted.length,
    profRows: profRows,
    itemPage: itemPage,
    itemChunkStart: itemChunkStart,
    itemTotal: itemSorted.length,
    itemRows: itemRows
  };
}

// ---------------------------------------------------------------------------
// Action: meta (CacheService 6h -> 25KB Drive preset -> fallback 3-col Sheet)
// ---------------------------------------------------------------------------

function tdApiHandleMeta_(req) {
  var cache = CacheService.getScriptCache();
  var ver = tdApiGetCacheVer_();
  var cacheKey = 'td_meta_' + ver;
  if (!req.force) {
    var cached = cache.get(cacheKey);
    if (cached) {
      try { return JSON.parse(cached); } catch (_) {}
    }
    var bundle = tdApiReadDriveGzip_('API_PRESETS_FILE_ID');
    if (bundle && bundle.meta) {
      try { cache.put(cacheKey, JSON.stringify(bundle.meta), TD_API_CONFIG.CACHE_TTL_SEC); } catch (_) {}
      return bundle.meta;
    }
  }

  // Fallback jika indeks Drive belum dibangun
  var sheet = tdApiGetCommoditySheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return { ok: true, totalItems: 0, totalDocs: 0, years: [], minDate: '', maxDate: '' };
  }
  var cols = sheet.getRange(2, 1, lastRow - 1, 3).getDisplayValues();
  var docSet = Object.create(null);
  var yearSet = Object.create(null);
  var minDate = '';
  var maxDate = '';
  var totalItems = 0;

  for (var i = 0; i < cols.length; i++) {
    var r = cols[i];
    var jenis = r[0] ? r[0].trim().toUpperCase() : '';
    var noDok = r[1] ? r[1].trim() : '-';
    if (!jenis && noDok === '-') continue;
    totalItems++;
    var d = r[2] ? r[2].trim().slice(0, 10) : '';
    if (d.length === 10 && d.charCodeAt(4) === 45 && d.charCodeAt(7) === 45 && d >= '2020-01-01' && d <= '2030-12-31') {
      if (!minDate || d < minDate) minDate = d;
      if (!maxDate || d > maxDate) maxDate = d;
      yearSet[d.slice(0, 4)] = 1;
    } else {
      d = '';
    }
    docSet[jenis + '|' + noDok + '|' + d] = 1;
  }

  var result = {
    ok: true,
    totalItems: totalItems,
    totalDocs: Object.keys(docSet).length,
    years: Object.keys(yearSet).sort().reverse(),
    minDate: minDate,
    maxDate: maxDate
  };
  try { cache.put(cacheKey, JSON.stringify(result), TD_API_CONFIG.CACHE_TTL_SEC); } catch (_) {}
  return result;
}

// ---------------------------------------------------------------------------
// Action: search (Fast ~1MB Drive Gzip Index -> fallback narrow Sheet scan)
// ---------------------------------------------------------------------------

function tdApiHandleSearch_(req, username) {
  var qRaw = String(req.query || '').trim();
  if (qRaw.length < 2) {
    return { ok: false, code: 'QUERY_TOO_SHORT', error: 'Masukkan minimal 2 karakter untuk mencari.' };
  }

  var fieldMode = String(req.fieldMode || 'all').toLowerCase();
  var jenisFilter = String(req.jenis || 'ALL').toUpperCase();
  var yearFilter = String(req.year || 'ALL').trim();
  var tokens = qRaw.toLowerCase().split(/\s+/).filter(Boolean);

  var docsBundle = tdApiReadDriveGzip_('API_DOCS_FILE_ID');
  var docOrder = [];

  if (docsBundle && Array.isArray(docsBundle.docs)) {
    // FAST PATH: ZERO SpreadsheetApp! Scan pre-grouped compact tuples di V8 (~15 ms)
    var docs = docsBundle.docs;
    for (var i = 0; i < docs.length; i++) {
      var d = docs[i];
      if (jenisFilter !== 'ALL' && d[0] !== jenisFilter) continue;
      if (yearFilter !== 'ALL' && (d[2] ? d[2].slice(0, 4) : '') !== yearFilter) continue;

      var target = (fieldMode === 'passport')
        ? String(d[5] || '').toLowerCase()
        : (fieldMode === 'name')
          ? String(d[4] || '').toLowerCase()
          : d[17];

      var ok = true;
      for (var t = 0; t < tokens.length; t++) {
        if (target.indexOf(tokens[t]) === -1) { ok = false; break; }
      }
      if (!ok) continue;

      var itemsOut = [];
      var sumCustoms = 0;
      var sumEstBm = 0;
      var rawItems = d[16];
      for (var j = 0; j < rawItems.length; j++) {
        var ri = rawItems[j];
        sumCustoms += ri[4] || 0;
        sumEstBm += ri[7] || 0;
        itemsOut.push({
          hsCode: ri[0], desc: ri[1], qty: ri[2], unit: ri[3],
          customsValue: ri[4], exemptionUsd: ri[5], bmTariff: ri[6], estimasiBm: ri[7]
        });
      }

      docOrder.push({
        jenis: d[0], noDok: d[1], dateStr: d[2], year: d[2] ? d[2].slice(0, 4) : '',
        lokasi: d[3], passengerName: d[4], passport: d[5], nationality: d[6],
        flight: d[7], airline: d[8], originPort: d[9], originCode: d[10],
        destPort: d[11], arrivalDate: d[12], status: d[13], bppm: d[14],
        route: tdApiBuildRoute_(d[8], d[7], d[10]),
        totalBayar: d[15] || 0,
        totalCustomsValue: sumCustoms,
        totalEstBm: sumEstBm,
        items: itemsOut
      });
    }
  } else {
    // Fallback ke SpreadsheetApp bila indeks Drive belum dibangun
    docOrder = tdApiSearchSheetFallback_(tokens, fieldMode, jenisFilter, yearFilter);
  }

  var cdCount = 0;
  var pibkCount = 0;
  var totalBayar = 0;
  var totalCustoms = 0;
  var totalEstBm = 0;
  var totalItems = 0;
  var paxMap = Object.create(null);

  for (var idx = 0; idx < docOrder.length; idx++) {
    var cur = docOrder[idx];
    if (cur.jenis === 'CD') cdCount++;
    else if (cur.jenis === 'PIBK') pibkCount++;
    totalBayar += cur.totalBayar;
    totalCustoms += cur.totalCustomsValue;
    totalEstBm += cur.totalEstBm;
    totalItems += cur.items.length;

    var pk = cur.passport + '|' + cur.passengerName;
    if (!paxMap[pk]) paxMap[pk] = { passport: cur.passport, name: cur.passengerName, count: 0 };
    paxMap[pk].count++;
  }

  var paxList = Object.keys(paxMap).map(function (k) { return paxMap[k]; })
    .sort(function (a, b) { return b.count - a.count; });

  var totalMatchedDocs = docOrder.length;
  var truncated = totalMatchedDocs > TD_API_CONFIG.MAX_SEARCH_DOCS;
  var returnedDocs = truncated ? docOrder.slice(0, TD_API_CONFIG.MAX_SEARCH_DOCS) : docOrder;

  tdApiLogAudit_(username, 'SEARCH', 'q="' + qRaw + '" mode=' + fieldMode + ' jenis=' + jenisFilter + ' year=' + yearFilter, totalMatchedDocs);

  return {
    ok: true,
    query: qRaw,
    fastIndex: Boolean(docsBundle),
    totalMatchedDocs: totalMatchedDocs,
    truncated: truncated,
    summary: {
      cdCount: cdCount,
      pibkCount: pibkCount,
      totalBayar: totalBayar,
      totalCustoms: totalCustoms,
      totalEstBm: totalEstBm,
      totalItems: totalItems,
      uniquePassengers: paxList.length,
      passengerChips: paxList.length > 1 && paxList.length <= 12 ? paxList : []
    },
    docs: returnedDocs
  };
}

function tdApiSearchSheetFallback_(tokens, fieldMode, jenisFilter, yearFilter) {
  var sheet = tdApiGetCommoditySheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  var numRows = lastRow - 1;
  var scanCols = sheet.getRange(2, 1, numRows, 6).getDisplayValues();
  var bppmCols = (fieldMode === 'all') ? sheet.getRange(2, 15, numRows, 1).getDisplayValues() : null;
  var matchedNums = [];

  for (var i = 0; i < scanCols.length; i++) {
    var sr = scanCols[i];
    var jenis = sr[0] ? sr[0].trim().toUpperCase() : '';
    if (jenisFilter !== 'ALL' && jenis !== jenisFilter) continue;
    if (yearFilter !== 'ALL' && (sr[2] ? sr[2].trim().slice(0, 4) : '') !== yearFilter) continue;

    var target = (fieldMode === 'passport')
      ? (sr[5] || '').toLowerCase()
      : (fieldMode === 'name')
        ? (sr[4] || '').toLowerCase()
        : ((sr[5] || '') + ' ' + (sr[4] || '') + ' ' + (sr[1] || '') + ' ' + (bppmCols[i][0] || '')).toLowerCase();

    var ok = true;
    for (var t = 0; t < tokens.length; t++) {
      if (target.indexOf(tokens[t]) === -1) { ok = false; break; }
    }
    if (ok) matchedNums.push(i + 2);
  }
  if (!matchedNums.length) return [];

  var fullRows = [];
  var allVals = sheet.getRange(2, 1, numRows, 23).getValues();
  for (var m = 0; m < matchedNums.length; m++) fullRows.push(allVals[matchedNums[m] - 2]);

  var docMap = Object.create(null);
  var docOrder = [];
  for (var k = 0; k < fullRows.length; k++) {
    var it = tdApiNormalizeRow_(fullRows[k]);
    if (!it) continue;
    var dk = (it.noDok && it.noDok !== '-')
      ? (it.jenis + '|' + it.noDok + '|' + it.dateStr)
      : (it.jenis + '|-|' + it.dateStr + '|' + it.passport + '|' + it.passengerName);
    var doc = docMap[dk];
    if (!doc) {
      doc = {
        jenis: it.jenis, noDok: it.noDok, dateStr: it.dateStr, year: it.year,
        lokasi: it.lokasi, passengerName: it.passengerName, passport: it.passport,
        nationality: it.nationality, flight: it.flight, airline: it.airline,
        originPort: it.originPort, originCode: it.originCode, destPort: it.destPort,
        arrivalDate: it.arrivalDate, status: it.status, bppm: it.bppm, route: it.route,
        totalBayar: 0, totalCustomsValue: 0, totalEstBm: 0, items: []
      };
      docMap[dk] = doc;
      docOrder.push(doc);
    }
    doc.totalBayar += it.totalBayar || 0;
    doc.totalCustomsValue += it.customsValue || 0;
    doc.totalEstBm += it.estimasiBm || 0;
    doc.items.push({
      hsCode: it.hsCode, desc: it.desc, qty: it.qty, unit: it.unit,
      customsValue: it.customsValue, exemptionUsd: it.exemptionUsd,
      bmTariff: it.bmTariff, estimasiBm: it.estimasiBm
    });
  }
  docOrder.sort(function (a, b) {
    if (b.dateStr !== a.dateStr) return b.dateStr > a.dateStr ? 1 : -1;
    return b.totalBayar - a.totalBayar;
  });
  return docOrder;
}

// ---------------------------------------------------------------------------
// Action: commodity (CacheService 6h -> 25KB Preset -> 1MB Docs Index -> Sheet)
// ---------------------------------------------------------------------------

function tdApiHandleCommodity_(req, username) {
  var preset = String(req.preset || '').trim();
  var from = String(req.dateFrom || '').trim();
  var to = String(req.dateTo || '').trim();
  var jenisFilter = String(req.jenis || 'ALL').toUpperCase();
  var searchQ = String(req.search || '').trim().toLowerCase();
  var profMode = String(req.profMode || 'jastip');
  var itemSort = String(req.itemSort || 'value');
  var pageSize = Math.max(5, Math.min(50, Number(req.pageSize) || TD_API_CONFIG.DEFAULT_PAGE_SIZE));
  var profPage = Math.max(1, Number(req.profPage) || 1);
  var itemPage = Math.max(1, Number(req.itemPage) || 1);
  var profChunkIdx = Math.floor((profPage - 1) / TD_API_CONFIG.CHUNK_PAGES);
  var itemChunkIdx = Math.floor((itemPage - 1) / TD_API_CONFIG.CHUNK_PAGES);

  var cache = CacheService.getScriptCache();
  var ver = tdApiGetCacheVer_();
  var cacheKey = tdApiCommodityCacheKey_(ver, preset, from, to, jenisFilter, searchQ, profMode, profChunkIdx, itemSort, itemChunkIdx, pageSize);

  // Layer 1: CacheService (6 jam, ~0 ms sheet/drive I/O!)
  if (!req.force) {
    var cached = cache.get(cacheKey);
    if (cached) {
      try {
        var parsedCache = JSON.parse(cached);
        parsedCache.profPage = profPage;
        parsedCache.itemPage = itemPage;
        parsedCache.fromCache = true;
        if (req.logAudit !== false) {
          tdApiLogAudit_(username, 'COMMODITY_VIEW', 'cache ' + (parsedCache.resolvedFrom || '*') + '..' + (parsedCache.resolvedTo || '*') + ' jenis=' + jenisFilter, parsedCache.filteredCount || 0);
        }
        return parsedCache;
      } catch (_) {}
    }
  }

  // Layer 2: Pre-computed 25KB Drive Preset untuk 5 tombol preset standar!
  var isStandardPreset = preset && jenisFilter === 'ALL' && !searchQ &&
    profMode === 'jastip' && itemSort === 'value' &&
    profChunkIdx === 0 && itemChunkIdx === 0 && pageSize === TD_API_CONFIG.DEFAULT_PAGE_SIZE;

  if (!req.force && isStandardPreset) {
    var presetsBundle = tdApiReadDriveGzip_('API_PRESETS_FILE_ID');
    if (presetsBundle && presetsBundle.presets && presetsBundle.presets[preset]) {
      var pPayload = presetsBundle.presets[preset];
      pPayload.profPage = profPage;
      pPayload.itemPage = itemPage;
      pPayload.fromFastPreset = true;
      try {
        var serP = JSON.stringify(pPayload);
        if (serP.length < 95000) cache.put(cacheKey, serP, TD_API_CONFIG.CACHE_TTL_SEC);
      } catch (_) {}
      if (req.logAudit !== false) {
        tdApiLogAudit_(username, 'COMMODITY_VIEW', 'preset=' + preset, pPayload.filteredCount || 0);
      }
      return pPayload;
    }
  }

  // Layer 3: ~1MB Drive Docs Index untuk filter custom / sort / chunk > 0 (ZERO SpreadsheetApp!)
  var docsBundle = tdApiReadDriveGzip_('API_DOCS_FILE_ID');
  var payload;

  if (docsBundle && Array.isArray(docsBundle.docs)) {
    var meta = docsBundle.meta || {};
    if (preset) {
      var resolved = tdApiResolvePresetDates_(preset, meta.minDate, meta.maxDate);
      from = resolved.from;
      to = resolved.to;
    }
    var filteredFromIndex = tdApiExpandDocsToFilteredItems_(docsBundle.docs, from, to, jenisFilter, searchQ);
    payload = tdApiAggregateItems_(filteredFromIndex, {
      datasetTotalItems: meta.totalItems || filteredFromIndex.length,
      resolvedFrom: from,
      resolvedTo: to,
      minDate: meta.minDate || '',
      maxDate: meta.maxDate || '',
      profMode: profMode,
      itemSort: itemSort,
      profPage: profPage,
      itemPage: itemPage,
      pageSize: pageSize
    });
    payload.fromFastIndex = true;
  } else {
    // Layer 4: Fallback ke SpreadsheetApp bila indeks Drive belum dibangun
    var metaFb = tdApiHandleMeta_({ force: Boolean(req.force) });
    if (preset) {
      var resFb = tdApiResolvePresetDates_(preset, metaFb.minDate, metaFb.maxDate);
      from = resFb.from;
      to = resFb.to;
    }
    var sheet = tdApiGetCommoditySheet_();
    var lastRow = sheet.getLastRow();
    var numColsFb = Math.min(25, Math.max(23, sheet.getLastColumn()));
    var values = (lastRow >= 2) ? sheet.getRange(2, 1, lastRow - 1, numColsFb).getValues() : [];
    var filteredFb = [];
    for (var k = 0; k < values.length; k++) {
      var it = tdApiNormalizeRow_(values[k]);
      if (!it) continue;
      if (jenisFilter !== 'ALL' && it.jenis !== jenisFilter) continue;
      if (from && (!it.dateStr || it.dateStr < from)) continue;
      if (to && (!it.dateStr || it.dateStr > to)) continue;
      if (searchQ) {
        var blob = (it.jenis + ' ' + it.noDok + ' ' + it.passengerName + ' ' + it.passport + ' ' +
          it.flight + ' ' + it.originPort + ' ' + it.originCode + ' ' + it.hsCode + ' ' + it.desc + ' ' +
          (it.officerName || '') + ' ' + (it.officerNip || '')).toLowerCase();
        if (blob.indexOf(searchQ) === -1) continue;
      }
      filteredFb.push(it);
    }
    payload = tdApiAggregateItems_(filteredFb, {
      datasetTotalItems: metaFb.totalItems || values.length,
      resolvedFrom: from,
      resolvedTo: to,
      minDate: metaFb.minDate || '',
      maxDate: metaFb.maxDate || '',
      profMode: profMode,
      itemSort: itemSort,
      profPage: profPage,
      itemPage: itemPage,
      pageSize: pageSize
    });
  }

  try {
    var serialized = JSON.stringify(payload);
    if (serialized.length < 95000) cache.put(cacheKey, serialized, TD_API_CONFIG.CACHE_TTL_SEC);
  } catch (_) {}

  if (req.logAudit !== false) {
    tdApiLogAudit_(username, 'COMMODITY_VIEW', 'range=' + (from || '*') + '..' + (to || '*') + ' jenis=' + jenisFilter + (searchQ ? ' q="' + searchQ + '"' : ''), payload.filteredCount || 0);
  }

  return payload;
}

// ---------------------------------------------------------------------------
// Action: commodity_export (Uses ~1MB Drive Docs Index -> fallback Sheet)
// ---------------------------------------------------------------------------

function tdApiHandleCommodityExport_(req, username) {
  var from = String(req.dateFrom || '').trim();
  var to = String(req.dateTo || '').trim();
  var jenisFilter = String(req.jenis || 'ALL').toUpperCase();
  var searchQ = String(req.search || '').trim().toLowerCase();
  var fmt = String(req.format || 'xlsx').toLowerCase();

  var items;
  var docsBundle = tdApiReadDriveGzip_('API_DOCS_FILE_ID');
  if (docsBundle && Array.isArray(docsBundle.docs)) {
    items = tdApiExpandDocsToFilteredItems_(docsBundle.docs, from, to, jenisFilter, searchQ);
  } else {
    var sheet = tdApiGetCommoditySheet_();
    var lastRow = sheet.getLastRow();
    var numColsEx = Math.min(25, Math.max(23, sheet.getLastColumn()));
    var values = (lastRow >= 2) ? sheet.getRange(2, 1, lastRow - 1, numColsEx).getValues() : [];
    items = [];
    for (var i = 0; i < values.length; i++) {
      var it = tdApiNormalizeRow_(values[i]);
      if (!it) continue;
      if (jenisFilter !== 'ALL' && it.jenis !== jenisFilter) continue;
      if (from && (!it.dateStr || it.dateStr < from)) continue;
      if (to && (!it.dateStr || it.dateStr > to)) continue;
      if (searchQ) {
        var blob = (it.jenis + ' ' + it.noDok + ' ' + it.passengerName + ' ' + it.passport + ' ' +
          it.flight + ' ' + it.originPort + ' ' + it.originCode + ' ' + it.hsCode + ' ' + it.desc + ' ' +
          (it.officerName || '') + ' ' + (it.officerNip || '')).toLowerCase();
        if (blob.indexOf(searchQ) === -1) continue;
      }
      items.push(it);
    }
  }

  var totalMatched = items.length;
  var limit = Math.min(totalMatched, TD_API_CONFIG.MAX_EXPORT_ROWS);
  var out = [];
  for (var j = 0; j < limit; j++) {
    var cur = items[j];
    out.push({
      'Jenis Dokumen': cur.jenis,
      'No Dokumen': cur.noDok,
      'Tanggal': cur.dateStr,
      'Lokasi': cur.lokasi,
      'Nama': cur.passengerName,
      'Identitas': cur.passport,
      'Kebangsaan': cur.nationality,
      'No Flight': cur.flight,
      'Pelabuhan Asal': cur.originPort,
      'Kode Asal': cur.originCode,
      'Status Akhir': cur.status,
      'No BPPM': cur.bppm,
      'HS Code': cur.hsCode,
      'Uraian Barang': cur.desc,
      'Qty': cur.qty,
      'Satuan': cur.unit,
      'Nilai Pabean (IDR)': cur.customsValue,
      'Pembebasan (USD)': cur.exemptionUsd,
      'BM Tarif (%)': cur.bmTariff,
      'Estimasi BM (IDR)': cur.estimasiBm,
      'Petugas Penetapan': cur.officerName || '-',
      'NIP Petugas': cur.officerNip || '-'
    });
  }

  tdApiLogAudit_(username, 'COMMODITY_EXPORT_' + fmt.toUpperCase(), 'range=' + (from || '*') + '..' + (to || '*') + ' jenis=' + jenisFilter, out.length);

  return {
    ok: true,
    totalMatched: totalMatched,
    truncated: totalMatched > TD_API_CONFIG.MAX_EXPORT_ROWS,
    rows: out
  };
}
