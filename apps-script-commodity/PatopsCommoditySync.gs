/**
 * TermiDash Commodity — PatopsCommoditySync.gs
 * ---------------------------------------------------------------------------
 * Cron job harian Google Apps Script untuk TermiDash Commodity Live Database:
 *   - Berjalan otomatis setiap hari pukul 09:00 WIB (Asia/Jakarta).
 *   - Login SSO PATOPS langsung via UrlFetchApp (pure HTTP, tanpa Selenium).
 *   - Kredensial PATOPS disimpan aman di Script Properties (BUKAN di kode).
 *   - Menarik data CD & PIBK secara rolling H-3 s.d. H-1 (ditambah catch-up
 *     jika ada hari terlewat), MENGABAIKAN hari H yang belum final.
 *     Rolling 3 hari memastikan perubahan Status Akhir (SPPB) dan No BPPM
 *     yang baru terbit di H+1/H+2 ikut ter-update.
 *   - Idempoten: menghapus baris lama dokumen terkait lalu menyisipkan versi
 *     terbaru di bagian atas sheet (terurut tanggal terbaru di atas), menjaga
 *     format teks '@' pada kolom B, F, O, P.
 *   - Mencatat setiap eksekusi ke tab "SYNC_LOG" + kirim email jika error.
 */

var TDC_CONFIG = {
  LIVE_SPREADSHEET_ID: '1GeGoi9fRN2q2tYO6aU0V-ZfAbDBU00wLdTWgjO9ks-c',
  LIVE_SHEET_NAME: 'COMMODITY',
  LOG_SHEET_NAME: 'SYNC_LOG',

  SSO_URL: 'https://patops.bcsoetta.org/static/sso/api.php',
  API_BASE: 'https://api-patops.bcsoetta.org',
  API_INCLUDE: 'details,pelabuhan_asal,pelabuhan_tujuan',

  TIMEZONE: 'Asia/Jakarta',
  DAILY_HOUR_WIB: 9,
  HOURLY_INTERVAL_HOURS: 2, // Interval cron otomatis setiap 2 jam
  HOURLY_LOOKBACK_DAYS: 2,  // Rolling H-2 s.d. Hari Ini (termasuk Hari H)
  LOOKBACK_DAYS: 3,         // Rolling H-3 s.d. H-1 untuk mode harian 09:00 WIB
  MAX_CATCHUP_DAYS: 14,     // Batas catch-up otomatis bila trigger sempat terlewat
  PAGE_SIZE: 100,
  MAX_PAGES_PER_ENDPOINT: 15,
  DELAY_MS: 600,            // Jeda halus antar halaman agar aman dari firewall PATOPS
  MAX_RETRIES: 3,
  CHUNK_SIZE: 25000,

  NOTIFY_ON_ERROR: true
};

// ---------------------------------------------------------------------------
// Entry points (Trigger & Manual)
// ---------------------------------------------------------------------------

/**
 * FUNGSI CRON OTOMATIS SETIAP 2 JAM (12x/hari).
 * Menarik CD & PIBK rolling H-2 s.d. HARI INI (termasuk Hari H) secara idempoten.
 * Jika tidak ada dokumen baru / perubahan status sejak 2 jam lalu, otomatis skip
 * tulis ulang sheet & rebuild Fast Index agar hemat kuota.
 */
function syncPatopsEvery2Hours() {
  var todayIso = tdcTodayWibIso_();
  var defaultStart = tdcShiftIso_(todayIso, -TDC_CONFIG.HOURLY_LOOKBACK_DAYS);

  return tdcRunSync_({
    mode: 'AUTO_2H',
    startIso: defaultStart,
    endIso: todayIso,
    allowCatchup: true,
    skipIfUnchanged: true,
    maxPages: TDC_CONFIG.MAX_PAGES_PER_ENDPOINT
  });
}

/**
 * FUNGSI CRON HARIAN (dipanggil otomatis setiap hari ~09:00 WIB).
 * Menarik CD & PIBK untuk rentang rolling H-3 s.d. H-1 (abaikan hari H).
 */
function syncPatopsDaily() {
  var todayIso = tdcTodayWibIso_();
  var hMinus1 = tdcShiftIso_(todayIso, -1);
  var defaultStart = tdcShiftIso_(todayIso, -TDC_CONFIG.LOOKBACK_DAYS);

  return tdcRunSync_({
    mode: 'AUTO_DAILY',
    startIso: defaultStart,
    endIso: hMinus1,
    allowCatchup: true,
    skipIfUnchanged: false,
    maxPages: TDC_CONFIG.MAX_PAGES_PER_ENDPOINT
  });
}

/**
 * Sync manual untuk rentang tanggal inklusif ('YYYY-MM-DD' s.d. 'YYYY-MM-DD').
 * Contoh: syncPatopsDateRange('2026-12-01', '2026-12-21')
 */
function syncPatopsDateRange(startIso, endIso, maxPagesOpt) {
  var s = String(startIso || '').trim();
  var e = String(endIso || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !/^\d{4}-\d{2}-\d{2}$/.test(e)) {
    throw new Error('Format tanggal harus YYYY-MM-DD, contoh: 2026-12-15');
  }
  if (s > e) throw new Error('Tanggal mulai tidak boleh lebih besar dari tanggal akhir.');
  return tdcRunSync_({
    mode: 'MANUAL_RANGE',
    startIso: s,
    endIso: e,
    allowCatchup: false,
    skipIfUnchanged: false,
    maxPages: Number(maxPagesOpt) > 0 ? Number(maxPagesOpt) : 80
  });
}

/**
 * Tes koneksi & login PATOPS langsung dari Google Apps Script (1 klik).
 */
function testPatopsConnection() {
  var client = new TdcPatopsClient_();
  var cd = client.getJson(TDC_CONFIG.API_BASE + '/cd?q=&page=1&number=1&include=' + TDC_CONFIG.API_INCLUDE);
  Utilities.sleep(TDC_CONFIG.DELAY_MS);
  var pibk = client.getJson(TDC_CONFIG.API_BASE + '/pibk?q=&page=1&number=1&include=' + TDC_CONFIG.API_INCLUDE);

  var cdPg = (cd.meta || {}).pagination || {};
  var pibkPg = (pibk.meta || {}).pagination || {};
  var cdLatest = (cd.data && cd.data[0]) ? cd.data[0].tgl_dok : '-';
  var pibkLatest = (pibk.data && pibk.data[0]) ? pibk.data[0].tgl_dok : '-';

  var msg = 'Koneksi & Login PATOPS BERHASIL!\n\n' +
    'CD: ' + tdcFmtInt_(cdPg.total || 0) + ' dokumen (terbaru: ' + cdLatest + ')\n' +
    'PIBK: ' + tdcFmtInt_(pibkPg.total || 0) + ' dokumen (terbaru: ' + pibkLatest + ')';
  Logger.log(msg);
  tdcTryAlert_(msg);
  return msg;
}

