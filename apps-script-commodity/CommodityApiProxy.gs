/**
 * TermiDash Commodity — CommodityApiProxy.gs
 * ---------------------------------------------------------------------------
 * Private Backend API Proxy untuk halaman "Commodity" & "Cari Penumpang".
 *
 * Keamanan:
 *   1. Spreadsheet "TermiDash Commodity Live Database" cukup diatur ke
 *      RESTRICTED (Private — hanya pemilik/admin). Tidak perlu link publik!
 *   2. Web App di-deploy sebagai "Execute as: Me" & "Who has access: Anyone".
 *   3. Kredensial login & secret penandatangan token disimpan HANYA di
 *      PropertiesService (Script Properties) — tidak pernah ada di GitHub
 *      atau kode browser.
 *   4. Login via POST (Content-Type: text/plain agar bebas CORS preflight)
 *      menghasilkan token sesi HMAC-SHA256 berumur 8 jam.
 *   5. Pencarian penumpang & agregasi komoditas dijalankan di server Google
 *      sehingga browser TIDAK pernah mengunduh 70.000+ baris PII sekaligus.
 *   6. Setiap login, pencarian, view komoditas, dan ekspor dicatat ke tab
 *      privat "AUDIT_LOG".
 */

var TD_API_CONFIG = {
  SHEET_NAME: 'COMMODITY',
  AUDIT_SHEET_NAME: 'AUDIT_LOG',
  TIMEZONE: 'Asia/Jakarta',
  TOKEN_TTL_SEC: 8 * 3600,       // Sesi berlaku 8 jam (1 shift kerja)
  META_CACHE_SEC: 600,           // Cache metadata (tahun & total baris) 10 menit
  RATE_LIMIT_MAX_FAILS: 12,      // Maks gagal login berturut-turut per 15 menit
  RATE_LIMIT_WINDOW_SEC: 900,
  MAX_SEARCH_DOCS: 500,          // Batas dokumen per query Cari Penumpang
  MAX_EXPORT_ROWS: 15000,        // Batas baris per unduhan Excel/CSV
  DEFAULT_PAGE_SIZE: 20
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

  // Reset rate limit counter jika ada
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

/** Bersihkan cache metadata setelah sync harian selesai. */
function tdApiInvalidateMetaCache_() {
  try {
    CacheService.getScriptCache().remove('td_api_meta_v1');
  } catch (_) {}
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
  ui.alert(msg + '\n\nLangkah berikutnya: klik Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone).');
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

    // Semua action selain login WAJIB membawa token HMAC-SHA256 yang valid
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
  return tdApiBytesToHex_(bytes);
}

function tdApiBytesToHex_(bytes) {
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

  return {
    ok: true,
    token: signed.token,
    username: expectedUser,
    expiresAt: signed.expiresAt
  };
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
    var ts = Utilities.formatDate(new Date(), TD_API_CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
    sheet.appendRow([ts, String(user || '-'), String(action || '-'), String(detail || '-').slice(0, 200), Number(resultCount || 0)]);
  } catch (_) {
    // Jangan gagalkan respons API jika audit log gagal ditulis
  }
}

// ---------------------------------------------------------------------------
// Sheet Reader & Pure Row Normalizer
// ---------------------------------------------------------------------------

function tdApiGetSpreadsheet_() {
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  if (typeof TDC_CONFIG !== 'undefined' && TDC_CONFIG.LIVE_SPREADSHEET_ID) {
    return SpreadsheetApp.openById(TDC_CONFIG.LIVE_SPREADSHEET_ID);
  }
  throw new Error('Spreadsheet Commodity tidak ditemukan.');
}

function tdApiCellStr_(v, fallback) {
  var def = (fallback === undefined) ? '-' : fallback;
  if (v === null || v === undefined || v === '') return def;
  var s = String(v).trim();
  return s ? s : def;
}

function tdApiCellDate_(v) {
  if (!v) return '';
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime())) {
    return Utilities.formatDate(v, TD_API_CONFIG.TIMEZONE, 'yyyy-MM-dd');
  }
  var s = String(v).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function tdApiCellNum_(v) {
  if (typeof v === 'number') return isNaN(v) ? 0 : v;
  if (v === null || v === undefined || v === '') return 0;
  var s = String(v).replace(/[^\d.,-]/g, '').trim();
  if (!s) return 0;
  // Tangani angka desimal standar maupun pemisah ribuan
  if (/^\-?\d+\.\d+$/.test(s)) return Number(s) || 0;
  if (/^\-?\d+,\d{1,2}$/.test(s)) return Number(s.replace(',', '.')) || 0;
  return Number(s.replace(/[.,]/g, '')) || 0;
}

