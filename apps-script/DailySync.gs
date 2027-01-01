/**
 * TermiDash — DailySync.gs
 * ---------------------------------------------------------------------------
 * Otomatisasi sinkronisasi harian (cron job) via Google Apps Script:
 *   - Berjalan setiap hari pukul 09:00 WIB (Asia/Jakarta).
 *   - Menarik data dari sheet input admin ("MASTER") untuk tanggal H-1
 *     (ditambah catch-up otomatis jika ada hari yang terlewat).
 *   - Hari H TIDAK ditarik karena data penerimaan hari berjalan belum lengkap.
 *   - Data dibersihkan dengan aturan yang sama persis dengan migrasi awal
 *     (Cleaner.gs), menghapus kolom data pribadi (Nama Penumpang & Paspor),
 *     deduplikasi terhadap data Live DB, lalu mengganti (replace) baris untuk
 *     tanggal H-1 secara idempoten.
 *   - Mencatat riwayat eksekusi ke tab "SYNC_LOG" di spreadsheet Live DB.
 *
 * Cara pasang singkat (lihat README.md untuk panduan lengkap):
 *   1. Buka spreadsheet "TermiDash Live Database 2026"
 *   2. Extensions -> Apps Script
 *   3. Tambahkan file Cleaner.gs, DailySync.gs, dan appsscript.json
 *   4. Jalankan fungsi `installDailyTrigger()` sekali lalu berikan izin akses
 */

var TD_CONFIG = {
  // Sheet input admin aktif (PENERIMAAN TERMINAL 2027) — dapat diubah lewat menu / Script Properties
  SOURCE_SPREADSHEET_ID: '15SLPKsTHTOUyPyEmkolsqQ1ch2B3_FX3uRVuPw26C0Q',
  // Mapping per tahun agar catch-up lintas tahun (mis. 31 Des 2026 + 1 Jan 2027) otomatis baca sheet yang tepat
  SOURCE_SPREADSHEET_ID_BY_YEAR: {
    '2026': '1GGx3PihucGb9RvPCin_dIH8RUZ_qSlfYlK9nwKZDMKk',
    '2027': '15SLPKsTHTOUyPyEmkolsqQ1ch2B3_FX3uRVuPw26C0Q'
  },
  SOURCE_SHEET_NAME: 'MASTER',

  // Live Database TermiDash
  LIVE_SPREADSHEET_ID: '1dUIvBnnjXMEcOBiQ5_L9erWePzIduBmsAhVRNLLOIVM',
  LIVE_SHEET_NAME: 'MASTER',
  LOG_SHEET_NAME: 'SYNC_LOG',

  TIMEZONE: 'Asia/Jakarta',
  DAILY_HOUR_WIB: 9,
  MAX_CATCHUP_DAYS: 14,
  CHUNK_SIZE: 25000,

  // Kirim email notifikasi ke pemilik script jika sync gagal (true/false)
  NOTIFY_ON_ERROR: true
};

// ---------------------------------------------------------------------------
// Entry points (Trigger & Manual)
// ---------------------------------------------------------------------------

/**
 * FUNGSI UTAMA CRON JOB (dipanggil otomatis setiap hari pukul 09:00 WIB).
 * Menarik data H-1 + catch-up tanggal yang terlewat sejak tanggal terakhir Live DB.
 */
function syncHMinus1() {
  var hMinus1 = tdGetHMinus1Iso_();
  return tdRunSync_({ mode: 'AUTO_H-1', explicitDates: null, hMinus1: hMinus1 });
}

/**
 * Sinkronisasi manual untuk SATU tanggal tertentu (format 'YYYY-MM-DD').
 * Contoh: syncDate('2026-12-21')
 */
function syncDate(yyyyMmDd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(yyyyMmDd || '').trim())) {
    throw new Error('Format tanggal harus YYYY-MM-DD, contoh: 2026-12-21');
  }
  return tdRunSync_({ mode: 'MANUAL_DATE', explicitDates: [String(yyyyMmDd).trim()], hMinus1: tdGetHMinus1Iso_() });
}