/**
 * Simpan kredensial PATOPS secara aman ke Script Properties.
 * Dapat dipanggil sekali dari editor atau lewat menu Google Sheets.
 */
function setPatopsCredentials(username, password) {
  var u = String(username || '').trim();
  var p = String(password || '').trim();
  if (!u || !p) throw new Error('Username dan password PATOPS wajib diisi.');
  var props = PropertiesService.getScriptProperties();
  props.setProperties({
    PATOPS_USERNAME: u,
    PATOPS_PASSWORD: p
  });
  Logger.log('Kredensial PATOPS tersimpan di Script Properties untuk user: ' + u);
}

// ---------------------------------------------------------------------------
// Trigger & Menu management
// ---------------------------------------------------------------------------

/**
 * JALANKAN SEKALI untuk memasang cron otomatis setiap 2 jam (termasuk Hari H).
 * Otomatis menghapus trigger harian lama agar tidak bertumpuk.
 */
function installCommodity2HourTrigger() {
  removeCommodityTriggers();
  ScriptApp.newTrigger('syncPatopsEvery2Hours')
    .timeBased()
    .everyHours(TDC_CONFIG.HOURLY_INTERVAL_HOURS)
    .create();

  var msg = 'Trigger otomatis syncPatopsEvery2Hours berhasil dipasang (berjalan setiap ' +
    TDC_CONFIG.HOURLY_INTERVAL_HOURS + ' jam, rolling H-2 s.d. Hari Ini + auto-update Fast Index).';
  Logger.log(msg);
  tdcTryAlert_(msg);
}

/**
 * JALANKAN SEKALI untuk memasang cron harian pukul 09:00 WIB (Asia/Jakarta).
 */
function installCommodityDailyTrigger() {
  removeCommodityTriggers();
  ScriptApp.newTrigger('syncPatopsDaily')
    .timeBased()
    .atHour(TDC_CONFIG.DAILY_HOUR_WIB)
    .nearMinute(0)
    .everyDays(1)
    .inTimezone(TDC_CONFIG.TIMEZONE)
    .create();

  var msg = 'Trigger harian syncPatopsDaily berhasil dipasang (setiap hari ~09:00 WIB / Asia/Jakarta).';
  Logger.log(msg);
  tdcTryAlert_(msg);
}

/** Hapus semua trigger sync Commodity (baik harian maupun setiap 2 jam). */
function removeCommodityTriggers() {
  var triggers = ScriptApp.getProjectTriggers();
  var removed = 0;
  for (var i = 0; i < triggers.length; i++) {
    var fn = triggers[i].getHandlerFunction();
    if (fn === 'syncPatopsDaily' || fn === 'syncPatopsEvery2Hours') {
      ScriptApp.deleteTrigger(triggers[i]);
      removed++;
    }
  }
  Logger.log('Trigger sync Commodity dihapus: ' + removed);
  return removed;
}

/** Menu tambahan di toolbar Google Sheets "TermiDash Commodity Live Database". */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('TermiDash Commodity')
    .addItem('Sync Cepat Sekarang (H-2 s.d. Hari Ini)', 'menuSync2Hours_')
    .addItem('Sync Harian (H-3 s.d. H-1) Sekarang', 'menuSyncDaily_')
    .addItem('Sync Rentang Tanggal...', 'menuSyncRange_')
    .addItem('Isi Petugas Penetapan (Backfill PATOPS)...', 'menuBackfillOfficers_')
    .addItem('Hentikan Backfill Petugas', 'menuCancelBackfillOfficers_')
    .addItem('Tes Koneksi PATOPS', 'testPatopsConnection')
    .addSeparator()
    .addItem('Atur Login PATOPS...', 'menuSetCredentials_')
    .addItem('Pasang Cron Otomatis (Setiap 2 Jam)', 'installCommodity2HourTrigger')
    .addItem('Pasang Cron Harian (09:00 WIB)', 'installCommodityDailyTrigger')
    .addItem('Hapus Semua Cron Sync', 'menuRemoveTriggers_')
    .addSeparator()
    .addItem('Atur Login Web API (Commodity & Cari Penumpang)...', 'menuSetApiCredentials_')
    .addItem('Bangun Index Cepat API Sekarang', 'menuRebuildFastIndex_')
    .addItem('Flush Audit Log ke Sheet', 'menuFlushAuditLogs_')
    .addItem('Putus Semua Sesi Web API', 'menuRevokeApiSessions_')
    .addToUi();
}

function menuSync2Hours_() {
  tdcTryAlert_(syncPatopsEvery2Hours());
}

function menuSyncDaily_() {
  tdcTryAlert_(syncPatopsDaily());
}

function menuSyncRange_() {
  var ui = SpreadsheetApp.getUi();
  var h1 = tdcShiftIso_(tdcTodayWibIso_(), -1);
  var h7 = tdcShiftIso_(tdcTodayWibIso_(), -7);
  var r1 = ui.prompt('Sync Rentang Tanggal (1/2)', 'Tanggal MULAI (YYYY-MM-DD), mis. ' + h7 + ':', ui.ButtonSet.OK_CANCEL);
  if (r1.getSelectedButton() !== ui.Button.OK) return;
  var r2 = ui.prompt('Sync Rentang Tanggal (2/2)', 'Tanggal AKHIR (YYYY-MM-DD), mis. ' + h1 + ':', ui.ButtonSet.OK_CANCEL);
  if (r2.getSelectedButton() !== ui.Button.OK) return;
  tdcTryAlert_(syncPatopsDateRange(r1.getResponseText().trim(), r2.getResponseText().trim()));
}

function menuBackfillOfficers_() {
  var ui = SpreadsheetApp.getUi();
  var today = tdcTodayWibIso_();
  var d30 = tdcShiftIso_(today, -29);
  var r1 = ui.prompt(
    'Backfill Petugas Penetapan PATOPS (1/2)',
    'Masukkan tanggal MULAI (YYYY-MM-DD), mis. 2026-01-01 atau ' + d30 + '.\n(Aman dari timeout 6 menit: otomatis lanjut per batch di background hingga selesai).\nKosongkan untuk ' + d30 + ':',
    ui.ButtonSet.OK_CANCEL
  );
  if (r1.getSelectedButton() !== ui.Button.OK) return;
  var s = r1.getResponseText().trim() || d30;
  var r2 = ui.prompt(
    'Backfill Petugas Penetapan PATOPS (2/2)',
    'Masukkan tanggal AKHIR (YYYY-MM-DD).\nKosongkan untuk hari ini (' + today + '):',
    ui.ButtonSet.OK_CANCEL
  );
  if (r2.getSelectedButton() !== ui.Button.OK) return;
  var e = r2.getResponseText().trim() || today;
  tdcTryAlert_(backfillPatopsOfficers(s, e));
}

