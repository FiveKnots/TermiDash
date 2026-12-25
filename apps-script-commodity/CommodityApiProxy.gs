/**
 * TermiDash Commodity — CommodityApiProxy.gs (v2 — Optimized)
 * ---------------------------------------------------------------------------
 * Private Backend API Proxy untuk halaman "Commodity" & "Cari Penumpang".
 *
 * Optimasi performa:
 *   - ZERO Utilities.formatDate() di dalam loop (pakai konversi tanggal UTC+7
 *     murni di V8 JS -> ~1000x lebih cepat).
 *   - Action `meta` hanya membaca 3 kolom (A:C) dengan getDisplayValues().
 *   - Action `search` hanya men-scan 6–7 kolom (A:F + O) lalu mengambil 23
 *     kolom khusus baris yang cocok saja.
 *   - Action `commodity` memakai single-pass filter + CacheService (10 menit)
 *     dengan chunk 100 baris (5 halaman sekaligus) + cache version invalidation.
 *   - Login sekaligus menyertakan cached `meta` bila tersedia.
 */

var TD_API_CONFIG = {
  SHEET_NAME: 'COMMODITY',
  AUDIT_SHEET_NAME: 'AUDIT_LOG',
  TIMEZONE: 'Asia/Jakarta',
  WIB_OFFSET_MS: 7 * 3600 * 1000,
  TOKEN_TTL_SEC: 8 * 3600,       // Sesi berlaku 8 jam (1 shift kerja)
  CACHE_TTL_SEC: 600,            // Cache metadata & agregasi Commodity 10 menit
  RATE_LIMIT_MAX_FAILS: 12,      // Maks gagal login berturut-turut per 15 menit
  RATE_LIMIT_WINDOW_SEC: 900,
  MAX_SEARCH_DOCS: 500,          // Batas dokumen per query Cari Penumpang
  MAX_EXPORT_ROWS: 15000,        // Batas baris per unduhan Excel/CSV
  DEFAULT_PAGE_SIZE: 20,
  CHUNK_PAGES: 5,                // Kirim 5 halaman (100 baris) per request agar pagination lokal instan
  MAX_SCATTERED_RANGES: 40       // Di atas 40 range terpisah, fallback ke 1 bulk read
};

// ---------------------------------------------------------------------------
// Setup Kredensial Web API (jalankan sekali dari menu atau editor)
// ---------------------------------------------------------------------------

/**
 * Simpan kredensial login internal Web App secara aman di Script Properties.
 * Contoh dari editor: setApiCredentials('PabeanTerminal', 'password_anda')
 */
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

/**
 * Rotasi secret token untuk langsung memutus semua sesi aktif yang sedang login.
 */
function revokeAllApiSessions() {
  var props = PropertiesService.getScriptProperties();
  var newSecret = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  props.setProperty('API_SIGNING_SECRET', newSecret);
  Logger.log('Semua sesi aktif Web API telah dicabut.');
  return 'Semua sesi aktif Web API berhasil dicabut.';
}

/**
 * Invalidate semua cache metadata & Commodity secara O(1) dengan menaikkan versi cache.
 * Dipanggil otomatis setelah cron sync harian menambahkan baris baru.
 */
function tdApiInvalidateMetaCache_() {
  try {
    var props = PropertiesService.getScriptProperties();
    var nextVer = String((Number(props.getProperty('API_CACHE_VER') || '1') || 1) + 1);
    props.setProperty('API_CACHE_VER', nextVer);
  } catch (_) {}
}

function tdApiGetCacheVer_() {
  try {
    return PropertiesService.getScriptProperties().getProperty('API_CACHE_VER') || '1';
  } catch (_) {
    return '1';
  }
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
  ui.alert(msg + '\n\nLangkah berikutnya: klik Deploy -> Manage deployments -> Edit (ikon pensil) -> New version -> Deploy.');
}

function menuRevokeApiSessions_() {
  var ui = SpreadsheetApp.getUi();
  var msg = revokeAllApiSessions();
  ui.alert(msg);
}

// ---------------------------------------------------------------------------
// Web App HTTP Entry Points
// ---------------------------------------------------------------------------