/**
 * Sinkronisasi manual untuk rentang tanggal inklusif ('YYYY-MM-DD' s.d. 'YYYY-MM-DD').
 * Contoh: syncDateRange('2026-12-18', '2026-12-21')
 */
function syncDateRange(startIso, endIso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) {
    throw new Error('Format tanggal harus YYYY-MM-DD.');
  }
  if (startIso > endIso) throw new Error('startIso tidak boleh lebih besar dari endIso.');
  var dates = [];
  var cur = startIso;
  while (cur <= endIso) {
    dates.push(cur);
    cur = tdShiftIso_(cur, 1);
    if (dates.length > 62) throw new Error('Rentang terlalu lebar (maks 62 hari per eksekusi).');
  }
  return tdRunSync_({ mode: 'MANUAL_RANGE', explicitDates: dates, hMinus1: tdGetHMinus1Iso_() });
}

// ---------------------------------------------------------------------------
// Trigger management
// ---------------------------------------------------------------------------

/**
 * JALANKAN FUNGSI INI SEKALI untuk memasang cron job harian pukul 09:00 WIB.
 * Menghapus trigger lama terlebih dahulu agar tidak dobel.
 */
function installDailyTrigger() {
  removeTriggers();
  ScriptApp.newTrigger('syncHMinus1')
    .timeBased()
    .atHour(TD_CONFIG.DAILY_HOUR_WIB)
    .nearMinute(0)
    .everyDays(1)
    .inTimezone(TD_CONFIG.TIMEZONE)
    .create();

  var msg = 'Trigger harian syncHMinus1 berhasil dipasang (setiap hari ~09:00 WIB / Asia/Jakarta).';
  Logger.log(msg);
  tdTryAlert_(msg);
}

/** Hapus semua trigger syncHMinus1 yang terpasang. */
function removeTriggers() {
  var triggers = ScriptApp.getProjectTriggers();
  var removed = 0;
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'syncHMinus1') {
      ScriptApp.deleteTrigger(triggers[i]);
      removed++;
    }
  }
  Logger.log('Trigger syncHMinus1 dihapus: ' + removed);
  return removed;
}

/** Menu tambahan di toolbar Google Sheets Live DB. */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('TermiDash Sync')
    .addItem('Sync H-1 Sekarang', 'menuSyncHMinus1_')
    .addItem('Sync Tanggal Tertentu...', 'menuSyncCustomDate_')
    .addSeparator()
    .addItem('Pasang Cron Harian (09:00 WIB)', 'installDailyTrigger')
    .addItem('Hapus Cron Harian', 'menuRemoveTriggers_')
    .addSeparator()
    .addItem('Ganti Source Sheet ID...', 'menuSetSourceId_')
    .addToUi();
}

function menuSyncHMinus1_() {
  var summary = syncHMinus1();
  tdTryAlert_(summary);
}

function menuSyncCustomDate_() {
  var ui = SpreadsheetApp.getUi();
  var resp = ui.prompt(
    'Sync Tanggal Tertentu',
    'Masukkan tanggal (YYYY-MM-DD), mis. ' + tdGetHMinus1Iso_() + ':',
    ui.ButtonSet.OK_CANCEL
  );
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  var iso = resp.getResponseText().trim();
  var summary = syncDate(iso);
  tdTryAlert_(summary);
}

function menuRemoveTriggers_() {
  var n = removeTriggers();
  tdTryAlert_('Trigger dihapus: ' + n);
}

function menuSetSourceId_() {
  var ui = SpreadsheetApp.getUi();
  var current = tdGetSourceId_();
  var resp = ui.prompt(
    'Ganti Source Sheet ID (Admin Input)',
    'Source ID saat ini: ' + current + '\n\nTempel Spreadsheet ID atau URL baru (kosongkan untuk reset ke default):',
    ui.ButtonSet.OK_CANCEL
  );
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  var raw = resp.getResponseText().trim();
  var props = PropertiesService.getScriptProperties();
  if (!raw) {
    props.deleteProperty('SOURCE_SPREADSHEET_ID');
    tdTryAlert_('Source Sheet ID dikembalikan ke default: ' + TD_CONFIG.SOURCE_SPREADSHEET_ID);
    return;
  }
  var m = raw.match(/\/d\/([a-zA-Z0-9-_]+)/);
  var newId = m ? m[1] : raw;
  props.setProperty('SOURCE_SPREADSHEET_ID', newId);
  tdTryAlert_('Source Sheet ID diperbarui ke: ' + newId);
}