function menuCancelBackfillOfficers_() {
  tdcTryAlert_(cancelBackfillOfficers());
}

function menuSetCredentials_() {
  var ui = SpreadsheetApp.getUi();
  var r1 = ui.prompt('Login PATOPS (1/2)', 'Masukkan Username PATOPS:', ui.ButtonSet.OK_CANCEL);
  if (r1.getSelectedButton() !== ui.Button.OK) return;
  var r2 = ui.prompt('Login PATOPS (2/2)', 'Masukkan Password PATOPS (disimpan aman di Script Properties):', ui.ButtonSet.OK_CANCEL);
  if (r2.getSelectedButton() !== ui.Button.OK) return;
  setPatopsCredentials(r1.getResponseText(), r2.getResponseText());
  tdcTryAlert_('Kredensial PATOPS tersimpan. Klik "Tes Koneksi PATOPS" untuk memverifikasi.');
}

function menuRemoveTriggers_() {
  tdcTryAlert_('Trigger dihapus: ' + removeCommodityTriggers());
}

// ---------------------------------------------------------------------------
// PATOPS HTTP Client (Pure UrlFetchApp SSO)
// ---------------------------------------------------------------------------

function TdcPatopsClient_() {
  var props = PropertiesService.getScriptProperties();
  this.username = props.getProperty('PATOPS_USERNAME') || '';
  this.password = props.getProperty('PATOPS_PASSWORD') || '';
  if (!this.username || !this.password) {
    throw new Error('Kredensial PATOPS belum diatur. Jalankan menu "TermiDash Commodity -> Atur Login PATOPS..." atau setPatopsCredentials(user, pass).');
  }
  this.token = null;
  this.login();
}

function tdcGetHeader_(headers, nameLower) {
  if (!headers) return '';
  for (var k in headers) {
    if (Object.prototype.hasOwnProperty.call(headers, k) && k.toLowerCase() === nameLower) {
      var v = headers[k];
      return Array.isArray(v) ? String(v[0] || '') : String(v || '');
    }
  }
  return '';
}

function tdcFetchWithRedirectsAndCookies_(url, opts, jar) {
  var curUrl = url;
  var curOpts = opts || {};
  for (var hop = 0; hop < 6; hop++) {
    var headers = {};
    if (curOpts.headers) {
      for (var hk in curOpts.headers) {
        if (Object.prototype.hasOwnProperty.call(curOpts.headers, hk)) headers[hk] = curOpts.headers[hk];
      }
    }
    var cookieStr = tdcCookieHeader_(jar);
    if (cookieStr) headers.Cookie = cookieStr;

    var fetchOpts = {
      method: curOpts.method || 'get',
      headers: headers,
      muteHttpExceptions: true,
      followRedirects: false
    };
    if (curOpts.contentType) fetchOpts.contentType = curOpts.contentType;
    if (curOpts.payload !== undefined) fetchOpts.payload = curOpts.payload;

    var resp = UrlFetchApp.fetch(curUrl, fetchOpts);
    var allHdrs = resp.getAllHeaders();
    tdcMergeSetCookies_(allHdrs, jar);

    var code = resp.getResponseCode();
    var loc = tdcGetHeader_(allHdrs, 'location');
    if (loc && (code === 301 || code === 302 || code === 303 || code === 307 || code === 308)) {
      if (loc.indexOf('http://') !== 0 && loc.indexOf('https://') !== 0) {
        var originMatch = curUrl.match(/^https?:\/\/[^\/]+/);
        loc = (originMatch ? originMatch[0] : '') + (loc.charAt(0) === '/' ? loc : '/' + loc);
      }
      curUrl = loc;
      if (code === 301 || code === 302 || code === 303) {
        curOpts = { method: 'get' };
      }
      continue;
    }
    return resp;
  }
  throw new Error('Terlalu banyak redirect pada ' + url);
}

TdcPatopsClient_.prototype.login = function () {
  var jar = {};
  var ts = Date.now();

  // Hop 1 (307 di patops.bcsoetta.org) mengeluarkan Set-Cookie: sso_token_5,
  // lalu redirect ke ssoserv.bcsoetta.org (Hop 2, 200) untuk attach session.
  // followRedirects: false wajib dipakai agar cookie Hop 1 tidak hilang di Apps Script.
  var r1 = tdcFetchWithRedirectsAndCookies_(
    TDC_CONFIG.SSO_URL + '?command=attach&callback=jQuery_' + ts + '&_=' + (ts + 1),
    { method: 'get' },
    jar
  );
  if (r1.getResponseCode() >= 400) {
    throw new Error('SSO attach gagal: HTTP ' + r1.getResponseCode());
  }
  if (!jar.sso_token_5) {
    throw new Error('SSO attach tidak menghasilkan cookie sso_token_5 (HTTP ' + r1.getResponseCode() + ').');
  }

  var boundary = '----TermiDashGasBoundary' + ts;
  var body =
    '--' + boundary + '\r\n' +
    'Content-Disposition: form-data; name="username"\r\n\r\n' + this.username + '\r\n' +
    '--' + boundary + '\r\n' +
    'Content-Disposition: form-data; name="password"\r\n\r\n' + this.password + '\r\n' +
    '--' + boundary + '--\r\n';

  var r2 = tdcFetchWithRedirectsAndCookies_(
    TDC_CONFIG.SSO_URL + '?command=login',
    {
      method: 'post',
      contentType: 'multipart/form-data; boundary=' + boundary,
      payload: body
    },
    jar
  );
  var r2Code = r2.getResponseCode();
  var r2Body = r2.getContentText('UTF-8');
  if (r2Code >= 400) {
    throw new Error('SSO login ditolak (HTTP ' + r2Code + '): ' + r2Body.slice(0, 200));
  }

  this.token = jar.sso_token_5;
  return this.token;
};

TdcPatopsClient_.prototype.getJson = function (url) {
  var lastErr = null;
  for (var attempt = 1; attempt <= TDC_CONFIG.MAX_RETRIES; attempt++) {
    try {
      var resp = UrlFetchApp.fetch(url, {
        method: 'get',
        headers: {
          Accept: 'application/json, text/plain, */*',
          Authorization: 'Bearer ' + this.token
        },
        muteHttpExceptions: true,
        followRedirects: true
      });
      var code = resp.getResponseCode();
      if (code >= 200 && code < 300) {
        return JSON.parse(resp.getContentText('UTF-8'));
      }
      if (code === 401 || code === 403) {
        Logger.log('[PATOPS] HTTP ' + code + ' -> refresh token SSO...');
        this.login();
        Utilities.sleep(1000);
        continue;
      }
      lastErr = new Error('HTTP ' + code + ' pada ' + url);
      if (code === 429 || code >= 500) {
        Utilities.sleep(2000 * attempt);
        continue;
      }
      throw lastErr;
    } catch (e) {
      lastErr = e;
      if (attempt < TDC_CONFIG.MAX_RETRIES) {
        Utilities.sleep(2000 * attempt);
      }
    }
  }
  throw lastErr;
};