function tdApiCellFloat_(v) {
  if (typeof v === 'number') return isNaN(v) ? 0 : v;
  if (v === null || v === undefined || v === '') return 0;
  return Number(String(v).replace(',', '.').trim()) || 0;
}

function tdApiLoadAllRows_() {
  var ss = tdApiGetSpreadsheet_();
  var sheet = ss.getSheetByName(TD_API_CONFIG.SHEET_NAME);
  if (!sheet) throw new Error('Tab "' + TD_API_CONFIG.SHEET_NAME + '" tidak ditemukan.');
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, 23).getValues();
  return values;
}

function tdApiNormalizeRow_(r) {
  var jenis = tdApiCellStr_(r[0], '').toUpperCase();
  var noDok = tdApiCellStr_(r[1], '-');
  if (!jenis && noDok === '-') return null;

  var dateStr = tdApiCellDate_(r[2]);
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

  var routeParts = [];
  if (airline && airline !== '-') routeParts.push(airline);
  if (flight && flight !== '-') routeParts.push(flight);
  var route = (routeParts.length ? routeParts.join(' ') : '-') + ' (' + originCode + ')';
  var estimasiBm = Math.round(Math.max(0, customsValue) * (bmTariff / 100));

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
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
}

// ---------------------------------------------------------------------------
// Action: meta
// ---------------------------------------------------------------------------

function tdApiHandleMeta_(req) {
  var cache = CacheService.getScriptCache();
  if (!req.force) {
    var cached = cache.get('td_api_meta_v1');
    if (cached) {
      try { return JSON.parse(cached); } catch (_) {}
    }
  }

  var values = tdApiLoadAllRows_();
  var docSet = {};
  var yearSet = {};
  var minDate = '';
  var maxDate = '';
  var totalItems = 0;

  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    var jenis = tdApiCellStr_(r[0], '').toUpperCase();
    var noDok = tdApiCellStr_(r[1], '-');
    if (!jenis && noDok === '-') continue;
    totalItems++;
    var d = tdApiCellDate_(r[2]);
    docSet[jenis + '|' + noDok + '|' + d] = true;
    if (d && d >= '2020-01-01' && d <= '2030-12-31') {
      if (!minDate || d < minDate) minDate = d;
      if (!maxDate || d > maxDate) maxDate = d;
      yearSet[d.slice(0, 4)] = true;
    }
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
    cache.put('td_api_meta_v1', JSON.stringify(result), TD_API_CONFIG.META_CACHE_SEC);
  } catch (_) {}

  return result;
}