// ---------------------------------------------------------------------------
// Core sync engine
// ---------------------------------------------------------------------------

function tdRunSync_(opts) {
  var startMs = Date.now();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    throw new Error('Sync lain sedang berjalan. Coba lagi beberapa saat.');
  }

  var liveSs = null;
  var status = 'OK';
  var targetDates = [];
  var totalRead = 0;
  var totalReplaced = 0;
  var totalWritten = 0;
  var totalRevenue = 0;
  var totalDup = 0;
  var notes = [];

  try {
    liveSs = tdOpenLiveSpreadsheet_();
    var liveSheet = liveSs.getSheetByName(TD_CONFIG.LIVE_SHEET_NAME);
    if (!liveSheet) throw new Error('Tab "' + TD_CONFIG.LIVE_SHEET_NAME + '" tidak ditemukan di Live DB.');

    // 1. Scan kolom A Live DB untuk mengetahui tanggal terakhir & posisi baris
    var liveLastRow = liveSheet.getLastRow();
    var liveDatesCol = tdReadColumnA_(liveSheet, liveLastRow); // index 0 = sheet row 2

    targetDates = opts.explicitDates
      ? opts.explicitDates.slice().sort()
      : tdComputeTargetDates_(liveDatesCol, opts.hMinus1, TD_CONFIG.MAX_CATCHUP_DAYS);

    var targetSet = {};
    var datesBySourceId = {};
    targetDates.forEach(function (d) {
      targetSet[d] = true;
      var sid = tdGetSourceIdForYear_(d.slice(0, 4));
      if (!datesBySourceId[sid]) datesBySourceId[sid] = {};
      datesBySourceId[sid][d] = true;
    });

    // 2. Bangun index dedup dari baris Live DB yang BUKAN targetDates
    var existingSeen = tdBuildLiveSeenKeys_(liveSheet, liveLastRow, liveDatesCol, targetSet);

    // 3. Tarik, bersihkan & deduplikasi baris dari setiap Source Sheet sesuai tahunnya
    var allCleanedRows = [];
    var allByDate = {};
    var allWarnings = [];
    var sourceIds = Object.keys(datesBySourceId);

    for (var si = 0; si < sourceIds.length; si++) {
      var sourceId = sourceIds[si];
      var subTargetSet = datesBySourceId[sourceId];
      var srcSs = SpreadsheetApp.openById(sourceId);
      var srcSheet = srcSs.getSheetByName(TD_CONFIG.SOURCE_SHEET_NAME);
      if (!srcSheet) throw new Error('Tab "' + TD_CONFIG.SOURCE_SHEET_NAME + '" tidak ditemukan di Source Sheet (' + sourceId + ').');

      var srcLastRow = srcSheet.getLastRow();
      var srcDatesCol = tdReadColumnA_(srcSheet, srcLastRow);
      var matchBounds = tdFindMatchingRowBounds_(srcDatesCol, subTargetSet);
      if (!matchBounds) continue;

      // Baca hanya rentang baris yang cocok di Source Sheet (kolom A..Q saja, abaikan kolom R+)
      var srcRangeRows = matchBounds.maxRow - matchBounds.minRow + 1;
      var rawSrcRows = srcSheet.getRange(matchBounds.minRow, 1, srcRangeRows, 17).getDisplayValues();
      totalRead += rawSrcRows.length;

      var cleanedPart = tdCleanAndDedup(rawSrcRows, {
        dates: subTargetSet,
        seen: existingSeen,
        firstRowNumber: matchBounds.minRow
      });
      totalDup += cleanedPart.duplicates.length;
      for (var wi = 0; wi < cleanedPart.warnings.length; wi++) allWarnings.push(cleanedPart.warnings[wi]);
      for (var ri = 0; ri < cleanedPart.rows.length; ri++) allCleanedRows.push(cleanedPart.rows[ri]);
      Object.keys(cleanedPart.byDate).forEach(function (dt) {
        if (!allByDate[dt]) allByDate[dt] = { rows: [], total: 0 };
        cleanedPart.byDate[dt].rows.forEach(function (r) { allByDate[dt].rows.push(r); });
        allByDate[dt].total += cleanedPart.byDate[dt].total;
      });
    }

    if (totalRead === 0) {
      status = 'NO_DATA';
      notes.push('Tidak ada baris di sheet admin untuk tanggal: ' + targetDates.join(', '));
      tdAppendLog_(liveSs, opts.mode, targetDates, status, 0, 0, 0, 0, 0, Date.now() - startMs, notes.join('; '));
      var noDataMsg = '[TermiDash] ' + status + ': ' + notes.join('; ');
      Logger.log(noDataMsg);
      return noDataMsg;
    }

    tdSortRows(allCleanedRows);
    var cleaned = { rows: allCleanedRows, byDate: allByDate, warnings: allWarnings };

    if (cleaned.warnings.length > 0) {
      notes.push('Warnings (' + cleaned.warnings.length + '): ' + cleaned.warnings.slice(0, 5).join(' | '));
    }

    // 6. Tentukan tanggal yang benar-benar punya data valid (jangan hapus Live DB jika source kosong)
    var datesWithData = [];
    var datesEmpty = [];
    targetDates.forEach(function (d) {
      if (cleaned.byDate[d] && cleaned.byDate[d].rows.length > 0) {
        datesWithData.push(d);
      } else {
        datesEmpty.push(d);
      }
    });

    if (datesEmpty.length > 0) {
      notes.push('Tanggal tanpa data di admin (dipertahankan/dilewati): ' + datesEmpty.join(', '));
    }

    if (datesWithData.length === 0) {
      status = 'NO_VALID_DATA';
      tdAppendLog_(liveSs, opts.mode, targetDates, status, totalRead, 0, 0, 0, totalDup, Date.now() - startMs, notes.join('; '));
      var emptyMsg = '[TermiDash] ' + status + ' untuk ' + targetDates.join(', ');
      Logger.log(emptyMsg);
      return emptyMsg;
    }

    var activeSet = {};
    datesWithData.forEach(function (d) { activeSet[d] = true; });

    // 7. Hapus baris lama di Live DB untuk datesWithData (bottom-to-top per blok berurutan)
    totalReplaced = tdDeleteMatchingRows_(liveSheet, liveDatesCol, activeSet);

    // 8. Tulis baris bersih ke Live DB (append jika tanggal terbaru, insert kronologis jika backfill)
    var rowsToWrite = cleaned.rows.filter(function (r) { return !!activeSet[r[0]]; });
    totalWritten = rowsToWrite.length;
    rowsToWrite.forEach(function (r) { totalRevenue += r[11]; });

    tdWriteRowsToLive_(liveSheet, rowsToWrite);

    // Pastikan perubahan tersimpan sebelum log
    SpreadsheetApp.flush();

    var elapsed = Date.now() - startMs;
    if (datesEmpty.length > 0) status = 'PARTIAL';
    tdAppendLog_(
      liveSs, opts.mode, datesWithData, status,
      totalRead, totalReplaced, totalWritten, totalRevenue, totalDup,
      elapsed, notes.join('; ')
    );

    var doneMsg = '[TermiDash] ' + status + ' | Tanggal: ' + datesWithData.join(', ') +
      ' | Dihapus: ' + totalReplaced + ' | Ditulis: ' + totalWritten +
      ' | Duplikat dibuang: ' + totalDup +
      ' | Penerimaan: Rp ' + tdFmtInt_(totalRevenue) +
      ' (' + Math.round(elapsed / 1000) + 's)';
    Logger.log(doneMsg);
    return doneMsg;

  } catch (err) {
    status = 'ERROR';
    var errMsg = (err && err.stack) ? err.stack : String(err);
    Logger.log('[TermiDash] ERROR: ' + errMsg);
    try {
      if (!liveSs) liveSs = tdOpenLiveSpreadsheet_();
      tdAppendLog_(
        liveSs, opts.mode, targetDates, 'ERROR',
        totalRead, totalReplaced, totalWritten, totalRevenue, totalDup,
        Date.now() - startMs, String(err && err.message ? err.message : err)
      );
    } catch (logErr) {
      Logger.log('Gagal menulis SYNC_LOG: ' + logErr);
    }
    if (TD_CONFIG.NOTIFY_ON_ERROR) {
      tdNotifyError_(opts.mode, targetDates, errMsg);
    }
    throw err;
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Sheet I/O helpers (chunked for 100k+ row sheets)
// ---------------------------------------------------------------------------

function tdGetSourceId_() {
  var prop = PropertiesService.getScriptProperties().getProperty('SOURCE_SPREADSHEET_ID');
  return prop && prop.trim() ? prop.trim() : TD_CONFIG.SOURCE_SPREADSHEET_ID;
}

function tdGetSourceIdForYear_(yearStr) {
  var override = PropertiesService.getScriptProperties().getProperty('SOURCE_SPREADSHEET_ID');
  override = override ? override.trim() : '';
  var byYear = TD_CONFIG.SOURCE_SPREADSHEET_ID_BY_YEAR || {};
  if (override && override !== byYear['2026']) {
    if (!yearStr || !byYear[yearStr] || yearStr >= '2027') return override;
  }
  if (yearStr && byYear[yearStr]) return byYear[yearStr];
  return override || TD_CONFIG.SOURCE_SPREADSHEET_ID;
}

function tdOpenLiveSpreadsheet_() {
  var active = null;
  try { active = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) {}
  if (active && active.getId() === TD_CONFIG.LIVE_SPREADSHEET_ID) return active;
  return SpreadsheetApp.openById(TD_CONFIG.LIVE_SPREADSHEET_ID);
}

/** Tanggal H-1 saat ini dalam zona waktu WIB (Asia/Jakarta), format YYYY-MM-DD. */
function tdGetHMinus1Iso_() {
  var todayIso = Utilities.formatDate(new Date(), TD_CONFIG.TIMEZONE, 'yyyy-MM-dd');
  return tdShiftIso_(todayIso, -1);
}

/**
 * Membaca kolom A (row 2..lastRow) sebagai array ISO string ('YYYY-MM-DD' atau '').
 * Membaca 1 kolom saja jauh lebih cepat & hemat memori untuk 100rb+ baris.
 */
function tdReadColumnA_(sheet, lastRow) {
  if (lastRow < 2) return [];
  var out = new Array(lastRow - 1);
  var chunk = TD_CONFIG.CHUNK_SIZE;
  for (var start = 2; start <= lastRow; start += chunk) {
    var count = Math.min(chunk, lastRow - start + 1);
    var vals = sheet.getRange(start, 1, count, 1).getDisplayValues();
    for (var i = 0; i < vals.length; i++) {
      var parsed = tdParseDate_(vals[i][0]);
      out[(start - 2) + i] = parsed ? tdYmdToIso_(parsed) : '';
    }
  }
  return out;
}

/**
 * Tentukan daftar tanggal yang harus disinkronisasi:
 *   - Selalu sertakan H-1 (replace idempoten untuk memastikan data H-1 final).
 *   - Sertakan juga hari-hari yang terlewat antara tanggal terakhir Live DB
 *     (yang <= H-1) sampai H-1, dibatasi MAX_CATCHUP_DAYS.
 */
function tdComputeTargetDates_(liveDatesCol, hMinus1, maxCatchup) {
  var maxExisting = '';
  for (var i = liveDatesCol.length - 1; i >= 0; i--) {
    var d = liveDatesCol[i];
    if (d && d <= hMinus1 && d > maxExisting) {
      maxExisting = d;
    }
  }
  var dates = [];
  if (maxExisting && maxExisting < hMinus1) {
    var cur = tdShiftIso_(maxExisting, 1);
    while (cur <= hMinus1) {
      dates.push(cur);
      cur = tdShiftIso_(cur, 1);
    }
    if (dates.length > maxCatchup) {
      dates = dates.slice(dates.length - maxCatchup);
    }
  } else {
    dates.push(hMinus1);
  }
  return dates;
}

/** Cari baris pertama & terakhir di Source Sheet yang tanggalnya ada di targetSet. */
function tdFindMatchingRowBounds_(srcDatesCol, targetSet) {
  var minIdx = -1, maxIdx = -1;
  for (var i = 0; i < srcDatesCol.length; i++) {
    if (targetSet[srcDatesCol[i]]) {
      if (minIdx === -1) minIdx = i;
      maxIdx = i;
    }
  }
  if (minIdx === -1) return null;
  return { minRow: minIdx + 2, maxRow: maxIdx + 2 };
}

/**
 * Bangun set kunci dedup dari Live DB untuk semua baris di luar targetSet.
 * Dibaca per chunk (kolom C..L = 10 kolom) agar stabil di >100rb baris.
 */
function tdBuildLiveSeenKeys_(liveSheet, liveLastRow, liveDatesCol, targetSet) {
  var seen = {};
  if (liveLastRow < 2) return seen;
  var chunk = TD_CONFIG.CHUNK_SIZE;
  for (var start = 2; start <= liveLastRow; start += chunk) {
    var count = Math.min(chunk, liveLastRow - start + 1);
    // Kolom C (3) s.d. L (12): NoDok, BPPM, Jenis, BM, PPN, PPH, BK, Split, JnsSplit, Jumlah
    var vals = liveSheet.getRange(start, 3, count, 10).getValues();
    for (var i = 0; i < vals.length; i++) {
      var dateIso = liveDatesCol[(start - 2) + i];
      if (!dateIso || targetSet[dateIso]) continue;
      var v = vals[i];
      // Susun row minimal agar kompatibel dengan tdDedupKeys_
      var stub = [dateIso, '', v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8], v[9]];
      var keys = tdDedupKeys_(stub);
      if (keys) { seen[keys[0]] = true; seen[keys[1]] = true; }
    }
  }
  return seen;
}