/**
 * Tarik 1 halaman; jika gagal permanen (5xx/timeout), pecah jadi 50 -> 25 agar
 * tidak putus di tengah jalan.
 */
TdcPatopsClient_.prototype.fetchPageResilient = function (endpoint, page1Based, size, warnings) {
  var url = TDC_CONFIG.API_BASE + '/' + endpoint +
    '?q=&page=' + page1Based + '&number=' + size + '&include=' + TDC_CONFIG.API_INCLUDE;
  try {
    var payload = this.getJson(url);
    return payload.data || [];
  } catch (e) {
    if (size <= 25) {
      warnings.push(endpoint.toUpperCase() + ' page ' + page1Based + ' (size=' + size + ') dilewati: ' + e.message);
      return [];
    }
    var nextSize = (size === 100) ? 50 : 25;
    var factor = size / nextSize;
    var startSub = (page1Based - 1) * factor + 1;
    var combined = [];
    for (var sp = startSub; sp < startSub + factor; sp++) {
      Utilities.sleep(TDC_CONFIG.DELAY_MS);
      var subItems = this.fetchPageResilient(endpoint, sp, nextSize, warnings);
      for (var i = 0; i < subItems.length; i++) combined.push(subItems[i]);
    }
    return combined;
  }
};

/**
 * Tarik 1 halaman ringan untuk backfill petugas penetapan (tanpa include details
 * bila tidak dibutuhkan) dengan fallback 100 -> 50 -> 25 jika server error.
 */
TdcPatopsClient_.prototype.fetchPageLight = function (endpoint, page1Based, size, includeStr, warnings) {
  var inc = includeStr ? ('&include=' + includeStr) : '';
  var url = TDC_CONFIG.API_BASE + '/' + endpoint +
    '?q=&page=' + page1Based + '&number=' + size + inc;
  try {
    var payload = this.getJson(url);
    return payload.data || [];
  } catch (e) {
    if (size <= 25) {
      warnings.push(endpoint.toUpperCase() + ' page ' + page1Based + ' (size=' + size + ') dilewati: ' + e.message);
      return [];
    }
    var nextSize = (size === 100) ? 50 : 25;
    var factor = size / nextSize;
    var startSub = (page1Based - 1) * factor + 1;
    var combined = [];
    for (var sp = startSub; sp < startSub + factor; sp++) {
      Utilities.sleep(250);
      var subItems = this.fetchPageLight(endpoint, sp, nextSize, includeStr, warnings);
      for (var i = 0; i < subItems.length; i++) combined.push(subItems[i]);
    }
    return combined;
  }
};

// ---------------------------------------------------------------------------
// Core Sync Engine
// ---------------------------------------------------------------------------

