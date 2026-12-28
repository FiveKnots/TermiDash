// ============================================================
// IMEI DATA PARSER, DEDUP MERGE, ANALYTICS & INDEXEDDB STORE
// Supports multi-sheet Excel exports (.xlsx/.xls) and CSV files
// containing DATA REKAM IMEI and/or DATA PENETAPAN REGIM.
// Pure functions are exported for Node.js unit testing.
// ============================================================

const DB_NAME = 'termidash_imei_db_v1';
const DB_VERSION = 1;
const STORE_NAME = 'datasets';
const DATASET_KEY = 'active_imei_dataset';

// ============================================================
// DATE, DATETIME & NUMBER NORMALIZERS
// ============================================================

const pad2 = (n) => (n < 10 ? '0' + n : String(n));

/**
 * Parse DD-MM-YYYY, YYYY-MM-DD, Date object, or Excel serial date -> 'YYYY-MM-DD'
 */
export const parseImeiDate = (val) => {
  if (val === null || val === undefined || val === '') return '';
  if (val instanceof Date && !isNaN(val.getTime())) {
    return `${val.getFullYear()}-${pad2(val.getMonth() + 1)}-${pad2(val.getDate())}`;
  }
  if (typeof val === 'number' && val > 20000 && val < 80000) {
    const dt = new Date(Math.round((val - 25569) * 86400 * 1000));
    if (!isNaN(dt.getTime())) {
      return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
    }
  }
  const s = String(val).trim();
  if (!s) return '';
  // ISO: YYYY-MM-DD...
  const mIso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (mIso) return `${mIso[1]}-${pad2(+mIso[2])}-${pad2(+mIso[3])}`;
  // ID format: DD-MM-YYYY...
  const mId = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (mId) return `${mId[3]}-${pad2(+mId[2])}-${pad2(+mId[1])}`;
  return '';
};

/**
 * Parse DD-MM-YYYY HH:MM:SS or YYYY-MM-DD HH:MM:SS or Excel serial -> epoch ms (or 0)
 */
export const parseImeiTimestamp = (val) => {
  if (val === null || val === undefined || val === '') return 0;
  if (val instanceof Date && !isNaN(val.getTime())) return val.getTime();
  if (typeof val === 'number' && val > 20000 && val < 80000) {
    return Math.round((val - 25569) * 86400 * 1000);
  }
  const s = String(val).trim();
  if (!s) return 0;

  let m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (m) {
    return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  }
  m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (m) {
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  }
  return 0;
};

export const parseImeiNum = (val) => {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (val === null || val === undefined || val === '') return 0;
  const s = String(val).replace(/[^\d.,-]/g, '').trim();
  if (!s) return 0;
  if (/^-?\d+\.\d+$/.test(s)) return Number(s) || 0;
  if (/^-?\d+,\d{1,2}$/.test(s)) return Number(s.replace(',', '.')) || 0;
  return Number(s.replace(/[.,]/g, '')) || 0;
};

const cleanStr = (v, fallback = '') => {
  if (v === null || v === undefined) return fallback;
  const s = String(v).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s || fallback;
};