function doGet() {
  return tdApiJsonResponse_({
    ok: true,
    service: 'TermiDash Commodity Private API',
    version: 2,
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
      return tdApiJsonResponse_({
        ok: true,
        username: session.u,
        expiresAt: session.exp * 1000
      });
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
// Auth, Crypto & Audit Log Helpers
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
  var payloadObj = {
    u: username,
    iat: nowSec,
    exp: nowSec + TD_API_CONFIG.TOKEN_TTL_SEC
  };
  var payloadB64 = tdApiBase64UrlEncode_(JSON.stringify(payloadObj));
  var sigBytes = Utilities.computeHmacSha256Signature(payloadB64, secret, Utilities.Charset.UTF_8);
  var sigB64 = Utilities.base64EncodeWebSafe(sigBytes).replace(/=+$/, '');
  return {
    token: payloadB64 + '.' + sigB64,
    expiresAt: payloadObj.exp * 1000
  };
}

function tdApiVerifyToken_(token) {
  if (!token || typeof token !== 'string') return null;
  var parts = token.split('.');
  if (parts.length !== 2) return null;

  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('API_SIGNING_SECRET');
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

  // Sertakan cached meta bila sudah ada agar Cari Penumpang siap seketika
  var cachedMeta = null;
  try {
    var rawMeta = cache.get('td_meta_' + tdApiGetCacheVer_());
    if (rawMeta) cachedMeta = JSON.parse(rawMeta);
  } catch (_) {}

  return {
    ok: true,
    token: signed.token,
    username: expectedUser,
    expiresAt: signed.expiresAt,
    meta: cachedMeta
  };
}

function tdApiNowWibString_() {
  var d = new Date(Date.now() + TD_API_CONFIG.WIB_OFFSET_MS);
  var p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
    ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
}

function tdApiLogAudit_(user, action, detail, resultCount) {
  try {
    var ss = tdApiGetSpreadsheet_();
    var sheet = ss.getSheetByName(TD_API_CONFIG.AUDIT_SHEET_NAME);
    if (!sheet) {
      sheet = ss.insertSheet(TD_API_CONFIG.AUDIT_SHEET_NAME);
      sheet.appendRow(['Timestamp (WIB)', 'User', 'Action', 'Detail', 'Results']);
      sheet.setFrozenRows(1);
    }
    sheet.appendRow([
      tdApiNowWibString_(),
      String(user || '-'),
      String(action || '-'),
      String(detail || '-').slice(0, 200),
      Number(resultCount || 0)
    ]);
  } catch (_) {}
}

// ---------------------------------------------------------------------------
// Fast Pure-V8 Sheet Helpers (ZERO Utilities.formatDate in hot loops!)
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

/**
 * Pure-JS ISO date converter (WIB UTC+7) — ~1000x faster than Utilities.formatDate().
 */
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

  var route = ((airline && airline !== '-' ? airline + (flight && flight !== '-' ? ' ' + flight : '') : (flight && flight !== '-' ? flight : '-'))) + ' (' + originCode + ')';
  var estimasiBm = Math.round((customsValue > 0 ? customsValue : 0) * (bmTariff / 100));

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
    route: route,
    hsCode: hsCode,
    desc: desc,
    qty: qty,
    unit: unit,
    customsValue: customsValue,
    exemptionUsd: exemptionUsd,
    bmTariff: bmTariff,
    estimasiBm: estimasiBm,
    totalBayar: totalBayar
  };
}

function tdApiShiftDateIso_(iso, deltaDays) {
  var p = iso.split('-');
  var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + deltaDays));
  var m = d.getUTCMonth() + 1;
  var day = d.getUTCDate();
  return d.getUTCFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
}

// ---------------------------------------------------------------------------
// Action: meta (Narrow 3-column scan A:C + 10-minute CacheService)
// ---------------------------------------------------------------------------

function tdApiHandleMeta_(req) {
  var cache = CacheService.getScriptCache();
  var cacheKey = 'td_meta_' + tdApiGetCacheVer_();
  if (!req.force) {
    var cached = cache.get(cacheKey);
    if (cached) {
      try { return JSON.parse(cached); } catch (_) {}
    }
  }

  var sheet = tdApiGetCommoditySheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return { ok: true, totalItems: 0, totalDocs: 0, years: [], minDate: '', maxDate: '' };
  }

  // Hanya baca 3 kolom (A: Jenis, B: No Dok, C: Tanggal) sebagai string -> ~8x lebih cepat!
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
      yearSet[d.slice(0, 4)] = true;
    } else {
      d = '';
    }
    docSet[jenis + '|' + noDok + '|' + d] = 1;
  }

  var years = Object.keys(yearSet).sort().reverse();
  var result = {
    ok: true,
    totalItems: totalItems,
    totalDocs: Object.keys(docSet).length,
    years: years,
    minDate: minDate,
    maxDate: maxDate
  };

  try {
    cache.put(cacheKey, JSON.stringify(result), TD_API_CONFIG.CACHE_TTL_SEC);
  } catch (_) {}

  return result;
}