/**
 * Hapus baris di Live DB yang tanggalnya ada di activeSet.
 * Menggabungkan baris bersebelahan menjadi blok contiguous lalu menghapus dari
 * bawah ke atas sehingga cepat dan tidak menggeser indeks.
 */
function tdDeleteMatchingRows_(liveSheet, liveDatesCol, activeSet) {
  var runs = [];
  var runStart = -1, runCount = 0;
  for (var i = 0; i < liveDatesCol.length; i++) {
    if (activeSet[liveDatesCol[i]]) {
      var rowNum = i + 2;
      if (runStart === -1) { runStart = rowNum; runCount = 1; }
      else { runCount++; }
    } else if (runStart !== -1) {
      runs.push({ start: runStart, count: runCount });
      runStart = -1; runCount = 0;
    }
  }
  if (runStart !== -1) runs.push({ start: runStart, count: runCount });

  var deleted = 0;
  for (var r = runs.length - 1; r >= 0; r--) {
    liveSheet.deleteRows(runs[r].start, runs[r].count);
    deleted += runs[r].count;
  }
  return deleted;
}

/**
 * Tulis baris bersih ke Live DB sambil menjaga urutan kronologis dan format sel:
 *   - Kolom A:B -> format 'yyyy-mm-dd'
 *   - Kolom C:D -> format teks '@' (dipasang SEBELUM setValues agar leading zero & 15-digit BPPM tidak berubah)
 *   - Kolom F:J & L -> angka bulat '0'
 */