function tdcRunSync_(opts) {
  var startMs = Date.now();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    throw new Error('Sync komoditas lain sedang berjalan. Coba lagi beberapa saat.');
  }

  var liveSs = null;
  var status = 'OK';
  var effectiveStart = opts.startIso;
  var effectiveEnd = opts.endIso;
  var cdDocs = 0, pibkDocs = 0;
  var replacedRows = 0, writtenRows = 0, totalVal = 0;
  var notes = [];

  try {
    liveSs = tdcOpenLiveSpreadsheet_();
    var sheet = liveSs.getSheetByName(TDC_CONFIG.LIVE_SHEET_NAME);
    if (!sheet) {
      sheet = liveSs.insertSheet(TDC_CONFIG.LIVE_SHEET_NAME);
      tdcInitHeader_(sheet);
    } else if (sheet.getLastRow() === 0) {
      tdcInitHeader_(sheet);
    } else {
      tdcEnsureOfficerHeaders_(sheet);
    }

    // Jika mode AUTO_DAILY, cek tanggal terbaru di sheet untuk catch-up otomatis
    if (opts.allowCatchup && sheet.getLastRow() >= 2) {
      var latestPerJenis = tdcScanLatestDates_(sheet);
      var minCatchupBound = tdcShiftIso_(effectiveEnd, -(TDC_CONFIG.MAX_CATCHUP_DAYS - 1));
      // Gunakan yang paling awal antara CD & PIBK yang sudah ada (maks MAX_CATCHUP_DAYS)
      var candidates = [latestPerJenis.CD, latestPerJenis.PIBK].filter(function (d) { return !!d && d <= effectiveEnd; });
      if (candidates.length > 0) {
        candidates.sort();
        var oldestLatest = candidates[0];
        if (oldestLatest < effectiveStart) {
          effectiveStart = oldestLatest < minCatchupBound ? minCatchupBound : oldestLatest;
          notes.push('Catch-up aktif mulai ' + effectiveStart);
        }
      }
    }

    var client = new TdcPatopsClient_();
    var warnings = [];
    var seenDocs = {};
    var freshRows = [];

    var endpoints = ['cd', 'pibk'];
    for (var ei = 0; ei < endpoints.length; ei++) {
      var ep = endpoints[ei];
      var epDocs = 0;
      for (var p = 1; p <= opts.maxPages; p++) {
        if (p > 1 || ei > 0) Utilities.sleep(TDC_CONFIG.DELAY_MS);
        var apiItems = client.fetchPageResilient(ep, p, TDC_CONFIG.PAGE_SIZE, warnings);
        if (!apiItems || apiItems.length === 0) break;

        var res = tdcFlattenApiItems(ep, apiItems, {
          minDate: effectiveStart,
          maxDate: effectiveEnd,
          seenDocs: seenDocs
        });
        epDocs += res.docsKept;
        for (var k = 0; k < res.rows.length; k++) freshRows.push(res.rows[k]);

        // PATOPS terurut tanggal terbaru dulu -> stop begitu halaman sudah melewati effectiveStart
        if (res.oldestIso && res.oldestIso < effectiveStart) break;
      }
      if (ep === 'cd') cdDocs = epDocs;
      else pibkDocs = epDocs;
    }

    if (warnings.length > 0) {
      notes.push('Warnings (' + warnings.length + '): ' + warnings.slice(0, 3).join(' | '));
    }

    if (freshRows.length === 0) {
      status = 'NO_DATA';
      notes.push('Tidak ada dokumen CD/PIBK pada rentang ' + effectiveStart + ' s.d. ' + effectiveEnd);
      tdcAppendLog_(liveSs, opts.mode, effectiveStart + ' .. ' + effectiveEnd, status, 0, 0, 0, 0, 0, Date.now() - startMs, notes.join('; '));
      var noMsg = '[TermiDash Commodity] ' + status + ': ' + notes.join('; ');
      Logger.log(noMsg);
      return noMsg;
    }

    tdcSortRowsDesc(freshRows);

    // Deteksi perubahan pintar untuk mode 2 jam: bila identik dgn sync sebelumnya, skip tulis ulang sheet & Fast Index
    var freshDigest = '';
    try {
      var digestBytes = Utilities.computeDigest(
        Utilities.DigestAlgorithm.SHA_256,
        effectiveStart + '|' + effectiveEnd + '|' + JSON.stringify(freshRows),
        Utilities.Charset.UTF_8
      );
      var hexParts = [];
      for (var dIdx = 0; dIdx < digestBytes.length; dIdx++) {
        var bVal = digestBytes[dIdx] < 0 ? digestBytes[dIdx] + 256 : digestBytes[dIdx];
        hexParts.push((bVal < 16 ? '0' : '') + bVal.toString(16));
      }
      freshDigest = hexParts.join('');
    } catch (_) {}

    var scriptProps = PropertiesService.getScriptProperties();
    if (opts.skipIfUnchanged && freshDigest && warnings.length === 0) {
      var prevDigest = scriptProps.getProperty('TDC_LAST_SYNC_DIGEST') || '';
      if (prevDigest === freshDigest) {
        try {
          if (typeof tdApiFlushAuditLogs_ === 'function') tdApiFlushAuditLogs_();
        } catch (_) {}
        status = 'NO_CHANGE';
        notes.push('Data identik dengan sync sebelumnya (skip tulis ulang & rebuild index)');
        var skipElapsed = Date.now() - startMs;
        tdcAppendLog_(liveSs, opts.mode, effectiveStart + ' .. ' + effectiveEnd, status, cdDocs, pibkDocs, 0, 0, 0, skipElapsed, notes.join('; '));
        var skipMsg = '[TermiDash Commodity] ' + status + ' | Rentang: ' + effectiveStart + ' s.d. ' + effectiveEnd +
          ' | Tidak ada dokumen baru / perubahan status (' + Math.round(skipElapsed / 1000) + 's)';
        Logger.log(skipMsg);
        return skipMsg;
      }
    }

    // Kumpulkan semua kunci dokumen yang akan di-upsert
    var freshKeySet = {};
    for (var i = 0; i < freshRows.length; i++) {
      freshKeySet[tdcRowDocKey_(freshRows[i])] = true;
      totalVal += freshRows[i][19];
    }

    // Hapus baris lama untuk dokumen-dokumen tersebut (aman & idempoten)
    replacedRows = tdcDeleteMatchingDocRows_(sheet, freshKeySet);

    // Sisipkan baris baru di bagian atas (Row 2) + rapikan urutan bagian atas
    tdcPrependRows_(sheet, freshRows);
    writtenRows = freshRows.length;

    SpreadsheetApp.flush();

    if (freshDigest && warnings.length === 0) {
      try { scriptProps.setProperty('TDC_LAST_SYNC_DIGEST', freshDigest); } catch (_) {}
    }

    // Perbarui Drive Fast Index & flush buffered AUDIT_LOG agar API tetap cepat & segar
    try {
      if (writtenRows > 0 && typeof rebuildFastIndex === 'function') {
        rebuildFastIndex();
        notes.push('FastIndex rebuilt');
      } else if (typeof tdApiFlushAuditLogs_ === 'function') {
        tdApiFlushAuditLogs_();
      }
    } catch (idxErr) {
      Logger.log('Peringatan rebuildFastIndex pasca-sync: ' + idxErr);
    }

    var elapsed = Date.now() - startMs;
    if (warnings.length > 0) status = 'PARTIAL';
    tdcAppendLog_(
      liveSs, opts.mode, effectiveStart + ' .. ' + effectiveEnd, status,
      cdDocs, pibkDocs, replacedRows, writtenRows, totalVal, elapsed, notes.join('; ')
    );

    var summary = '[TermiDash Commodity] ' + status +
      ' | Rentang: ' + effectiveStart + ' s.d. ' + effectiveEnd +
      ' | CD: ' + cdDocs + ' dok, PIBK: ' + pibkDocs + ' dok' +
      ' | Dihapus: ' + replacedRows + ' | Ditulis: ' + writtenRows + ' item' +
      ' | Nilai Pabean: Rp ' + tdcFmtInt_(totalVal) +
      ' (' + Math.round(elapsed / 1000) + 's)';
    Logger.log(summary);
    return summary;

  } catch (err) {
    status = 'ERROR';
    var errText = (err && err.stack) ? err.stack : String(err);
    Logger.log('[TermiDash Commodity] ERROR: ' + errText);
    try {
      if (!liveSs) liveSs = tdcOpenLiveSpreadsheet_();
      tdcAppendLog_(
        liveSs, opts.mode, effectiveStart + ' .. ' + effectiveEnd, 'ERROR',
        cdDocs, pibkDocs, replacedRows, writtenRows, totalVal,
        Date.now() - startMs, String(err && err.message ? err.message : err)
      );
    } catch (logErr) {
      Logger.log('Gagal menulis SYNC_LOG: ' + logErr);
    }
    if (TDC_CONFIG.NOTIFY_ON_ERROR) {
      tdcNotifyError_(opts.mode, effectiveStart + ' .. ' + effectiveEnd, errText);
    }
    throw err;
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Fast In-Place Auto-Resumable Officer Backfill (Aman dari Limit 6 Menit GAS)
// ---------------------------------------------------------------------------

var TDC_BACKFILL_PROP_KEY = 'TDC_OFFICER_BACKFILL_STATE';
var TDC_BACKFILL_BUDGET_MS = 220000; // 3 menit 40 detik per batch (batas keras GAS = 6 menit)
var TDC_BACKFILL_DELAY_MS = 250;     // Jeda halus antar halaman ringan

/**
 * Mulai backfill kolom Petugas Penetapan (X) & NIP Petugas (Y) secara in-place
 * tanpa menghapus/menyisip baris. Bila rentang tanggal besar dan mendekati
 * batas waktu eksekusi Apps Script, otomatis menyimpan progres & menyambung
 * via trigger 1 menit di background sampai selesai + rebuildFastIndex().
 */
function backfillPatopsOfficers(startIso, endIso) {
  var s = String(startIso || '').trim();
  var e = String(endIso || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !/^\d{4}-\d{2}-\d{2}$/.test(e)) {
    throw new Error('Format tanggal harus YYYY-MM-DD, contoh: 2026-12-01');
  }
  if (s > e) throw new Error('Tanggal mulai tidak boleh lebih besar dari tanggal akhir.');

  tdcRemoveBackfillTriggers_();
  var initState = {
    startIso: s,
    endIso: e,
    epIdx: 0,
    page: 1,
    useFullInclude: false,
    batchNo: 1,
    docsMatched: 0,
    rowsPatched: 0,
    pagesDone: 0
  };
  PropertiesService.getScriptProperties().setProperty(TDC_BACKFILL_PROP_KEY, JSON.stringify(initState));
  return tdcRunOfficerBackfillBatch_(initState, true);
}

/** Dipanggil otomatis oleh trigger 1 menit untuk melanjutkan batch backfill berikutnya. */
function continueBackfillOfficers() {
  tdcRemoveBackfillTriggers_();
  var raw = PropertiesService.getScriptProperties().getProperty(TDC_BACKFILL_PROP_KEY);
  if (!raw) {
    Logger.log('[TermiDash Backfill] Tidak ada state aktif; berhenti.');
    return 'Tidak ada backfill petugas yang aktif.';
  }
  var state = null;
  try { state = JSON.parse(raw); } catch (_) {}
  if (!state || !state.startIso || !state.endIso) {
    PropertiesService.getScriptProperties().deleteProperty(TDC_BACKFILL_PROP_KEY);
    return 'State backfill tidak valid; dibersihkan.';
  }
  state.batchNo = (Number(state.batchNo) || 1) + 1;
  return tdcRunOfficerBackfillBatch_(state, false);
}

/** Hentikan backfill petugas yang sedang berjalan di background dan bersihkan state. */
function cancelBackfillOfficers() {
  var removed = tdcRemoveBackfillTriggers_();
  PropertiesService.getScriptProperties().deleteProperty(TDC_BACKFILL_PROP_KEY);
  var msg = 'Backfill Petugas Penetapan dihentikan (' + removed + ' trigger lanjutan dihapus).';
  Logger.log(msg);
  return msg;
}

function tdcRemoveBackfillTriggers_() {
  var triggers = ScriptApp.getProjectTriggers();
  var removed = 0;
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'continueBackfillOfficers') {
      ScriptApp.deleteTrigger(triggers[i]);
      removed++;
    }
  }
  return removed;
}