// ---------------------------------------------------------------------------
// Action: search (Fast Narrow Column Scan -> Fetch Full 23 Cols Only for Hits)
// ---------------------------------------------------------------------------

function tdApiFetchRowsByNumbers_(sheet, rowNums) {
  if (!rowNums.length) return [];

  // Gabungkan baris yang berdekatan (gap <= 15 baris) menjadi 1 blok getRange
  var ranges = [];
  var rStart = rowNums[0];
  var rEnd = rowNums[0];
  for (var i = 1; i < rowNums.length; i++) {
    if (rowNums[i] <= rEnd + 15) {
      rEnd = rowNums[i];
    } else {
      ranges.push([rStart, rEnd]);
      rStart = rowNums[i];
      rEnd = rowNums[i];
    }
  }
  ranges.push([rStart, rEnd]);

  // Bila hasil terlalu tersebar (> 40 blok), 1 bulk read lebih cepat dari 40+ RPC call
  if (ranges.length > TD_API_CONFIG.MAX_SCATTERED_RANGES) {
    var lastRow = sheet.getLastRow();
    var allVals = sheet.getRange(2, 1, lastRow - 1, 23).getValues();
    var picked = [];
    for (var k = 0; k < rowNums.length; k++) {
      picked.push(allVals[rowNums[k] - 2]);
    }
    return picked;
  }

  var wantSet = Object.create(null);
  for (var w = 0; w < rowNums.length; w++) wantSet[rowNums[w]] = true;

  var out = [];
  for (var g = 0; g < ranges.length; g++) {
    var sRow = ranges[g][0];
    var cnt = ranges[g][1] - sRow + 1;
    var block = sheet.getRange(sRow, 1, cnt, 23).getValues();
    for (var b = 0; b < block.length; b++) {
      if (wantSet[sRow + b]) out.push(block[b]);
    }
  }
  return out;
}