function tdWriteRowsToLive_(liveSheet, rows) {
  if (!rows || rows.length === 0) return;

  var lastRow = liveSheet.getLastRow();
  var insertAt = lastRow + 1;

  // Cek apakah semua baris baru >= tanggal terakhir di Live DB (kasus normal H-1).
  // Jika ini backfill tanggal lama, sisipkan di posisi kronologis yang tepat.
  if (lastRow >= 2) {
    var lastDateRaw = liveSheet.getRange(lastRow, 1).getDisplayValue();
    var lastDateParsed = tdParseDate_(lastDateRaw);
    var lastDateIso = lastDateParsed ? tdYmdToIso_(lastDateParsed) : '';
    var newestNewDate = rows[rows.length - 1][0];

    if (lastDateIso && newestNewDate < lastDateIso) {
      // Backfill: cari baris pertama dengan tanggal > newestNewDate
      var curDates = tdReadColumnA_(liveSheet, lastRow);
      for (var i = 0; i < curDates.length; i++) {
        if (curDates[i] && curDates[i] > newestNewDate) {
          insertAt = i + 2;
          liveSheet.insertRowsBefore(insertAt, rows.length);
          break;
        }
      }
    }
  }

  // Pastikan jumlah baris sheet cukup saat append di akhir
  var neededMax = insertAt + rows.length - 1;
  var currentMax = liveSheet.getMaxRows();
  if (neededMax > currentMax) {
    liveSheet.insertRowsAfter(currentMax, neededMax - currentMax);
  }

  var n = rows.length;
  // Set format SEBELUM setValues agar Google Sheets tidak mengubah teks C:D menjadi angka
  liveSheet.getRange(insertAt, 1, n, 2).setNumberFormat('yyyy-mm-dd');
  liveSheet.getRange(insertAt, 3, n, 2).setNumberFormat('@');
  liveSheet.getRange(insertAt, 6, n, 5).setNumberFormat('0');
  liveSheet.getRange(insertAt, 12, n, 1).setNumberFormat('0');

  liveSheet.getRange(insertAt, 1, n, 17).setValues(rows);
}