function tdcScheduleNextBackfill_(delayMs) {
  tdcRemoveBackfillTriggers_();
  ScriptApp.newTrigger('continueBackfillOfficers')
    .timeBased()
    .after(delayMs || 60000)
    .create();
}

function tdcRunOfficerBackfillBatch_(state, isInteractive) {
  var startMs = Date.now();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) {
    if (!isInteractive) {
      tdcScheduleNextBackfill_(120000);
      return '[TermiDash Backfill] Sync lain sedang berjalan; dijadwalkan ulang 2 menit lagi.';
    }
    throw new Error('Sync komoditas lain sedang berjalan. Coba lagi beberapa saat.');
  }

  var liveSs = null;
  var props = PropertiesService.getScriptProperties();
  var endpoints = ['cd', 'pibk'];
  var officerByKey = Object.create(null);
  var warnings = [];
  var batchDocs = 0;
  var batchPages = 0;
  var timedOut = false;

  try {
    liveSs = tdcOpenLiveSpreadsheet_();
    var sheet = liveSs.getSheetByName(TDC_CONFIG.LIVE_SHEET_NAME);
    if (!sheet || sheet.getLastRow() < 2) {
      props.deleteProperty(TDC_BACKFILL_PROP_KEY);
      tdcRemoveBackfillTriggers_();
      return 'Tab COMMODITY masih kosong; jalankan sync terlebih dahulu.';
    }
    tdcEnsureOfficerHeaders_(sheet);

    var client = new TdcPatopsClient_();

    while (state.epIdx < endpoints.length) {
      var ep = endpoints[state.epIdx];
      var jenis = (ep === 'cd') ? 'CD' : 'PIBK';
      var includeStr = state.useFullInclude ? TDC_CONFIG.API_INCLUDE : '';
      var reachedOlder = false;

      while (true) {
        if (Date.now() - startMs >= TDC_BACKFILL_BUDGET_MS) {
          timedOut = true;
          break;
        }
        if (batchPages > 0) Utilities.sleep(TDC_BACKFILL_DELAY_MS);
        var items = client.fetchPageLight(ep, state.page, TDC_CONFIG.PAGE_SIZE, includeStr, warnings);
        batchPages++;
        state.pagesDone = (state.pagesDone || 0) + 1;

        if (!items || items.length === 0) break;

        // Auto-verifikasi pada halaman pertama bahwa field status ikut terbawa tanpa include details
        if (state.page === 1 && !state.useFullInclude) {
          var hasStatusField = false;
          for (var si = 0; si < items.length; si++) {
            if (items[si] && items[si].status && items[si].status.data && items[si].status.data.length > 0) {
              hasStatusField = true;
              break;
            }
          }
          if (!hasStatusField) {
            state.useFullInclude = true;
            includeStr = TDC_CONFIG.API_INCLUDE;
            items = client.fetchPageLight(ep, 1, TDC_CONFIG.PAGE_SIZE, includeStr, warnings);
          }
        }

        var oldestIso = '';
        for (var i = 0; i < items.length; i++) {
          var it = items[i];
          if (!it) continue;
          var tglIso = tdcIsoDate_(it.tgl_dok);
          if (tglIso && tglIso >= '2020-01-01') {
            if (!oldestIso || tglIso < oldestIso) oldestIso = tglIso;
          }
          if (tglIso && tglIso > state.endIso) continue;
          if (!tglIso || tglIso < state.startIso) continue;

          var off = tdcExtractOfficer_(it);
          if (off.name && off.name !== '-') {
            var noDok = tdcCleanText_(it.nomor_lengkap, '-').toUpperCase();
            if (noDok !== '-') {
              officerByKey[jenis + '|' + noDok + '|' + tglIso] = off;
              officerByKey[jenis + '|' + noDok] = off;
              batchDocs++;
            }
          }
        }

        state.page++;
        if (oldestIso && oldestIso < state.startIso) {
          reachedOlder = true;
          break;
        }
      }

      if (timedOut) break;
      state.epIdx++;
      state.page = 1;
      if (reachedOlder) continue;
    }

    var patchedNow = tdcPatchOfficerColumnsInPlace_(sheet, officerByKey);
    state.docsMatched = (state.docsMatched || 0) + batchDocs;
    state.rowsPatched = (state.rowsPatched || 0) + patchedNow;

    SpreadsheetApp.flush();

    if (timedOut) {
      props.setProperty(TDC_BACKFILL_PROP_KEY, JSON.stringify(state));
      tdcScheduleNextBackfill_(60000);
      var progNote = 'Batch #' + state.batchNo + ' (hal ' + batchPages + ', total ' + state.pagesDone + ' hal); lanjut otomatis 1 menit lagi di ' +
        endpoints[state.epIdx].toUpperCase() + ' hal ' + state.page;
      if (warnings.length > 0) progNote += ' | Warn: ' + warnings.length;
      tdcAppendLog_(
        liveSs, 'OFFICER_BACKFILL', state.startIso + ' .. ' + state.endIso, 'IN_PROGRESS',
        state.epIdx === 0 ? batchDocs : 0, state.epIdx === 1 ? batchDocs : 0,
        0, patchedNow, 0, Date.now() - startMs, progNote
      );
      var progMsg = 'Batch #' + state.batchNo + ' selesai (' + patchedNow + ' baris diperbarui; total ' + state.rowsPatched + ' baris).\n\n' +
        'Karena rentang tanggal cukup besar, proses AKAN DILANJUTKAN OTOMATIS di background setiap 1 menit sampai tuntas (aman dari batas 6 menit Apps Script).\n' +
        'Pantau progres di tab SYNC_LOG. Anda boleh menutup dialog ini.';
      Logger.log(progMsg);
      return progMsg;
    }

    // Semua endpoint selesai! Bersihkan state & trigger lanjutan, lalu rebuild Fast Index
    props.deleteProperty(TDC_BACKFILL_PROP_KEY);
    tdcRemoveBackfillTriggers_();

    var idxNote = '';
    try {
      if (typeof rebuildFastIndex === 'function') {
        rebuildFastIndex();
        idxNote = 'FastIndex rebuilt';
      }
    } catch (idxErr) {
      idxNote = 'Peringatan rebuildFastIndex: ' + idxErr;
      Logger.log(idxNote);
    }

    var doneNote = 'Selesai dalam ' + state.batchNo + ' batch (' + state.pagesDone + ' hal, total ' + state.rowsPatched + ' baris terisi)' +
      (idxNote ? ' | ' + idxNote : '') +
      (warnings.length > 0 ? ' | Warn: ' + warnings.length : '');
    tdcAppendLog_(
      liveSs, 'OFFICER_BACKFILL', state.startIso + ' .. ' + state.endIso, warnings.length > 0 ? 'PARTIAL' : 'OK',
      state.docsMatched, 0, 0, state.rowsPatched, 0, Date.now() - startMs, doneNote
    );

    var doneMsg = 'Backfill Petugas Penetapan SELESAI!\n\n' +
      'Rentang: ' + state.startIso + ' s.d. ' + state.endIso + '\n' +
      'Total batch: ' + state.batchNo + ' (' + state.pagesDone + ' halaman PATOPS)\n' +
      'Baris COMMODITY diperbarui: ' + tdcFmtInt_(state.rowsPatched) + ' baris\n' +
      (idxNote ? idxNote + '\n' : '') +
      'Data Sebaran Petugas Penetapan sudah siap di tab Commodity.';
    Logger.log(doneMsg);
    return doneMsg;
  } catch (err) {
    var errText = (err && err.stack) ? err.stack : String(err);
    Logger.log('[TermiDash Backfill] ERROR: ' + errText);
    try {
      if (!liveSs) liveSs = tdcOpenLiveSpreadsheet_();
      tdcAppendLog_(
        liveSs, 'OFFICER_BACKFILL', state.startIso + ' .. ' + state.endIso, 'ERROR',
        batchDocs, 0, 0, 0, 0, Date.now() - startMs, String(err && err.message ? err.message : err)
      );
    } catch (_) {}
    throw err;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Perbarui kolom 24-25 (Petugas Penetapan & NIP Petugas) secara in-place per chunk
 * tanpa menghapus atau menyisip baris sehingga sangat cepat untuk puluhan ribu baris.
 */
function tdcPatchOfficerColumnsInPlace_(sheet, officerByKey) {
  var keys = Object.keys(officerByKey);
  if (keys.length === 0) return 0;

  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;

  var chunk = TDC_CONFIG.CHUNK_SIZE;
  var totalPatched = 0;

  for (var start = 2; start <= lastRow; start += chunk) {
    var count = Math.min(chunk, lastRow - start + 1);
    var abc = sheet.getRange(start, 1, count, 3).getDisplayValues();
    var xy = sheet.getRange(start, 24, count, 2).getDisplayValues();
    var chunkDirty = false;

    for (var i = 0; i < count; i++) {
      var jenis = String(abc[i][0] || '').trim().toUpperCase();
      var noDok = String(abc[i][1] || '').trim().toUpperCase();
      if (!jenis || !noDok || noDok === '-') continue;
      var tglIso = tdcIsoDate_(abc[i][2]);

      var off = officerByKey[jenis + '|' + noDok + '|' + tglIso] || officerByKey[jenis + '|' + noDok];
      if (!off || !off.name || off.name === '-') continue;

      var curName = String(xy[i][0] || '').trim().toUpperCase();
      var curNip = String(xy[i][1] || '').trim();
      var nextNip = off.nip || '-';
      if (curName !== off.name || curNip !== nextNip) {
        xy[i][0] = off.name;
        xy[i][1] = nextNip;
        chunkDirty = true;
        totalPatched++;
      }
    }

    if (chunkDirty) {
      sheet.getRange(start, 25, count, 1).setNumberFormat('@');
      sheet.getRange(start, 24, count, 2).setValues(xy);
    }
  }

  if (totalPatched > 0 && typeof tdApiInvalidateMetaCache_ === 'function') {
    tdApiInvalidateMetaCache_();
  }
  return totalPatched;
}

// ---------------------------------------------------------------------------
// Sheet I/O Helpers
// ---------------------------------------------------------------------------

function tdcOpenLiveSpreadsheet_() {
  var active = null;
  try { active = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) {}
  if (active && active.getId() === TDC_CONFIG.LIVE_SPREADSHEET_ID) return active;
  return SpreadsheetApp.openById(TDC_CONFIG.LIVE_SPREADSHEET_ID);
}

function tdcInitHeader_(sheet) {
  sheet.getRange(1, 1, 1, TDC_HEADERS.length).setValues([TDC_HEADERS]);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, TDC_HEADERS.length)
    .setFontWeight('bold')
    .setBackground('#1F2937')
    .setFontColor('#FFFFFF');
}