const normHeaderKey = (k) => String(k || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const buildColLookup = (row) => {
  const map = new Map();
  for (const key of Object.keys(row || {})) {
    map.set(normHeaderKey(key), row[key]);
  }
  return (...aliases) => {
    for (const a of aliases) {
      if (map.has(a)) {
        const v = map.get(a);
        if (v !== undefined && v !== null && String(v).trim() !== '') return v;
      }
    }
    return '';
  };
};

export const IMEI_REKAM_HEADERS = [
  'kodeKantor', 'nomorDokumen', 'tanggalDokumen', 'paspor', 'waktuRekam',
  'qrCode', 'nipPetugas', 'namaPetugas', 'status', 'kodeKantorPeneliti',
  'hkt1', 'hkt2', 'statusPenelitian',
];

export const IMEI_PENETAPAN_HEADERS = [
  'Kode Kantor', 'Qr Code', 'Nomor Identitas', 'Nama Lengkap', 'Kode Negara',
  'No Voyage', 'NIP Petugas', 'Nama Petugas', 'No Penyelesaian', 'Tanggal Penyelesaian',
  'Waktu Kedatangan', 'Waktu Rekam', 'Waktu Penetapan', 'HS Code', 'Merk/Tipe HKT',
  'Storage', 'RAM', 'Status Registrasi', 'FOB', 'Kode Kurs', 'NDPBM',
  'Nilai Pembebasan (USD)', 'Jenis Pembebasan', 'Harga Penetapan Petugas (USD)',
  'Harga Referensi (USD)', 'BM (Rp)', 'PPN (Rp)', 'PPh (Rp)', 'Total Pungutan (Rp)',
];

const isoToIdDate = (iso) => {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(iso || '');
};

const blankDash = (v) => {
  const s = String(v ?? '').trim();
  return s === '-' ? '' : s;
};

/**
 * Convert a normalized Rekam row back into the exact 13-column array expected
 * by DATA REKAM IMEI in Google Sheets / ImeiApiProxy.gs.
 */
export const rekamRowToSheetArray = (r) => [
  blankDash(r?.kodeKantor) || '050100',
  blankDash(r?.noDok),
  isoToIdDate(r?.dateStr),
  blankDash(r?.paspor),
  blankDash(r?.waktuRekam),
  blankDash(r?.qrCode),
  blankDash(r?.nipPetugas),
  blankDash(r?.namaPetugas),
  blankDash(r?.statusAwal),
  blankDash(r?.kodeKantorPeneliti),
  blankDash(r?.hkt1),
  blankDash(r?.hkt2),
  blankDash(r?.statusPenelitian),
];

/**
 * Convert a normalized Penetapan row back into the exact 29-column array expected
 * by DATA PENETAPAN REGIM in Google Sheets / ImeiApiProxy.gs.
 */
export const penetapanRowToSheetArray = (p) => [
  blankDash(p?.kodeKantor) || '050100',
  blankDash(p?.qrCode),
  blankDash(p?.identitas),
  blankDash(p?.nama),
  blankDash(p?.kodeNegara),
  blankDash(p?.noVoyage),
  blankDash(p?.nipPetugas),
  blankDash(p?.namaPetugas),
  blankDash(p?.noPenyelesaian),
  isoToIdDate(p?.dateStr),
  blankDash(p?.waktuKedatangan),
  blankDash(p?.waktuRekam),
  blankDash(p?.waktuPenetapan),
  blankDash(p?.hsCode) || '85171300',
  blankDash(p?.merkTipe),
  blankDash(p?.storage),
  blankDash(p?.ram),
  blankDash(p?.statusReg),
  p?.fob ? Number(p.fob) : '',
  blankDash(p?.kodeKurs) || 'USD',
  p?.ndpbm ? Number(p.ndpbm) : '',
  p?.nilaiPembebasanUsd ? Number(p.nilaiPembebasanUsd) : '',
  blankDash(p?.jenisPembebasan),
  p?.hargaPetugasUsd ? Number(p.hargaPetugasUsd) : '',
  blankDash(p?.hargaRefStatus),
  Number(p?.bm || 0),
  Number(p?.ppn || 0),
  Number(p?.pph || 0),
  Number(p?.totalPungutan || 0),
];

/**
 * Convert positional row arrays returned by ImeiApiProxy.gs fetch_bundle
 * into header-keyed objects consumable by normalizeRekamRows/normalizePenetapanRows.
 */
export const sheetArraysToObjects = (headers, rows) => {
  const out = [];
  const hdrs = headers || [];
  for (const arr of (rows || [])) {
    if (!Array.isArray(arr)) continue;
    const obj = {};
    for (let i = 0; i < hdrs.length; i++) {
      obj[hdrs[i]] = arr[i] !== undefined && arr[i] !== null ? arr[i] : '';
    }
    out.push(obj);
  }
  return out;
};

// ============================================================
// SHEET TYPE AUTO-DETECTION & ROW NORMALIZATION
// ============================================================

export const detectImeiSheetKind = (sheetName, sampleRow) => {
  const nm = String(sheetName || '').toLowerCase();
  const keys = new Set(Object.keys(sampleRow || {}).map(normHeaderKey));

  if (
    keys.has('nopenyelesaian') ||
    keys.has('merktipehkt') ||
    keys.has('hargapenetapanpetugasusd') ||
    keys.has('totalpungutanrp') ||
    keys.has('statusregistrasi')
  ) {
    return 'penetapan';
  }
  if (
    keys.has('hkt1') ||
    keys.has('statuspenelitian') ||
    keys.has('kodekantorpeneliti') ||
    (keys.has('nomordokumen') && keys.has('paspor'))
  ) {
    return 'rekam';
  }
  if (keys.has('keterangan') && keys.has('jumlah')) {
    return 'rekap';
  }

  if (nm.includes('penetapan') || nm.includes('regim')) return 'penetapan';
  if (nm.includes('rekam')) return 'rekam';
  if (nm.includes('rekap')) return 'rekap';
  return 'unknown';
};

export const normalizeRekamRows = (rawRows) => {
  const out = [];
  for (const r of (rawRows || [])) {
    const get = buildColLookup(r);
    const qrCode = cleanStr(get('qrcode', 'qr'));
    const noDok = cleanStr(get('nomordokumen', 'nodokumen', 'nodok'));
    const paspor = cleanStr(get('paspor', 'nomoridentitas', 'identitas')).toUpperCase();
    const hkt1 = cleanStr(get('hkt1', 'merktipehkt')).toUpperCase();
    if (!qrCode && !noDok && !paspor && !hkt1) continue;

    const dateStr = parseImeiDate(get('tanggaldokumen', 'tanggal', 'wakturekam'));
    const waktuRekam = cleanStr(get('wakturekam'));
    const statusAwal = cleanStr(get('status', 'statusawal')).toUpperCase();
    const statusPenelitian = cleanStr(get('statuspenelitian')).toUpperCase();
    const hkt2 = cleanStr(get('hkt2')).toUpperCase();
    const nipPetugas = cleanStr(get('nippetugas'));
    const namaPetugas = cleanStr(get('namapetugas'), '-').toUpperCase();
    const kodeKantor = cleanStr(get('kodekantor'), '050100');
    const kodeKantorPeneliti = cleanStr(get('kodekantorpeneliti'));

    // Effective final status for funnel reporting
    let finalStatus = statusPenelitian;
    if (!finalStatus) {
      finalStatus = statusAwal === 'PEMBEBASAN' ? 'PEMBEBASAN' : 'PENDING';
    }

    const deviceCount = (hkt1 ? 1 : 0) + (hkt2 ? 1 : 0);
    const dedupKey = qrCode || `${noDok}|${paspor}|${dateStr}`;

    out.push({
      key: dedupKey,
      kodeKantor,
      noDok: noDok || '-',
      dateStr,
      waktuRekam,
      qrCode: qrCode || '-',
      paspor: paspor || '-',
      nipPetugas,
      namaPetugas,
      statusAwal: statusAwal || '-',
      kodeKantorPeneliti,
      hkt1: hkt1 || '-',
      hkt2,
      statusPenelitian,
      finalStatus,
      deviceCount: deviceCount || 1,
      searchBlob: `${noDok} ${qrCode} ${paspor} ${namaPetugas} ${hkt1} ${hkt2} ${statusAwal} ${statusPenelitian}`.toLowerCase(),
    });
  }
  return out;
};

export const normalizePenetapanRows = (rawRows) => {
  const out = [];
  // Track per-QR occurrence index within this import batch so twin devices
  // under the same QR code (e.g. 2x iPhone 13 128GB) are preserved cleanly!
  const occCounter = new Map();

  for (const r of (rawRows || [])) {
    const get = buildColLookup(r);
    const qrCode = cleanStr(get('qrcode', 'qr'));
    const identitas = cleanStr(get('nomoridentitas', 'paspor', 'identitas')).toUpperCase();
    const merkTipe = cleanStr(get('merktipehkt', 'hkt1', 'merktipe')).toUpperCase();
    if (!qrCode && !identitas && !merkTipe) continue;

    const noPenyelesaian = cleanStr(get('nopenyelesaian', 'nodokumen'));
    const tglPenyelesaian = parseImeiDate(get('tanggalpenyelesaian', 'waktupenetapan'));
    const waktuRekam = cleanStr(get('wakturekam'));
    const waktuPenetapan = cleanStr(get('waktupenetapan'));
    const waktuKedatangan = cleanStr(get('waktukedatangan'));
    const dateStr = tglPenyelesaian || parseImeiDate(waktuRekam) || parseImeiDate(waktuKedatangan);

    const statusRaw = cleanStr(get('statusregistrasi', 'statuspenelitian', 'status')).toUpperCase();
    const statusReg = statusRaw || 'PENDING';
    const storage = cleanStr(get('storage')).toUpperCase().replace(/\s+/g, '');
    const ram = cleanStr(get('ram')).toUpperCase();
    const hsCode = cleanStr(get('hscode'), '85171300');
    const nama = cleanStr(get('namalengkap', 'nama'), '-').toUpperCase();
    const kodeNegara = cleanStr(get('kodenegara', 'kebangsaan'), '-').toUpperCase();
    const noVoyage = cleanStr(get('novoyage', 'noflight', 'flight'), '-').toUpperCase();
    const nipPetugas = cleanStr(get('nippetugas'));
    const namaPetugas = cleanStr(get('namapetugas'), '-').toUpperCase();

    const fob = parseImeiNum(get('fob'));
    const kodeKurs = cleanStr(get('kodekurs'), 'USD').toUpperCase();
    const ndpbm = parseImeiNum(get('ndpbm'));
    const nilaiPembebasanUsd = parseImeiNum(get('nilaipembebasanusd', 'nilaipembebasan'));
    const jenisPembebasan = cleanStr(get('jenispembebasan'));
    const hargaPetugasUsd = parseImeiNum(get('hargapenetapanpetugasusd', 'hargapenetapanpetugas'));
    const hargaRefStatus = cleanStr(get('hargareferensiusd', 'hargareferensi')).toUpperCase() || 'TIDAK ADA REFERENSI HARGA';

    const bm = Math.round(parseImeiNum(get('bmrp', 'bm')));
    const ppn = Math.round(parseImeiNum(get('ppnrp', 'ppn')));
    const pph = Math.round(parseImeiNum(get('pphrp', 'pph')));
    const totalPungutan = Math.round(parseImeiNum(get('totalpungutanrp', 'totalpungutan')));

    // Compute SLA minutes (Waktu Penetapan - Waktu Rekam) when valid & within 24h
    let slaMinutes = null;
    const tRek = parseImeiTimestamp(waktuRekam);
    const tPen = parseImeiTimestamp(waktuPenetapan);
    if (tRek > 0 && tPen >= tRek) {
      const diffMin = (tPen - tRek) / 60000;
      if (diffMin <= 1440) slaMinutes = Math.round(diffMin * 10) / 10;
    }

    const baseSig = `${qrCode || noPenyelesaian || identitas}|${merkTipe}|${storage}|${fob}`;
    const occ = occCounter.get(baseSig) || 0;
    occCounter.set(baseSig, occ + 1);

    const docGroupKey = qrCode || noPenyelesaian || `${identitas}|${dateStr}|${waktuRekam}`;

    out.push({
      key: `${baseSig}#${occ}`,
      docGroupKey,
      kodeKantor: cleanStr(get('kodekantor'), '050100'),
      qrCode: qrCode || '-',
      identitas: identitas || '-',
      nama,
      kodeNegara,
      noVoyage,
      nipPetugas,
      namaPetugas,
      noPenyelesaian: noPenyelesaian || '-',
      dateStr,
      waktuKedatangan,
      waktuRekam,
      waktuPenetapan,
      slaMinutes,
      hsCode,
      merkTipe: merkTipe || '-',
      storage: storage || '-',
      ram,
      statusReg,
      fob,
      kodeKurs,
      ndpbm,
      nilaiPembebasanUsd,
      jenisPembebasan,
      isPmi: jenisPembebasan.toLowerCase().includes('migran'),
      hargaPetugasUsd,
      hargaRefStatus,
      bm,
      ppn,
      pph,
      totalPungutan,
      searchBlob: `${qrCode} ${identitas} ${nama} ${noVoyage} ${noPenyelesaian} ${merkTipe} ${storage} ${namaPetugas} ${statusReg} ${hargaRefStatus} ${jenisPembebasan}`.toLowerCase(),
    });
  }
  return out;
};

// ============================================================
// MERGE & DEDUPLICATION (Multi-period Daily / Weekly / Monthly)
// ============================================================

export const mergeImeiDatasets = (existing, incoming, mode = 'merge') => {
  if (mode === 'replace') {
    return {
      rekam: (incoming.rekam || []).slice(),
      penetapan: (incoming.penetapan || []).slice(),
      stats: {
        rekamAdded: (incoming.rekam || []).length,
        rekamUpdated: 0,
        penetapanAdded: (incoming.penetapan || []).length,
        penetapanUpdated: 0,
      },
    };
  }

  const rekamMap = new Map();
  for (const r of (existing.rekam || [])) rekamMap.set(r.key, r);
  let rekamAdded = 0;
  let rekamUpdated = 0;
  for (const r of (incoming.rekam || [])) {
    if (rekamMap.has(r.key)) {
      // Keep the record that has statusPenelitian filled if older one was pending
      const prev = rekamMap.get(r.key);
      if (!prev.statusPenelitian && r.statusPenelitian) {
        rekamMap.set(r.key, r);
        rekamUpdated++;
      } else if (r.statusPenelitian || !prev.statusPenelitian) {
        rekamMap.set(r.key, r);
        rekamUpdated++;
      }
    } else {
      rekamMap.set(r.key, r);
      rekamAdded++;
    }
  }

  const penMap = new Map();
  for (const p of (existing.penetapan || [])) penMap.set(p.key, p);
  let penetapanAdded = 0;
  let penetapanUpdated = 0;
  for (const p of (incoming.penetapan || [])) {
    if (penMap.has(p.key)) {
      penMap.set(p.key, p);
      penetapanUpdated++;
    } else {
      penMap.set(p.key, p);
      penetapanAdded++;
    }
  }

  return {
    rekam: Array.from(rekamMap.values()),
    penetapan: Array.from(penMap.values()),
    stats: { rekamAdded, rekamUpdated, penetapanAdded, penetapanUpdated },
  };
};

// ============================================================
// EXECUTIVE ANALYTICS ENGINE (Deduplicated per QR Code!)
// ============================================================

export const computeImeiAnalytics = (rekamRows, penetapanRows) => {
  const rekam = rekamRows || [];
  const penetapan = penetapanRows || [];

  // 1. Rekam Funnel & Device Count
  let totalHktRekam = 0;
  let rekamBebasLangsung = 0;
  let rekamPenelitian = 0;
  let rekamHasilBebas = 0;
  let rekamHasilBilling = 0;
  let rekamHasilBppm = 0;
  let rekamPending = 0;
  const rekamByDate = new Map();
  const rekamByOfficer = new Map();
  const deviceCountsRekam = new Map();

  for (const r of rekam) {
    totalHktRekam += r.deviceCount || 1;
    if (r.statusAwal === 'PEMBEBASAN') {
      rekamBebasLangsung++;
    } else {
      rekamPenelitian++;
      if (r.statusPenelitian === 'PEMBEBASAN') rekamHasilBebas++;
      else if (r.statusPenelitian === 'BILLING') rekamHasilBilling++;
      else if (r.statusPenelitian === 'BPPM') rekamHasilBppm++;
      else rekamPending++;
    }

    if (r.dateStr) {
      let d = rekamByDate.get(r.dateStr);
      if (!d) { d = { date: r.dateStr, regCount: 0, hktCount: 0, pungutan: 0 }; rekamByDate.set(r.dateStr, d); }
      d.regCount++;
      d.hktCount += r.deviceCount || 1;
    }

    if (r.namaPetugas && r.namaPetugas !== '-') {
      let o = rekamByOfficer.get(r.namaPetugas);
      if (!o) {
        o = { name: r.namaPetugas, nip: r.nipPetugas, rekamCount: 0, penQrSet: new Set(), penHkt: 0, billingQrSet: new Set(), underRef: 0, pungutan: 0, slas: [] };
        rekamByOfficer.set(r.namaPetugas, o);
      }
      o.rekamCount++;
      if (!o.nip && r.nipPetugas) o.nip = r.nipPetugas;
    }

    if (r.hkt1 && r.hkt1 !== '-') deviceCountsRekam.set(r.hkt1, (deviceCountsRekam.get(r.hkt1) || 0) + 1);
    if (r.hkt2) deviceCountsRekam.set(r.hkt2, (deviceCountsRekam.get(r.hkt2) || 0) + 1);
  }

  // 2. Penetapan REGIM — DEDUPLICATE PUNGUTAN PER UNIQUE QR CODE!
  const seenTaxDocs = new Map(); // docGroupKey -> { bm, ppn, pph, totalPungutan, dateStr, statusReg, officer }
  const refStatusCounts = {
    SAMA: 0,
    LEBIH_BESAR: 0,
    LEBIH_KECIL: 0,
    TIDAK_ADA: 0,
  };
  const regStatusCounts = { PEMBEBASAN: 0, BILLING: 0, BPPM: 0, PENDING: 0 };
  let priceOver500 = 0;
  let priceUnderOrEq500 = 0;
  let pmiDevices = 0;
  const pmiQrSet = new Set();
  const deviceCountsPen = new Map();
  const voyageCounts = new Map();
  const countryCounts = new Map();
  const slaValues = [];
  const qrSlaSeen = new Set();

  for (const p of penetapan) {
    // Status registrasi (device level)
    if (p.statusReg === 'PEMBEBASAN') regStatusCounts.PEMBEBASAN++;
    else if (p.statusReg === 'BILLING') regStatusCounts.BILLING++;
    else if (p.statusReg === 'BPPM') regStatusCounts.BPPM++;
    else regStatusCounts.PENDING++;

    // Referensi harga compliance (device level)
    if (p.hargaRefStatus === 'SAMA DENGAN REFERENSI') refStatusCounts.SAMA++;
    else if (p.hargaRefStatus === 'LEBIH BESAR DARI REFERENSI') refStatusCounts.LEBIH_BESAR++;
    else if (p.hargaRefStatus === 'LEBIH KECIL DARI REFERENSI') refStatusCounts.LEBIH_KECIL++;
    else refStatusCounts.TIDAK_ADA++;

    // Price tier (> USD 500 vs <= USD 500)
    if (p.hargaPetugasUsd > 500) priceOver500++;
    else if (p.hargaPetugasUsd > 0) priceUnderOrEq500++;

    if (p.isPmi) {
      pmiDevices++;
      pmiQrSet.add(p.docGroupKey);
    }

    if (p.merkTipe && p.merkTipe !== '-') {
      deviceCountsPen.set(p.merkTipe, (deviceCountsPen.get(p.merkTipe) || 0) + 1);
    }
    if (p.noVoyage && p.noVoyage !== '-') {
      voyageCounts.set(p.noVoyage, (voyageCounts.get(p.noVoyage) || 0) + 1);
    }
    if (p.kodeNegara && p.kodeNegara !== '-') {
      const cNorm = p.kodeNegara === 'ID' ? 'IDN' : p.kodeNegara;
      countryCounts.set(cNorm, (countryCounts.get(cNorm) || 0) + 1);
    }

    // Deduplicate document-level pungutan & SLA per unique QR Code
    if (!seenTaxDocs.has(p.docGroupKey)) {
      seenTaxDocs.set(p.docGroupKey, {
        bm: p.bm,
        ppn: p.ppn,
        pph: p.pph,
        totalPungutan: p.totalPungutan,
        dateStr: p.dateStr,
        statusReg: p.statusReg,
        officer: p.namaPetugas,
      });
    } else {
      // Keep max in case first row was blank and second had tax values
      const prev = seenTaxDocs.get(p.docGroupKey);
      if (p.totalPungutan > prev.totalPungutan) {
        prev.bm = p.bm;
        prev.ppn = p.ppn;
        prev.pph = p.pph;
        prev.totalPungutan = p.totalPungutan;
      }
    }

    if (p.slaMinutes !== null && !qrSlaSeen.has(p.docGroupKey)) {
      qrSlaSeen.add(p.docGroupKey);
      slaValues.push(p.slaMinutes);
    }

    // Officer leaderboard (merge into rekamByOfficer map)
    if (p.namaPetugas && p.namaPetugas !== '-') {
      let o = rekamByOfficer.get(p.namaPetugas);
      if (!o) {
        o = { name: p.namaPetugas, nip: p.nipPetugas, rekamCount: 0, penQrSet: new Set(), penHkt: 0, billingQrSet: new Set(), underRef: 0, pungutan: 0, slas: [] };
        rekamByOfficer.set(p.namaPetugas, o);
      }
      if (!o.nip && p.nipPetugas) o.nip = p.nipPetugas;
      o.penHkt++;
      if (p.hargaRefStatus === 'LEBIH KECIL DARI REFERENSI') o.underRef++;
      if (!o.penQrSet.has(p.docGroupKey)) {
        o.penQrSet.add(p.docGroupKey);
        if (p.statusReg === 'BILLING' || p.statusReg === 'BPPM') o.billingQrSet.add(p.docGroupKey);
        if (p.slaMinutes !== null) o.slas.push(p.slaMinutes);
      }
    }
  }

  // Sum deduplicated revenue totals & distribute into daily trend and officers
  let totalBm = 0;
  let totalPpn = 0;
  let totalPph = 0;
  let totalPungutan = 0;
  let paidDocCount = 0;

  for (const doc of seenTaxDocs.values()) {
    totalBm += doc.bm;
    totalPpn += doc.ppn;
    totalPph += doc.pph;
    totalPungutan += doc.totalPungutan;
    if (doc.totalPungutan > 0) paidDocCount++;

    if (doc.dateStr) {
      let d = rekamByDate.get(doc.dateStr);
      if (!d) { d = { date: doc.dateStr, regCount: 0, hktCount: 0, pungutan: 0 }; rekamByDate.set(doc.dateStr, d); }
      d.pungutan += doc.totalPungutan;
      if (rekam.length === 0) d.regCount++;
    }

    if (doc.officer && doc.officer !== '-' && rekamByOfficer.has(doc.officer)) {
      rekamByOfficer.get(doc.officer).pungutan += doc.totalPungutan;
    }
  }

  // Fill hktCount on daily trend if only penetapan was uploaded
  if (rekam.length === 0) {
    for (const p of penetapan) {
      if (p.dateStr && rekamByDate.has(p.dateStr)) {
        rekamByDate.get(p.dateStr).hktCount++;
      }
    }
  }

  // SLA stats (median & average)
  slaValues.sort((a, b) => a - b);
  const medianSla = slaValues.length > 0 ? slaValues[Math.floor(slaValues.length / 2)] : null;
  const avgSla = slaValues.length > 0 ? Math.round((slaValues.reduce((s, v) => s + v, 0) / slaValues.length) * 10) / 10 : null;

  const hasRefCount = refStatusCounts.SAMA + refStatusCounts.LEBIH_BESAR + refStatusCounts.LEBIH_KECIL;
  const totalRefEvaluated = hasRefCount + refStatusCounts.TIDAK_ADA;

  // Prefer Rekam device counts when available (full 37k HKT), else Penetapan
  const activeDeviceMap = deviceCountsRekam.size > 0 ? deviceCountsRekam : deviceCountsPen;
  const topDevices = Array.from(activeDeviceMap.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const topVoyages = Array.from(voyageCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const topCountries = Array.from(countryCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const dailySeries = Array.from(rekamByDate.values()).sort((a, b) => a.date.localeCompare(b.date));

  const officers = Array.from(rekamByOfficer.values()).map(o => {
    const slas = o.slas.slice().sort((a, b) => a - b);
    const med = slas.length > 0 ? slas[Math.floor(slas.length / 2)] : null;
    return {
      name: o.name,
      nip: o.nip || '-',
      rekamCount: o.rekamCount,
      penQrCount: o.penQrSet.size,
      penHkt: o.penHkt,
      billingCount: o.billingQrSet.size,
      underRef: o.underRef,
      pungutan: o.pungutan,
      medianSla: med,
    };
  });

  return {
    totalRegistrations: rekam.length > 0 ? rekam.length : seenTaxDocs.size,
    totalHkt: totalHktRekam > 0 ? totalHktRekam : penetapan.length,
    totalPenetapanHkt: penetapan.length,
    uniquePenetapanQr: seenTaxDocs.size,
    rekamFunnel: {
      bebasLangsung: rekamBebasLangsung,
      penelitian: rekamPenelitian,
      hasilBebas: rekamHasilBebas,
      hasilBilling: rekamHasilBilling,
      hasilBppm: rekamHasilBppm,
      pending: rekamPending,
    },
    regStatusCounts,
    refStatusCounts,
    hasRefCount,
    totalRefEvaluated,
    hasRefPct: totalRefEvaluated > 0 ? (hasRefCount / totalRefEvaluated) * 100 : 0,
    underRefPct: hasRefCount > 0 ? (refStatusCounts.LEBIH_KECIL / hasRefCount) * 100 : 0,
    priceOver500,
    priceUnderOrEq500,
    pmiDevices,
    pmiQrCount: pmiQrSet.size,
    totalBm,
    totalPpn,
    totalPph,
    totalPungutan,
    paidDocCount,
    medianSla,
    avgSla,
    dailySeries,
    topDevices,
    topVoyages,
    topCountries,
    officers,
  };
};

// ============================================================
// BROWSER INDEXEDDB PERSISTENCE (Supports 100k+ rows cleanly)
// ============================================================

const openImeiDb = () => new Promise((resolve, reject) => {
  if (typeof indexedDB === 'undefined') {
    reject(new Error('IndexedDB tidak tersedia di browser ini.'));
    return;
  }
  const req = indexedDB.open(DB_NAME, DB_VERSION);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains(STORE_NAME)) {
      db.createObjectStore(STORE_NAME);
    }
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

export const saveImeiDatasetToDb = async (payload) => {
  const db = await openImeiDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(payload, DATASET_KEY);
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
};

export const loadImeiDatasetFromDb = async () => {
  try {
    const db = await openImeiDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(DATASET_KEY);
      req.onsuccess = () => { db.close(); resolve(req.result || null); };
      req.onerror = () => { db.close(); reject(req.error); };
    });
  } catch (_) {
    return null;
  }
};

export const clearImeiDatasetFromDb = async () => {
  try {
    const db = await openImeiDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(DATASET_KEY);
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  } catch (_) {
    return false;
  }
};
