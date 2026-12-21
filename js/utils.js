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

/** Format number as full Indonesian currency (Rp 1.234.567) */
export function fmtIDRFull(val) {
  if (val == null || isNaN(val)) return 'Rp 0';
  return 'Rp ' + Math.round(val).toLocaleString('id-ID');
}

/** Format percentage with 1 decimal */
export function fmtPct(val) {
  if (val == null || isNaN(val)) return '0,0%';
  return val.toFixed(1).replace('.', ',') + '%';
}

/** Format YYYY-MM-DD to Indonesian readable date (21 Desember 2026) */
export function fmtDateID(dateStr) {
  if (!dateStr) return '—';
  const bulan = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  return `${parseInt(parts[2], 10)} ${bulan[parseInt(parts[1], 10) - 1] || ''} ${parts[0]}`;
}

/** Format YYYY-MM to Indonesian readable month (Desember 2026) */
export function fmtMonthID(monthStr) {
  if (!monthStr) return '—';
  const bulan = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const parts = monthStr.split('-');
  if (parts.length !== 2) return monthStr;
  return `${bulan[parseInt(parts[1], 10) - 1] || ''} ${parts[0]}`;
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

/** Shift a YYYY-MM-DD date string by deltaDays */
export function shiftDateStr(dateStr, deltaDays) {
  if (!dateStr) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return toDateStr(dt);
}

/**
 * Compute executive Key Insights from filtered data + full dataset for period comparison.
 * Returns structured insights for both Dashboard UI and PDF Executive Reports.
 */
export function computeKeyInsights(filteredData, allData, rangeFrom, rangeTo) {
  if (!filteredData || filteredData.length === 0) {
    return {
      cards: [],
      bullets: ['Tidak ada data pada rentang dan filter yang dipilih.'],
      meta: {}
    };
  }

  const totalRev = sum(filteredData, 'jumlah');
  const totalDocs = filteredData.length;
  const byDate = groupBy(filteredData, r => r.dateStr);
  const uniqueDates = Object.keys(byDate).sort();
  const numDays = uniqueDates.length;
  const avgDaily = numDays > 0 ? totalRev / numDays : 0;

  // 1. Period-over-Period Comparison (equal-length preceding window)
  const effectiveFrom = rangeFrom || uniqueDates[0];
  const effectiveTo = rangeTo || uniqueDates[uniqueDates.length - 1];
  const dFrom = new Date(effectiveFrom + 'T00:00:00');
  const dTo = new Date(effectiveTo + 'T00:00:00');
  const spanDays = Math.max(1, Math.round((dTo - dFrom) / 86400000) + 1);
  const prevTo = shiftDateStr(effectiveFrom, -1);
  const prevFrom = shiftDateStr(effectiveFrom, -spanDays);

  const selectedTypes = new Set(filteredData.map(r => r.docType));
  const prevData = (allData || []).filter(r =>
    r.dateStr >= prevFrom && r.dateStr <= prevTo && selectedTypes.has(r.docType)
  );
  const prevRev = sum(prevData, 'jumlah');
  const growthPct = prevRev > 0 ? pctChange(totalRev, prevRev) : null;

  // Overall dataset daily benchmark
  const allDays = new Set((allData || filteredData).map(r => r.dateStr)).size || 1;
  const overallAvgDaily = sum(allData || filteredData, 'jumlah') / allDays;
  const vsBenchPct = pctChange(avgDaily, overallAvgDaily);

  // 2. Dominant Doc Type & Highest Ticket
  const byType = groupBy(filteredData, r => r.docType);
  const typeStats = Object.entries(byType).map(([type, rows]) => {
    const rev = sum(rows, 'jumlah');
    return {
      type,
      count: rows.length,
      rev,
      share: totalRev > 0 ? (rev / totalRev) * 100 : 0,
      avg: rows.length > 0 ? rev / rows.length : 0,
    };
  }).sort((a, b) => b.rev - a.rev);
  const topType = typeStats[0];
  const highestTicket = [...typeStats].sort((a, b) => b.avg - a.avg)[0];

  // 3. Terminal T3 vs T2 Share
  const byLoc = groupBy(filteredData, r => r.lokasi || 'LAINNYA');
  const t3Rows = byLoc['T3'] || [];
  const t2Rows = byLoc['T2'] || [];
  const t3Rev = sum(t3Rows, 'jumlah');
  const t2Rev = sum(t2Rows, 'jumlah');
  const t3Share = totalRev > 0 ? (t3Rev / totalRev) * 100 : 0;
  const t2Share = totalRev > 0 ? (t2Rev / totalRev) * 100 : 0;

  // 4. Peak Day & Lowest Day
  const dayTotals = uniqueDates.map(d => ({
    date: d,
    rev: sum(byDate[d], 'jumlah'),
    count: byDate[d].length
  })).sort((a, b) => b.rev - a.rev);
  const peakDay = dayTotals[0];
  const lowDay = dayTotals[dayTotals.length - 1];

  // 5. Payment Channel & Bank Mix
  const byPay = groupBy(filteredData, r => r.keterangan || '-');
  const payStats = Object.entries(byPay).map(([channel, rows]) => {
    const rev = sum(rows, 'jumlah');
    return { channel, count: rows.length, rev, share: totalRev > 0 ? (rev / totalRev) * 100 : 0 };
  }).sort((a, b) => b.rev - a.rev);
  const topPay = payStats[0];

  const byBank = groupBy(filteredData.filter(r => r.bank && r.bank !== '-'), r => r.bank);
  const bankStats = Object.entries(byBank).map(([bank, rows]) => ({
    bank, count: rows.length, rev: sum(rows, 'jumlah')
  })).sort((a, b) => b.rev - a.rev);
  const topBank = bankStats[0];

  const splitRows = filteredData.filter(r => r.split > 0);
  const splitRev = sum(splitRows, 'jumlah');

  // Build 4 prominent executive insight cards
  const cards = [
    {
      tag: growthPct !== null ? 'PERTUMBUHAN PERIODE' : 'LAJU HARIAN VS BENCHMARK',
      tone: (growthPct !== null ? growthPct : (vsBenchPct || 0)) >= 0 ? 'positive' : 'negative',
      metric: growthPct !== null
        ? `${growthPct >= 0 ? '+' : ''}${growthPct.toFixed(1)}%`
        : (vsBenchPct !== null ? `${vsBenchPct >= 0 ? '+' : ''}${vsBenchPct.toFixed(1)}%` : fmtIDR(avgDaily)),
      title: growthPct !== null
        ? `vs ${spanDays} hari sebelumnya (${fmtIDR(prevRev)})`
        : `Rata-rata ${fmtIDR(avgDaily)}/hari (${numDays} hari aktif)`,
      detail: growthPct !== null
        ? `Rata-rata harian ${fmtIDR(avgDaily)} (${vsBenchPct >= 0 ? '+' : ''}${(vsBenchPct || 0).toFixed(1)}% vs rata-rata tahunan).`
        : `Total ${fmtNum(totalDocs)} dokumen tercatat pada periode terpilih.`
    },
    {
      tag: 'KONTRIBUTOR UTAMA',
      tone: 'accent',
      metric: `${topType.type} · ${topType.share.toFixed(1)}%`,
      title: `${fmtIDR(topType.rev)} dari ${fmtNum(topType.count)} dokumen`,
      detail: `Nilai rata-rata tertinggi pada ${highestTicket.type} (${fmtIDR(highestTicket.avg)}/dokumen).`
    },
    {
      tag: 'DISTRIBUSI TERMINAL',
      tone: 'info',
      metric: t3Rev >= t2Rev ? `T3 · ${t3Share.toFixed(1)}%` : `T2 · ${t2Share.toFixed(1)}%`,
      title: `T3: ${fmtIDR(t3Rev)} | T2: ${fmtIDR(t2Rev)}`,
      detail: `Volume ${fmtNum(t3Rows.length)} dok (T3) dibanding ${fmtNum(t2Rows.length)} dok (T2).`
    },
    {
      tag: 'PUNCAK & KANAL BAYAR',
      tone: 'neutral',
      metric: fmtIDR(peakDay.rev),
      title: `Puncak pada ${fmtDateID(peakDay.date)} (${fmtNum(peakDay.count)} dok)`,
      detail: `Kanal dominan ${topPay.channel} (${topPay.share.toFixed(1)}%)${topBank ? ` · Bank utama ${topBank.bank}` : ''}${splitRows.length > 0 ? ` · ${splitRows.length} split` : ''}.`
    }
  ];

  // Executive narrative bullets for PDF & quick copy
  const bullets = [
    `Total penerimaan periode ${fmtDateID(effectiveFrom)} s.d. ${fmtDateID(effectiveTo)} mencapai ${fmtIDRFull(totalRev)} dari ${fmtNum(totalDocs)} dokumen (${numDays} hari operasional, rata-rata ${fmtIDRFull(avgDaily)}/hari).`,
    growthPct !== null
      ? `Dibanding periode sebelumnya (${fmtDateID(prevFrom)} s.d. ${fmtDateID(prevTo)}: ${fmtIDRFull(prevRev)}), penerimaan ${growthPct >= 0 ? 'meningkat' : 'menurun'} sebesar ${Math.abs(growthPct).toFixed(1)}%.`
      : `Laju penerimaan harian periode ini berada ${vsBenchPct >= 0 ? 'di atas' : 'di bawah'} rata-rata harian tahunan (${fmtIDRFull(overallAvgDaily)}/hari) sebesar ${Math.abs(vsBenchPct || 0).toFixed(1)}%.`,
    `Kontributor terbesar berasal dari dokumen ${topType.type} sebesar ${fmtIDRFull(topType.rev)} (${topType.share.toFixed(1)}% dari total), sedangkan nilai rata-rata tertinggi per dokumen tercatat pada ${highestTicket.type} (${fmtIDRFull(highestTicket.avg)}/dok).`,
    `Distribusi lokasi: Terminal 3 menyumbang ${fmtIDRFull(t3Rev)} (${t3Share.toFixed(1)}%, ${fmtNum(t3Rows.length)} dok) dan Terminal 2F menyumbang ${fmtIDRFull(t2Rev)} (${t2Share.toFixed(1)}%, ${fmtNum(t2Rows.length)} dok).`,
    `Penerimaan harian tertinggi terjadi pada ${fmtDateID(peakDay.date)} sebesar ${fmtIDRFull(peakDay.rev)} (${fmtNum(peakDay.count)} dok), dan terendah pada ${fmtDateID(lowDay.date)} sebesar ${fmtIDRFull(lowDay.rev)} (${fmtNum(lowDay.count)} dok).`,
    `Kanal pembayaran utama adalah ${topPay.channel} (${topPay.share.toFixed(1)}% / ${fmtIDRFull(topPay.rev)})${topBank ? `, dengan bank penerima terbesar ${topBank.bank} (${fmtIDRFull(topBank.rev)})` : ''}${splitRows.length > 0 ? `. Terdapat ${splitRows.length} transaksi split payment senilai ${fmtIDRFull(splitRev)}.` : '.'}`
  ];

  return {
    cards,
    bullets,
    meta: {
      totalRev, totalDocs, numDays, avgDaily, prevRev, growthPct,
      effectiveFrom, effectiveTo, prevFrom, prevTo, spanDays,
      typeStats, topType, highestTicket, t3Rev, t2Rev, t3Share, t2Share,
      t3Count: t3Rows.length, t2Count: t2Rows.length,
      peakDay, lowDay, payStats, bankStats, splitRows, splitRev
    }
  };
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