function tdApiHandleSearch_(req, username) {
  var qRaw = String(req.query || '').trim();
  if (qRaw.length < 2) {
    return {
      ok: false,
      code: 'QUERY_TOO_SHORT',
      error: 'Masukkan minimal 2 karakter untuk mencari.'
    };
  }

  var fieldMode = String(req.fieldMode || 'all').toLowerCase();
  var jenisFilter = String(req.jenis || 'ALL').toUpperCase();
  var yearFilter = String(req.year || 'ALL').trim();
  var tokens = qRaw.toLowerCase().split(/\s+/).filter(Boolean);

  var sheet = tdApiGetCommoditySheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return {
      ok: true,
      query: qRaw,
      totalMatchedDocs: 0,
      truncated: false,
      summary: { cdCount: 0, pibkCount: 0, totalBayar: 0, totalCustoms: 0, totalEstBm: 0, totalItems: 0, uniquePassengers: 0, passengerChips: [] },
      docs: []
    };
  }

  // Tahap 1: Scan cepat hanya 6 kolom (A:F) + opsional kolom O (BPPM) saat mode === 'all'
  var numRows = lastRow - 1;
  var scanCols = sheet.getRange(2, 1, numRows, 6).getDisplayValues();
  var bppmCols = (fieldMode === 'all') ? sheet.getRange(2, 15, numRows, 1).getDisplayValues() : null;

  var matchedRowNums = [];
  for (var i = 0; i < scanCols.length; i++) {
    var sr = scanCols[i];
    var jenis = sr[0] ? sr[0].trim().toUpperCase() : '';
    if (jenisFilter !== 'ALL' && jenis !== jenisFilter) continue;

    if (yearFilter !== 'ALL') {
      var dStr = sr[2] ? sr[2].trim().slice(0, 4) : '';
      if (dStr !== yearFilter) continue;
    }

    var target = '';
    if (fieldMode === 'passport') {
      target = (sr[5] || '').toLowerCase();
    } else if (fieldMode === 'name') {
      target = (sr[4] || '').toLowerCase();
    } else {
      target = ((sr[5] || '') + ' ' + (sr[4] || '') + ' ' + (sr[1] || '') + ' ' + (bppmCols[i][0] || '')).toLowerCase();
    }

    var ok = true;
    for (var t = 0; t < tokens.length; t++) {
      if (target.indexOf(tokens[t]) === -1) {
        ok = false;
        break;
      }
    }
    if (ok) matchedRowNums.push(i + 2);
  }

  // Tahap 2: Ambil 23 kolom HANYA untuk baris yang cocok!
  var matchedFullRows = tdApiFetchRowsByNumbers_(sheet, matchedRowNums);

  var docMap = Object.create(null);
  var docOrder = [];
  for (var m = 0; m < matchedFullRows.length; m++) {
    var item = tdApiNormalizeRow_(matchedFullRows[m]);
    if (!item) continue;

    var docKey = (item.noDok && item.noDok !== '-')
      ? (item.jenis + '|' + item.noDok + '|' + item.dateStr)
      : (item.jenis + '|-|' + item.dateStr + '|' + item.passport + '|' + item.passengerName);

    var doc = docMap[docKey];
    if (!doc) {
      doc = {
        docKey: docKey,
        jenis: item.jenis,
        noDok: item.noDok,
        dateStr: item.dateStr,
        year: item.year,
        lokasi: item.lokasi,
        passengerName: item.passengerName,
        passport: item.passport,
        nationality: item.nationality,
        flight: item.flight,
        airline: item.airline,
        originPort: item.originPort,
        originCode: item.originCode,
        destPort: item.destPort,
        arrivalDate: item.arrivalDate,
        status: item.status,
        bppm: item.bppm,
        route: item.route,
        totalBayar: 0,
        totalCustomsValue: 0,
        totalEstBm: 0,
        items: []
      };
      docMap[docKey] = doc;
      docOrder.push(doc);
    }

    doc.totalBayar += item.totalBayar || 0;
    doc.totalCustomsValue += item.customsValue || 0;
    doc.totalEstBm += item.estimasiBm || 0;
    doc.items.push({
      hsCode: item.hsCode,
      desc: item.desc,
      qty: item.qty,
      unit: item.unit,
      customsValue: item.customsValue,
      exemptionUsd: item.exemptionUsd,
      bmTariff: item.bmTariff,
      estimasiBm: item.estimasiBm
    });
  }

  docOrder.sort(function (a, b) {
    if (b.dateStr !== a.dateStr) return (b.dateStr || '').localeCompare(a.dateStr || '');
    return b.totalBayar - a.totalBayar;
  });

  var cdCount = 0;
  var pibkCount = 0;
  var totalBayar = 0;
  var totalCustoms = 0;
  var totalEstBm = 0;
  var totalItems = 0;
  var paxMap = Object.create(null);

  for (var d = 0; d < docOrder.length; d++) {
    var cur = docOrder[d];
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

  tdApiLogAudit_(
    username,
    'SEARCH',
    'q="' + qRaw + '" mode=' + fieldMode + ' jenis=' + jenisFilter + ' year=' + yearFilter,
    totalMatchedDocs
  );

  return {
    ok: true,
    query: qRaw,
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

// ---------------------------------------------------------------------------
// Action: commodity (Fast Pure-V8 Single-Pass + CacheService + 5-Page Chunks)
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
  var chunkSize = pageSize * TD_API_CONFIG.CHUNK_PAGES; // 100 baris (5 halaman sekaligus)
  var profChunkIdx = Math.floor((profPage - 1) / TD_API_CONFIG.CHUNK_PAGES);
  var itemChunkIdx = Math.floor((itemPage - 1) / TD_API_CONFIG.CHUNK_PAGES);

  var cache = CacheService.getScriptCache();
  var cacheVer = tdApiGetCacheVer_();
  var cacheKey = 'td_c_' + cacheVer + '_' + tdApiSha256Hex_(
    [preset, from, to, jenisFilter, searchQ, profMode, profChunkIdx, itemSort, itemChunkIdx, pageSize].join('|')
  ).slice(0, 24);

  if (!req.force) {
    var cached = cache.get(cacheKey);
    if (cached) {
      try {
        var parsedCache = JSON.parse(cached);
        parsedCache.profPage = profPage;
        parsedCache.itemPage = itemPage;
        parsedCache.fromCache = true;
        if (req.logAudit !== false) {
          tdApiLogAudit_(username, 'COMMODITY_VIEW', 'cached ' + (parsedCache.resolvedFrom || '*') + '..' + (parsedCache.resolvedTo || '*') + ' jenis=' + jenisFilter, parsedCache.filteredCount || 0);
        }
        return parsedCache;
      } catch (_) {}
    }
  }

  // Ambil minDate/maxDate dari meta cache bila preset aktif (hemat 1 full scan!)
  var meta = tdApiHandleMeta_({ force: Boolean(req.force) });
  var totalDatasetItems = meta.totalItems || 0;
  var minDate = meta.minDate || '';
  var maxDate = meta.maxDate || '';

  if (preset) {
    var effMin = minDate || '2020-09-01';
    var effMax = maxDate || '2026-12-31';
    from = effMin;
    to = effMax;
    if (preset === '30d') from = tdApiShiftDateIso_(effMax, -29);
    else if (preset === '90d') from = tdApiShiftDateIso_(effMax, -89);
    else if (preset === '2026') { from = '2026-01-01'; to = effMax; }
    else if (preset === '2025') { from = '2025-01-01'; to = '2025-12-31'; }
  }

  var sheet = tdApiGetCommoditySheet_();
  var lastRow = sheet.getLastRow();
  var values = (lastRow >= 2) ? sheet.getRange(2, 1, lastRow - 1, 23).getValues() : [];

  var filtered = [];
  var uniqueDocSet = Object.create(null);
  var hsMap = Object.create(null);
  var portMap = Object.create(null);
  var idDocMap = Object.create(null);
  var totalValue = 0;
  var valueCount = 0;
  var highestItem = null;

  for (var k = 0; k < values.length; k++) {
    var r = values[k];
    var jenis = r[0] ? String(r[0]).trim().toUpperCase() : '';
    if (jenisFilter !== 'ALL' && jenis !== jenisFilter) continue;

    var dStr = tdApiCellDate_(r[2]);
    if (from && (!dStr || dStr < from)) continue;
    if (to && (!dStr || dStr > to)) continue;

    if (searchQ) {
      var blob = (
        jenis + ' ' + (r[1] || '') + ' ' + (r[4] || '') + ' ' +
        (r[5] || '') + ' ' + (r[7] || '') + ' ' +
        (r[9] || '') + ' ' + (r[10] || '') + ' ' +
        (r[15] || '') + ' ' + (r[16] || '')
      ).toLowerCase();
      if (blob.indexOf(searchQ) === -1) continue;
    }

    var it = tdApiNormalizeRow_(r, jenis, dStr);
    if (!it) continue;
    filtered.push(it);

    var docSig = it.jenis + '|' + it.noDok;
    uniqueDocSet[docSig] = 1;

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

  // Profiling chunk (100 baris = 5 halaman)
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

  var profChunkStart = profChunkIdx * chunkSize;
  var profChunkRows = profSorted.slice(profChunkStart, profChunkStart + chunkSize).map(function (it) {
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

  // Item breakdown chunk (100 baris = 5 halaman)
  var itemSorted = filtered.slice().sort(function (a, b) {
    if (itemSort === 'date') {
      if (b.dateStr !== a.dateStr) return b.dateStr > a.dateStr ? 1 : -1;
      return b.customsValue - a.customsValue;
    }
    if (itemSort === 'bm') return (b.estimasiBm - a.estimasiBm) || (b.customsValue - a.customsValue);
    return b.customsValue - a.customsValue;
  });

  var itemChunkStart = itemChunkIdx * chunkSize;
  var itemChunkRows = itemSorted.slice(itemChunkStart, itemChunkStart + chunkSize).map(function (it) {
    return {
      dateStr: it.dateStr,
      jenis: it.jenis,
      noDok: it.noDok,
      hsCode: it.hsCode,
      desc: it.desc,
      customsValue: it.customsValue,
      exemptionUsd: it.exemptionUsd,
      bmTariff: it.bmTariff,
      estimasiBm: it.estimasiBm
    };
  });

  var payload = {
    ok: true,
    datasetTotalItems: totalDatasetItems || values.length,
    resolvedFrom: from,
    resolvedTo: to,
    minDate: minDate,
    maxDate: maxDate,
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
    pageSize: pageSize,
    chunkPages: TD_API_CONFIG.CHUNK_PAGES,
    profPage: profPage,
    profChunkStart: profChunkStart,
    profTotal: profSorted.length,
    profRows: profChunkRows,
    itemPage: itemPage,
    itemChunkStart: itemChunkStart,
    itemTotal: itemSorted.length,
    itemRows: itemChunkRows
  };

  try {
    var serialized = JSON.stringify(payload);
    if (serialized.length < 95000) {
      cache.put(cacheKey, serialized, TD_API_CONFIG.CACHE_TTL_SEC);
    }
  } catch (_) {}

  if (req.logAudit !== false) {
    tdApiLogAudit_(
      username,
      'COMMODITY_VIEW',
      'range=' + (from || '*') + '..' + (to || '*') + ' jenis=' + jenisFilter + (searchQ ? ' q="' + searchQ + '"' : ''),
      filtered.length
    );
  }

  return payload;
}

// ---------------------------------------------------------------------------
// Action: commodity_export (Explicit Export Logged to AUDIT_LOG)
// ---------------------------------------------------------------------------

function tdApiHandleCommodityExport_(req, username) {
  var from = String(req.dateFrom || '').trim();
  var to = String(req.dateTo || '').trim();
  var jenisFilter = String(req.jenis || 'ALL').toUpperCase();
  var searchQ = String(req.search || '').trim().toLowerCase();
  var fmt = String(req.format || 'xlsx').toLowerCase();

  var sheet = tdApiGetCommoditySheet_();
  var lastRow = sheet.getLastRow();
  var values = (lastRow >= 2) ? sheet.getRange(2, 1, lastRow - 1, 23).getValues() : [];
  var out = [];
  var totalMatched = 0;

  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    var jenis = r[0] ? String(r[0]).trim().toUpperCase() : '';
    if (jenisFilter !== 'ALL' && jenis !== jenisFilter) continue;

    var dStr = tdApiCellDate_(r[2]);
    if (from && (!dStr || dStr < from)) continue;
    if (to && (!dStr || dStr > to)) continue;

    if (searchQ) {
      var blob = (
        jenis + ' ' + (r[1] || '') + ' ' + (r[4] || '') + ' ' +
        (r[5] || '') + ' ' + (r[7] || '') + ' ' +
        (r[9] || '') + ' ' + (r[10] || '') + ' ' +
        (r[15] || '') + ' ' + (r[16] || '')
      ).toLowerCase();
      if (blob.indexOf(searchQ) === -1) continue;
    }

    var it = tdApiNormalizeRow_(r, jenis, dStr);
    if (!it) continue;
    totalMatched++;

    if (out.length < TD_API_CONFIG.MAX_EXPORT_ROWS) {
      out.push({
        'Jenis Dokumen': it.jenis,
        'No Dokumen': it.noDok,
        'Tanggal': it.dateStr,
        'Lokasi': it.lokasi,
        'Nama': it.passengerName,
        'Identitas': it.passport,
        'Kebangsaan': it.nationality,
        'No Flight': it.flight,
        'Pelabuhan Asal': it.originPort,
        'Kode Asal': it.originCode,
        'Status Akhir': it.status,
        'No BPPM': it.bppm,
        'HS Code': it.hsCode,
        'Uraian Barang': it.desc,
        'Qty': it.qty,
        'Satuan': it.unit,
        'Nilai Pabean (IDR)': it.customsValue,
        'Pembebasan (USD)': it.exemptionUsd,
        'BM Tarif (%)': it.bmTariff,
        'Estimasi BM (IDR)': it.estimasiBm
      });
    }
  }

  tdApiLogAudit_(
    username,
    'COMMODITY_EXPORT_' + fmt.toUpperCase(),
    'range=' + (from || '*') + '..' + (to || '*') + ' jenis=' + jenisFilter + (searchQ ? ' q="' + searchQ + '"' : ''),
    out.length
  );

  return {
    ok: true,
    totalMatched: totalMatched,
    truncated: totalMatched > TD_API_CONFIG.MAX_EXPORT_ROWS,
    rows: out
  };
}