/** Auto-tambahkan header kolom 24-25 (Petugas Penetapan & NIP Petugas) bila sheet lama masih 23 kolom. */
function tdcEnsureOfficerHeaders_(sheet) {
  if (sheet.getMaxColumns() < TDC_HEADERS.length) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), TDC_HEADERS.length - sheet.getMaxColumns());
  }
  var curHdr = sheet.getRange(1, 1, 1, TDC_HEADERS.length).getDisplayValues()[0];
  var needsUpdate = false;
  for (var i = 0; i < TDC_HEADERS.length; i++) {
    if (String(curHdr[i] || '').trim() !== TDC_HEADERS[i]) {
      needsUpdate = true;
      break;
    }
  }
  if (needsUpdate) {
    sheet.getRange(1, 1, 1, TDC_HEADERS.length)
      .setValues([TDC_HEADERS])
      .setFontWeight('bold')
      .setBackground('#1F2937')
      .setFontColor('#FFFFFF');
  }
}

function tdcTodayWibIso_() {
  return Utilities.formatDate(new Date(), TDC_CONFIG.TIMEZONE, 'yyyy-MM-dd');
}

/** Baca top 3000 baris (A:C) untuk menemukan tanggal terbaru CD & PIBK. */
function tdcScanLatestDates_(sheet) {
  var lastRow = sheet.getLastRow();
  var res = { CD: '', PIBK: '' };
  if (lastRow < 2) return res;
  var count = Math.min(3000, lastRow - 1);
  var vals = sheet.getRange(2, 1, count, 3).getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    var j = String(vals[i][0] || '').trim().toUpperCase();
    var d = tdcIsoDate_(vals[i][2]);
    if (!d || d < '2020-01-01') continue;
    if ((j === 'CD' || j === 'PIBK') && (!res[j] || d > res[j])) {
      res[j] = d;
    }
    if (res.CD && res.PIBK) break;
  }
  return res;
}

