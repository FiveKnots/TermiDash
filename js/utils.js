// ============================================================
// FORMATTING FUNCTIONS
// ============================================================

/** Format number as Indonesian currency (IDR) */
export function fmtIDR(val) {
  if (val == null || isNaN(val)) return '—';
  
  if (val >= 1e9) {
    // Dipotong ke bawah 2 angka di belakang koma untuk Milyar
    const truncated = Math.floor((val / 1e9) * 100) / 100;
    return 'Rp ' + truncated.toFixed(2) + 'M';
  }
  
  if (val >= 1e6) {
    // Dipotong ke bawah 1 angka di belakang koma untuk Juta
    const truncated = Math.floor((val / 1e6) * 10) / 10;
    return 'Rp ' + truncated.toFixed(1) + 'jt';
  }
  
  // Pembulatan ke bawah untuk angka sisanya
  return 'Rp ' + Math.floor(val).toLocaleString('id-ID');
}

/** Format number with thousand separator */
export function fmtNum(val) {
  if (val == null || isNaN(val)) return '—';
  return Math.round(val).toLocaleString('id-ID');
}

// ============================================================
// DATE FUNCTIONS
// ============================================================

/** Parse date to YYYY-MM-DD string using local timezone */
export function toDateStr(d) {
  if (!d) return '';
  if (typeof d === 'string') return d.slice(0, 10);
  if (d instanceof Date) {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return '';
}

/** Get YYYY-MM string from date */
export function toMonthStr(d) { 
  return toDateStr(d).slice(0, 7); 
}

/** Get YYYY string from date */
export function toYearStr(d) { 
  return toDateStr(d).slice(0, 4); 
}

/** Get today's date as YYYY-MM-DD */
export function today() { 
  return toDateStr(new Date()); 
}

/** Get last N distinct date values from data (sorted desc) */
export function lastNDates(data, n) {
  const dates = [...new Set(data.map(r => toDateStr(r.date)))].sort().reverse();
  return dates.slice(0, n).reverse();
}

/** Get last N months (YYYY-MM) prior to most recent month in data */
export function lastNMonths(data, n) {
  const months = [...new Set(data.map(r => toMonthStr(r.date)))].sort();
  return months.slice(-n);
}

// ============================================================
// MATH & ARRAY FUNCTIONS
// ============================================================

/** Compute delta percentage */
export function pctChange(cur, prev) {
  if (!prev || prev === 0) return null;
  return ((cur - prev) / Math.abs(prev)) * 100;
}

/** Render a delta badge (HTML string) */
export function deltaBadge(cur, prev) {
  const pct = pctChange(cur, prev);
  if (pct === null) return '<span class="compare-delta delta-flat">—</span>';
  const sign = pct >= 0 ? '+' : '';
  const cls = pct >= 0 ? 'delta-up' : 'delta-down';
  const arrow = pct >= 0 ? '▲' : '▼';
  return `<span class="compare-delta ${cls}">${arrow} ${sign}${pct.toFixed(1)}%</span>`;
}

/** Sum a field in an array of records */
export function sum(arr, field) {
  return arr.reduce((s, r) => s + (r[field] || 0), 0);
}

/** Group records by a key function */
export function groupBy(arr, keyFn) {
  return arr.reduce((acc, r) => {
    const k = keyFn(r);
    if (!acc[k]) acc[k] = [];
    acc[k].push(r);
    return acc;
  }, {});
}

// ============================================================
// PARSER FUNCTIONS
// ============================================================

/** Parse numeric values cleanly from plain numbers or Indonesian Rp strings */
export function parseAmount(val) {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  if (val == null) return 0;
  const s = val.toString().trim();
  if (!s || s === '-') return 0;
  // Fast path for plain numbers (e.g. "7499000" or "7499000.5")
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  // Indonesian currency format (e.g. "Rp19.236.000,00" or "Rp7.499.000")
  const cleaned = s.replace(/^Rp\.?\s*/i, '').replace(/\./g, '').replace(',', '.');
  const num = parseFloat(cleaned);
  return isNaN(num) ? 0 : num;
}

/** Parse dates without UTC-vs-local off-by-one shifts */
export function parseDateValue(raw) {
  if (!raw) return null;
  if (raw instanceof Date) {
    return isNaN(raw) ? null : new Date(raw.getFullYear(), raw.getMonth(), raw.getDate());
  }
  if (typeof raw === 'number') {
    const utcMs = Math.round((raw - 25569) * 86400 * 1000);
    const d = new Date(utcMs);
    return isNaN(d) ? null : new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  const s = raw.toString().trim();
  if (!s) return null;

  // ISO YYYY-MM-DD (or YYYY-MM-DDTHH:mm:ss)
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (isoMatch) {
    return new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
  }

  // Slash dates: support both DD/MM/YYYY and M/D/YYYY
  const slashMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (slashMatch) {
    const a = Number(slashMatch[1]);
    const b = Number(slashMatch[2]);
    const y = Number(slashMatch[3]);
    // If first part > 12 it is definitely DD/MM/YYYY; default slash strings in ID datasets to DD/MM/YYYY unless second > 12
    const day = b > 12 ? b : a;
    const month = b > 12 ? a : b;
    return new Date(y, month - 1, day);
  }

  const fallback = new Date(s);
  return isNaN(fallback) ? null : fallback;
}

/**
 * Parse an array of raw row objects from SheetJS into normalized records.
 * Handles column name mapping for the cleaned 17-column TermiDash live database.
 */
export function parseRows(rows) {
  if (!rows || rows.length === 0) return [];

  const out = [];
  for (const row of rows) {
    // Try different possible column name variations
    const dateRaw = row['Tgl Laporan'] || row['Tanggal Laporan'] || row['tanggal_laporan'] || row['Date'] || row['date'];
    const docDateRaw = row['Tgl Dokumen'] || row['Tanggal Dokumen'] || '';
    const docType = (row['Jenis Dokumen'] || row['jenis_dokumen'] || row['DocType'] || '').toString().trim().toUpperCase();
    const docNum = (row['Nomor Dokumen'] || row['nomor_dokumen'] || row['DocNumber'] || '').toString().trim();
    const bppm = (row['Nomor BPPM/BILLING'] || row['nomor_bppm'] || '').toString().trim();
    const bm = parseAmount(row['BM']);
    const ppn = parseAmount(row['PPN']);
    const pph = parseAmount(row['PPH']);
    const bk = parseAmount(row['BK']);
    const split = parseAmount(row['Split']);
    const jenisSplit = (row['Jenis Split'] || '').toString().trim();
    const jumlah = parseAmount(row['Jumlah']);
    const bank = (row['Bank'] || '').toString().trim();
    const petugas = (row['Petugas Penetapan'] || '').toString().trim();
    const admin = (row['Admin Input'] || '').toString().trim();
    const keterangan = (row['Keterangan'] || row['Keterangan '] || '').toString().trim();
    const lokasi = (row['Lokasi'] || '').toString().trim();

    const dateObj = parseDateValue(dateRaw);
    if (!dateObj || isNaN(dateObj)) continue; // Skip rows with invalid date
    if (!docType) continue;

    const docDateObj = parseDateValue(docDateRaw);

    out.push({
      date: dateObj,
      dateStr: toDateStr(dateObj),
      docDateStr: docDateObj ? toDateStr(docDateObj) : '',
      monthStr: toMonthStr(dateObj),
      yearStr: toYearStr(dateObj),
      docType,
      docNum,
      bppm,
      bm,
      ppn,
      pph,
      bk,
      split,
      jenisSplit,
      jumlah,
      bank,
      petugas,
      admin,
      keterangan,
      lokasi,
    });
  }
  return out;
}