// ---------------------------------------------------------------------------
// Logging & Notification
// ---------------------------------------------------------------------------

function tdAppendLog_(liveSs, mode, dates, status, readCnt, replacedCnt, writtenCnt, revenue, dupCnt, elapsedMs, note) {
  var logSheet = liveSs.getSheetByName(TD_CONFIG.LOG_SHEET_NAME);
  if (!logSheet) {
    logSheet = liveSs.insertSheet(TD_CONFIG.LOG_SHEET_NAME);
    var headers = [
      'Waktu Eksekusi (WIB)', 'Mode', 'Tanggal Disync', 'Status',
      'Baris Dibaca (Admin)', 'Baris Lama Dihapus', 'Baris Baru Ditulis',
      'Total Penerimaan (Rp)', 'Duplikat Dibuang', 'Durasi (dtk)', 'Catatan'
    ];
    logSheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    logSheet.setFrozenRows(1);
    logSheet.getRange(1, 1, 1, headers.length)
      .setFontWeight('bold')
      .setBackground('#1F2937')
      .setFontColor('#FFFFFF');
  }
  var nowWib = Utilities.formatDate(new Date(), TD_CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
  var row = [
    nowWib,
    mode,
    (dates && dates.length) ? dates.join(', ') : '-',
    status,
    readCnt,
    replacedCnt,
    writtenCnt,
    revenue,
    dupCnt,
    Math.round(elapsedMs / 100) / 10,
    note || ''
  ];
  logSheet.appendRow(row);
  var r = logSheet.getLastRow();
  logSheet.getRange(r, 8).setNumberFormat('#,##0');
}

function tdNotifyError_(mode, dates, errMsg) {
  try {
    var email = Session.getEffectiveUser().getEmail();
    if (!email) return;
    MailApp.sendEmail({
      to: email,
      subject: '[TermiDash Sync] GAGAL (' + mode + ' — ' + (dates.join(', ') || '-') + ')',
      body: 'Sinkronisasi harian TermiDash gagal pada ' +
        Utilities.formatDate(new Date(), TD_CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss') + ' WIB.\n\n' +
        'Detail error:\n' + errMsg + '\n\n' +
        'Cek tab SYNC_LOG pada spreadsheet TermiDash Live Database 2026.'
    });
  } catch (e) {
    Logger.log('Gagal mengirim email notifikasi: ' + e);
  }
}

function tdFmtInt_(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function tdTryAlert_(msg) {
  try {
    SpreadsheetApp.getUi().alert(msg);
  } catch (e) {
    // Dipanggil dari editor Apps Script (tanpa UI aktif) — sudah di-log.
  }
}