/**
 * Scan kolom A:F per chunk untuk menemukan dan menghapus baris lama yang
 * dokumennya akan di-upsert. Menghapus dari bawah ke atas per blok contiguous.
 */
function tdcDeleteMatchingDocRows_(sheet, freshKeySet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;

  var runs = [];
  var runStart = -1, runCount = 0;
  var chunk = TDC_CONFIG.CHUNK_SIZE;

  for (var start = 2; start <= lastRow; start += chunk) {
    var count = Math.min(chunk, lastRow - start + 1);
    var vals = sheet.getRange(start, 1, count, 6).getDisplayValues();
    for (var i = 0; i < vals.length; i++) {
      var key = tdcRowDocKey_(vals[i]);
      if (freshKeySet[key]) {
        var rowNum = start + i;
        if (runStart === -1) { runStart = rowNum; runCount = 1; }
        else { runCount++; }
      } else if (runStart !== -1) {
        runs.push({ start: runStart, count: runCount });
        runStart = -1; runCount = 0;
      }
    }
  }
  if (runStart !== -1) runs.push({ start: runStart, count: runCount });

  var deleted = 0;
  for (var r = runs.length - 1; r >= 0; r--) {
    sheet.deleteRows(runs[r].start, runs[r].count);
    deleted += runs[r].count;
  }
  return deleted;
}

/**
 * Sisipkan baris terbaru di Row 2 dengan format sel yang tepat, lalu rapikan
 * urutan descending pada bagian atas sheet.
 */
function tdcPrependRows_(sheet, rows) {
  if (!rows || rows.length === 0) return;
  var n = rows.length;
  var lastRow = sheet.getLastRow();

  if (lastRow >= 2) {
    sheet.insertRowsBefore(2, n);
  } else {
    var needed = 1 + n;
    if (needed > sheet.getMaxRows()) {
      sheet.insertRowsAfter(sheet.getMaxRows(), needed - sheet.getMaxRows());
    }
  }

  // Format kolom teks SEBELUM setValues: B (No Dok), F (Identitas), O (BPPM), P (HS Code), Y (NIP Petugas)
  sheet.getRange(2, 2, n, 1).setNumberFormat('@');
  sheet.getRange(2, 6, n, 1).setNumberFormat('@');
  sheet.getRange(2, 15, n, 2).setNumberFormat('@');
  sheet.getRange(2, 25, n, 1).setNumberFormat('@');
  // Format tanggal C (Tanggal), M (Tgl Kedatangan)
  sheet.getRange(2, 3, n, 1).setNumberFormat('yyyy-mm-dd');
  sheet.getRange(2, 13, n, 1).setNumberFormat('yyyy-mm-dd');
  // Format angka bulat T (Nilai Pabean), W (Total Bayar)
  sheet.getRange(2, 20, n, 1).setNumberFormat('0');
  sheet.getRange(2, 23, n, 1).setNumberFormat('0');

  sheet.getRange(2, 1, n, TDC_HEADERS.length).setValues(rows);

  // Rapikan urutan descending di bagian atas sheet (maks n + 1500 baris) agar tetap kronologis
  var newLastRow = sheet.getLastRow();
  var sortCount = Math.min(newLastRow - 1, n + 1500);
  if (sortCount > 1) {
    sheet.getRange(2, 1, sortCount, TDC_HEADERS.length).sort([
      { column: 3, ascending: false },
      { column: 1, ascending: false },
      { column: 2, ascending: false }
    ]);
  }
  if (typeof tdApiInvalidateMetaCache_ === 'function') {
    tdApiInvalidateMetaCache_();
  }
}

// ---------------------------------------------------------------------------
// Logging & Alerting
// ---------------------------------------------------------------------------

function tdcAppendLog_(liveSs, mode, rangeLabel, status, cdDocs, pibkDocs, replaced, written, totalVal, elapsedMs, note) {
  var logSheet = liveSs.getSheetByName(TDC_CONFIG.LOG_SHEET_NAME);
  if (!logSheet) {
    logSheet = liveSs.insertSheet(TDC_CONFIG.LOG_SHEET_NAME);
    var hdr = [
      'Waktu Eksekusi (WIB)', 'Mode', 'Rentang Tanggal', 'Status',
      'Dok CD', 'Dok PIBK', 'Baris Lama Dihapus', 'Baris Baru Ditulis',
      'Total Nilai Pabean (Rp)', 'Durasi (dtk)', 'Catatan'
    ];
    logSheet.getRange(1, 1, 1, hdr.length).setValues([hdr]);
    logSheet.setFrozenRows(1);
    logSheet.getRange(1, 1, 1, hdr.length)
      .setFontWeight('bold')
      .setBackground('#1F2937')
      .setFontColor('#FFFFFF');
  }
  var nowWib = Utilities.formatDate(new Date(), TDC_CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
  logSheet.appendRow([
    nowWib, mode, rangeLabel, status,
    cdDocs, pibkDocs, replaced, written, totalVal,
    Math.round(elapsedMs / 100) / 10, note || ''
  ]);
  logSheet.getRange(logSheet.getLastRow(), 9).setNumberFormat('#,##0');
}

function tdcNotifyError_(mode, rangeLabel, errText) {
  try {
    var email = Session.getEffectiveUser().getEmail();
    if (!email) return;
    MailApp.sendEmail({
      to: email,
      subject: '[TermiDash Commodity Sync] GAGAL (' + mode + ' — ' + rangeLabel + ')',
      body: 'Sinkronisasi harian komoditas PATOPS gagal pada ' +
        Utilities.formatDate(new Date(), TDC_CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss') + ' WIB.\n\n' +
        'Detail error:\n' + errText + '\n\n' +
        'Cek tab SYNC_LOG pada spreadsheet TermiDash Commodity Live Database.'
    });
  } catch (e) {
    Logger.log('Gagal kirim email error: ' + e);
  }
}

function tdcFmtInt_(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function tdcTryAlert_(msg) {
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) {}
}