// ---------------------------------------------------------------------------
// Action: search (Server-Side Cari Penumpang)
// ---------------------------------------------------------------------------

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

  var values = tdApiLoadAllRows_();
  var docMap = {};
  var docOrder = [];

  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    var jenis = tdApiCellStr_(r[0], '').toUpperCase();
    if (jenisFilter !== 'ALL' && jenis !== jenisFilter) continue;

    var dateStr = tdApiCellDate_(r[2]);
    if (yearFilter !== 'ALL' && dateStr.slice(0, 4) !== yearFilter) continue;

    var nama = tdApiCellStr_(r[4], '-');
    var identitas = tdApiCellStr_(r[5], '-');
    var noDok = tdApiCellStr_(r[1], '-');
    var bppm = tdApiCellStr_(r[14], '-');

    var target = '';
    if (fieldMode === 'passport') {
      target = identitas.toLowerCase();
    } else if (fieldMode === 'name') {
      target = nama.toLowerCase();
    } else {
      target = (identitas + ' ' + nama + ' ' + noDok + ' ' + bppm).toLowerCase();
    }

    var matched = true;
    for (var t = 0; t < tokens.length; t++) {
      if (target.indexOf(tokens[t]) === -1) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    var item = tdApiNormalizeRow_(r);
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

  // Ringkasan agregat seluruh dokumen yang cocok
  var cdCount = 0;
  var pibkCount = 0;
  var totalBayar = 0;
  var totalCustoms = 0;
  var totalEstBm = 0;
  var totalItems = 0;
  var paxMap = {};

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
// Action: commodity (Server-Side Filtered Aggregation & Pagination)
// ---------------------------------------------------------------------------

function tdApiHandleCommodity_(req, username) {
  var values = tdApiLoadAllRows_();
  var totalDatasetItems = 0;
  var minDate = '';
  var maxDate = '';

  // Pass 1: cari minDate/maxDate valid agar preset (30d/90d/2026/2025/all) konsisten
  for (var i = 0; i < values.length; i++) {
    var j0 = tdApiCellStr_(values[i][0], '').toUpperCase();
    var nd0 = tdApiCellStr_(values[i][1], '-');
    if (!j0 && nd0 === '-') continue;
    totalDatasetItems++;
    var dt0 = tdApiCellDate_(values[i][2]);
    if (dt0 && dt0 >= '2020-01-01' && dt0 <= '2030-12-31') {
      if (!minDate || dt0 < minDate) minDate = dt0;
      if (!maxDate || dt0 > maxDate) maxDate = dt0;
    }
  }

  var preset = String(req.preset || '').trim();
  var from = String(req.dateFrom || '').trim();
  var to = String(req.dateTo || '').trim();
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

  var jenisFilter = String(req.jenis || 'ALL').toUpperCase();
  var searchQ = String(req.search || '').trim().toLowerCase();
  var profMode = String(req.profMode || 'jastip');
  var itemSort = String(req.itemSort || 'value');
  var pageSize = Math.max(5, Math.min(50, Number(req.pageSize) || TD_API_CONFIG.DEFAULT_PAGE_SIZE));
  var profPage = Math.max(1, Number(req.profPage) || 1);
  var itemPage = Math.max(1, Number(req.itemPage) || 1);

  var filtered = [];
  var uniqueDocSet = {};
  var hsMap = {};
  var portMap = {};
  var idDocMap = {};
  var totalValue = 0;
  var valueCount = 0;
  var highestItem = null;

  for (var k = 0; k < values.length; k++) {
    var r = values[k];
    var jenis = tdApiCellStr_(r[0], '').toUpperCase();
    if (jenisFilter !== 'ALL' && jenis !== jenisFilter) continue;

    var dStr = tdApiCellDate_(r[2]);
    if (from && (!dStr || dStr < from)) continue;
    if (to && (!dStr || dStr > to)) continue;

    if (searchQ) {
      var blob = (
        jenis + ' ' + tdApiCellStr_(r[1], '') + ' ' + tdApiCellStr_(r[4], '') + ' ' +
        tdApiCellStr_(r[5], '') + ' ' + tdApiCellStr_(r[7], '') + ' ' +
        tdApiCellStr_(r[9], '') + ' ' + tdApiCellStr_(r[10], '') + ' ' +
        tdApiCellStr_(r[15], '') + ' ' + tdApiCellStr_(r[16], '')
      ).toLowerCase();
      if (blob.indexOf(searchQ) === -1) continue;
    }

    var it = tdApiNormalizeRow_(r);
    if (!it) continue;
    filtered.push(it);

    var docSig = it.jenis + '|' + it.noDok;
    uniqueDocSet[docSig] = true;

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
      if (!idDocMap[it.passport]) idDocMap[it.passport] = {};
      idDocMap[it.passport][docSig] = true;
    }

    if (it.customsValue > 0) {
      totalValue += it.customsValue;
      valueCount++;
    }
    if (!highestItem || it.customsValue > highestItem.customsValue) {
      highestItem = it;
    }
  }

  // Hitung frekuensi kedatangan per paspor
  var freqByPassport = {};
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

  // Profiling slice
  var profSorted = filtered.slice().sort(function (a, b) {
    var fa = freqByPassport[a.passport] || 1;
    var fb = freqByPassport[b.passport] || 1;
    if (profMode === 'jastip') {
      if (fb !== fa) return fb - fa;
      if (b.qty !== a.qty) return b.qty - a.qty;
      return (b.dateStr || '').localeCompare(a.dateStr || '');
    }
    if (profMode === 'qty') return (b.qty - a.qty) || (b.customsValue - a.customsValue);
    return (b.dateStr || '').localeCompare(a.dateStr || '');
  });

  var profTotalPages = Math.max(1, Math.ceil(profSorted.length / pageSize));
  if (profPage > profTotalPages) profPage = profTotalPages;
  var profStart = (profPage - 1) * pageSize;
  var profRows = profSorted.slice(profStart, profStart + pageSize).map(function (it) {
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

  // Item breakdown slice
  var itemSorted = filtered.slice().sort(function (a, b) {
    if (itemSort === 'date') return (b.dateStr || '').localeCompare(a.dateStr || '') || (b.customsValue - a.customsValue);
    if (itemSort === 'bm') return (b.estimasiBm - a.estimasiBm) || (b.customsValue - a.customsValue);
    return b.customsValue - a.customsValue;
  });

  var itemTotalPages = Math.max(1, Math.ceil(itemSorted.length / pageSize));
  if (itemPage > itemTotalPages) itemPage = itemTotalPages;
  var itemStart = (itemPage - 1) * pageSize;
  var itemRows = itemSorted.slice(itemStart, itemStart + pageSize).map(function (it) {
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

  if (req.logAudit !== false) {
    tdApiLogAudit_(
      username,
      'COMMODITY_VIEW',
      'range=' + (from || '*') + '..' + (to || '*') + ' jenis=' + jenisFilter + (searchQ ? ' q="' + searchQ + '"' : ''),
      filtered.length
    );
  }

  return {
    ok: true,
    datasetTotalItems: totalDatasetItems,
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
    profPage: profPage,
    profTotal: profSorted.length,
    profRows: profRows,
    itemPage: itemPage,
    itemTotal: itemSorted.length,
    itemRows: itemRows
  };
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

  var values = tdApiLoadAllRows_();
  var out = [];
  var totalMatched = 0;

  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    var jenis = tdApiCellStr_(r[0], '').toUpperCase();
    if (jenisFilter !== 'ALL' && jenis !== jenisFilter) continue;

    var dStr = tdApiCellDate_(r[2]);
    if (from && (!dStr || dStr < from)) continue;
    if (to && (!dStr || dStr > to)) continue;

    if (searchQ) {
      var blob = (
        jenis + ' ' + tdApiCellStr_(r[1], '') + ' ' + tdApiCellStr_(r[4], '') + ' ' +
        tdApiCellStr_(r[5], '') + ' ' + tdApiCellStr_(r[7], '') + ' ' +
        tdApiCellStr_(r[9], '') + ' ' + tdApiCellStr_(r[10], '') + ' ' +
        tdApiCellStr_(r[15], '') + ' ' + tdApiCellStr_(r[16], '')
      ).toLowerCase();
      if (blob.indexOf(searchQ) === -1) continue;
    }

    var it = tdApiNormalizeRow_(r);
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
