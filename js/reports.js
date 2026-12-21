import {
  fmtIDR,
  fmtIDRFull,
  fmtNum,
  fmtDateID,
  fmtMonthID,
  sum,
  groupBy,
  computeKeyInsights,
} from './utils.js';

// ============================================================
// EXECUTIVE REPORT TEMPLATES METADATA
// ============================================================
export const REPORT_TEMPLATES = [
  {
    id: 'executive_summary',
    name: 'Ringkasan Eksekutif Pimpinan',
    shortName: 'Executive Summary',
    audience: 'Kepala Kantor / Kabid',
    badge: 'PALING POPULER',
    description:
      'Ringkasan menyeluruh untuk rapat pimpinan: KPI utama, pertumbuhan periode, Key Insights, proporsi jenis dokumen, komparasi Terminal T3 vs T2, kanal bayar, dan 5 hari puncak.',
    orientation: 'portrait',
  },
  {
    id: 'lph_periodic',
    name: 'Laporan Penerimaan Harian / Periodik (LPH)',
    shortName: 'LPH Periodik',
    audience: 'Seksi Penerimaan / Pimpinan',
    badge: 'OPERASIONAL',
    description:
      'Rekapitulasi penerimaan harian per tanggal laporan lengkap dengan rincian CD, IMEI, PIBK, EKSPOR, BM, PPN, PPH, BK, volume dokumen, serta total kumulatif.',
    orientation: 'landscape',
  },
  {
    id: 'tax_component',
    name: 'Komponen Pungutan & Tren Bulanan',
    shortName: 'Komponen Pajak',
    audience: 'Keuangan / Perencanaan',
    badge: 'FISKAL',
    description:
      'Analisis struktur penerimaan fiskal (BM, PPN, PPH, BK), nilai rata-rata per dokumen, pangsa per jenis dokumen, dan pergerakan tren bulanan.',
    orientation: 'landscape',
  },
  {
    id: 'terminal_performance',
    name: 'Performa Terminal (T3 vs T2F)',
    shortName: 'Terminal T3 vs T2',
    audience: 'Kepala Bidang / Operasional',
    badge: 'LOKASI',
    description:
      'Komparasi head-to-head Terminal 3 dan Terminal 2F: total penerimaan, volume dokumen, rata-rata per dokumen, serta matriks Lokasi x Jenis Dokumen & Kanal Bayar.',
    orientation: 'portrait',
  },
  {
    id: 'bank_reconciliation',
    name: 'Rekonsiliasi Bank, Kanal Bayar & Split',
    shortName: 'Rekonsiliasi Bank',
    audience: 'Bendahara / Audit Internal',
    badge: 'AUDIT',
    description:
      'Rekapitulasi metode pembayaran (NTPN, QRIS, EDC, TRANSFER, BILLING), distribusi Bank (MANDIRI, BRI), serta daftar lengkap transaksi Split Payment.',
    orientation: 'landscape',
  },
  {
    id: 'officer_workload',
    name: 'Beban Kerja Petugas & Admin Input',
    shortName: 'Produktivitas Tim',
    audience: 'Kasubbag / Kepala Seksi',
    badge: 'SDM / SHIFT',
    description:
      'Evaluasi produktivitas berdasarkan Petugas Penetapan (APBC vs PBC) dan Admin Input: jumlah dokumen, total nilai penerimaan, rata-rata harian, dan distribusi T3/T2.',
    orientation: 'portrait',
  },
];

// ============================================================
// DATA EXPORT: CSV & EXCEL (.XLSX)
// ============================================================

const EXPORT_COLUMNS = [
  { key: 'dateStr', label: 'Tgl Laporan' },
  { key: 'docDateStr', label: 'Tgl Dokumen' },
  { key: 'docNum', label: 'Nomor Dokumen' },
  { key: 'bppm', label: 'Nomor BPPM/BILLING' },
  { key: 'docType', label: 'Jenis Dokumen' },
  { key: 'bm', label: 'BM' },
  { key: 'ppn', label: 'PPN' },
  { key: 'pph', label: 'PPH' },
  { key: 'bk', label: 'BK' },
  { key: 'split', label: 'Split' },
  { key: 'jenisSplit', label: 'Jenis Split' },
  { key: 'jumlah', label: 'Jumlah' },
  { key: 'keterangan', label: 'Keterangan' },
  { key: 'petugas', label: 'Petugas Penetapan' },
  { key: 'bank', label: 'Bank' },
  { key: 'admin', label: 'Admin Input' },
  { key: 'lokasi', label: 'Lokasi' },
];

function csvEscape(val) {
  const s = val == null ? '' : String(val);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function exportDataToCSV(data, rangeTag = 'filtered') {
  if (!data || data.length === 0) {
    alert('Tidak ada data untuk diekspor pada rentang yang dipilih.');
    return;
  }

  const lines = [EXPORT_COLUMNS.map(c => csvEscape(c.label)).join(',')];
  for (const r of data) {
    lines.push(
      EXPORT_COLUMNS.map(c => {
        const val = c.key === 'split' ? (r.split > 0 ? r.split : '') : r[c.key];
        return csvEscape(val);
      }).join(',')
    );
  }

  // UTF-8 BOM so Microsoft Excel opens Indonesian CSV cleanly
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, `TermiDash_Data_${rangeTag}.csv`);
}

export function exportDataToXLSX(data, allData, options = {}) {
  if (!data || data.length === 0) {
    alert('Tidak ada data untuk diekspor pada rentang yang dipilih.');
    return;
  }
  if (!window.XLSX) {
    alert('Library SheetJS (XLSX) belum termuat.');
    return;
  }

  const { from = '', to = '', rangeTag = 'filtered' } = options;
  const wb = window.XLSX.utils.book_new();

  // Sheet 1: Ringkasan Eksekutif
  const insights = computeKeyInsights(data, allData, from, to);
  const totalBM = sum(data, 'bm');
  const totalPPN = sum(data, 'ppn');
  const totalPPH = sum(data, 'pph');
  const totalBK = sum(data, 'bk');
  const totalRev = sum(data, 'jumlah');

  const summaryRows = [
    ['KPU BEA DAN CUKAI TIPE C SOEKARNO-HATTA — RINGKASAN EKSPOR DATA'],
    [`Periode: ${fmtDateID(insights.meta.effectiveFrom)} s.d. ${fmtDateID(insights.meta.effectiveTo)}`],
    [`Diekspor pada: ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB`],
    [],
    ['RINGKASAN UTAMA', 'NILAI'],
    ['Total Penerimaan', totalRev],
    ['Total Dokumen', data.length],
    ['Hari Operasional', insights.meta.numDays],
    ['Rata-rata Harian', Math.round(insights.meta.avgDaily)],
    ['Total Bea Masuk (BM)', totalBM],
    ['Total PPN', totalPPN],
    ['Total PPH', totalPPH],
    ['Total Bea Keluar (BK)', totalBK],
    [],
    ['JENIS DOKUMEN', 'JUMLAH DOK', 'BM', 'PPN', 'PPH', 'BK', 'TOTAL PENERIMAAN', '% SHARE'],
  ];

  const byType = groupBy(data, r => r.docType);
  ['IMEI', 'PIBK', 'CD', 'EKSPOR'].forEach(t => {
    const rows = byType[t] || [];
    if (rows.length === 0) return;
    const rev = sum(rows, 'jumlah');
    summaryRows.push([
      t,
      rows.length,
      sum(rows, 'bm'),
      sum(rows, 'ppn'),
      sum(rows, 'pph'),
      sum(rows, 'bk'),
      rev,
      Number(((rev / (totalRev || 1)) * 100).toFixed(2)),
    ]);
  });

  summaryRows.push([], ['KEY INSIGHTS']);
  insights.bullets.forEach((b, i) => summaryRows.push([`${i + 1}.`, b]));

  const wsSummary = window.XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary['!cols'] = [{ wch: 24 }, { wch: 22 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 16 }, { wch: 22 }, { wch: 12 }];
  window.XLSX.utils.book_append_sheet(wb, wsSummary, 'Ringkasan');

  // Sheet 2: Detail Transaksi (17 kolom bersih)
  const detailAoA = [EXPORT_COLUMNS.map(c => c.label)];
  for (const r of data) {
    detailAoA.push(
      EXPORT_COLUMNS.map(c => (c.key === 'split' ? (r.split > 0 ? r.split : '') : r[c.key]))
    );
  }
  const wsDetail = window.XLSX.utils.aoa_to_sheet(detailAoA);
  wsDetail['!cols'] = [
    { wch: 12 }, { wch: 12 }, { wch: 28 }, { wch: 22 }, { wch: 12 },
    { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 14 },
    { wch: 24 }, { wch: 16 }, { wch: 12 }, { wch: 14 }, { wch: 12 },
    { wch: 14 }, { wch: 8 },
  ];
  window.XLSX.utils.book_append_sheet(wb, wsDetail, 'Detail Data');

  window.XLSX.writeFile(wb, `TermiDash_Export_${rangeTag}.xlsx`);
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================
// REPORT DATA MODEL BUILDER (Drives Live Preview + PDF + Copy)
// ============================================================

export function buildReportModel(templateId, filteredData, allData, options = {}) {
  const tpl = REPORT_TEMPLATES.find(t => t.id === templateId) || REPORT_TEMPLATES[0];
  const { from = '', to = '', location = 'ALL', docTypes = ['CD', 'IMEI', 'PIBK', 'EKSPOR'] } = options;

  const insights = computeKeyInsights(filteredData, allData, from, to);
  const m = insights.meta;
  const totalRev = m.totalRev || 0;
  const totalDocs = m.totalDocs || 0;
  const totalBM = sum(filteredData, 'bm');
  const totalPPN = sum(filteredData, 'ppn');
  const totalPPH = sum(filteredData, 'pph');
  const totalBK = sum(filteredData, 'bk');
  const avgDoc = totalDocs > 0 ? totalRev / totalDocs : 0;

  const periodLabel = m.effectiveFrom
    ? `${fmtDateID(m.effectiveFrom)} s.d. ${fmtDateID(m.effectiveTo)}`
    : '—';

  const filterSummary = `Dokumen: ${docTypes.join(', ')}  |  Lokasi: ${location === 'ALL' ? 'Semua Terminal (T3 & T2)' : `Terminal ${location}`}`;

  const kpis = [
    { label: 'Total Penerimaan', value: fmtIDRFull(totalRev), sub: `${fmtNum(totalDocs)} dokumen` },
    { label: 'Rata-rata / Hari', value: fmtIDRFull(m.avgDaily || 0), sub: `${m.numDays || 0} hari operasional` },
    { label: 'Rata-rata / Dokumen', value: fmtIDRFull(avgDoc), sub: `BM ${fmtIDR(totalBM)} · PPN ${fmtIDR(totalPPN)}` },
    {
      label: m.growthPct !== null && m.growthPct !== undefined ? 'Pertumbuhan Periode' : 'Kontributor Utama',
      value:
        m.growthPct !== null && m.growthPct !== undefined
          ? `${m.growthPct >= 0 ? '+' : ''}${m.growthPct.toFixed(1)}%`
          : m.topType ? `${m.topType.type} (${m.topType.share.toFixed(1)}%)` : '—',
      sub:
        m.growthPct !== null && m.growthPct !== undefined
          ? `vs periode sebelumnya (${fmtIDR(m.prevRev)})`
          : m.topType ? fmtIDR(m.topType.rev) : '—',
    },
  ];

  const sections = [];

  if (templateId === 'executive_summary') {
    // 1. Breakdown Jenis Dokumen
    const byType = groupBy(filteredData, r => r.docType);
    const typeRows = ['IMEI', 'PIBK', 'CD', 'EKSPOR']
      .map(t => {
        const rows = byType[t] || [];
        if (rows.length === 0) return null;
        const rev = sum(rows, 'jumlah');
        return [
          t,
          fmtNum(rows.length),
          fmtIDRFull(sum(rows, 'bm')),
          fmtIDRFull(sum(rows, 'ppn')),
          fmtIDRFull(sum(rows, 'pph')),
          fmtIDRFull(rev),
          `${((rev / (totalRev || 1)) * 100).toFixed(1)}%`,
        ];
      })
      .filter(Boolean);

    sections.push({
      heading: '1. Realisasi Penerimaan per Jenis Dokumen',
      columns: ['Jenis', 'Dokumen', 'BM', 'PPN', 'PPH', 'Total Penerimaan', 'Share'],
      alignRight: [1, 2, 3, 4, 5, 6],
      rows: typeRows,
      foot: ['TOTAL', fmtNum(totalDocs), fmtIDRFull(totalBM), fmtIDRFull(totalPPN), fmtIDRFull(totalPPH), fmtIDRFull(totalRev), '100.0%'],
    });

    // 2. Perbandingan Terminal
    const byLoc = groupBy(filteredData, r => r.lokasi || 'LAINNYA');
    const locRows = Object.entries(byLoc)
      .map(([loc, rows]) => {
        const rev = sum(rows, 'jumlah');
        return {
          rev,
          row: [
            loc === 'T3' ? 'Terminal 3 (T3)' : loc === 'T2' ? 'Terminal 2F (T2)' : loc,
            fmtNum(rows.length),
            `${((rows.length / (totalDocs || 1)) * 100).toFixed(1)}%`,
            fmtIDRFull(rev),
            `${((rev / (totalRev || 1)) * 100).toFixed(1)}%`,
            fmtIDRFull(rows.length ? rev / rows.length : 0),
          ],
        };
      })
      .sort((a, b) => b.rev - a.rev)
      .map(x => x.row);

    sections.push({
      heading: '2. Perbandingan Kontribusi Terminal',
      columns: ['Lokasi', 'Jumlah Dok.', '% Vol', 'Total Penerimaan', '% Rev', 'Rata-rata / Dok'],
      alignRight: [1, 2, 3, 4, 5],
      rows: locRows,
    });

    // 3. Kanal Pembayaran
    const payRows = (m.payStats || []).map(p => [
      p.channel,
      fmtNum(p.count),
      fmtIDRFull(p.rev),
      `${p.share.toFixed(1)}%`,
    ]);
    sections.push({
      heading: '3. Ringkasan Kanal Pembayaran',
      columns: ['Kanal Pembayaran', 'Jumlah Dok.', 'Total Penerimaan', 'Share'],
      alignRight: [1, 2, 3],
      rows: payRows,
    });

    // 4. Top 5 Hari Tertinggi
    const byDate = groupBy(filteredData, r => r.dateStr);
    const top5 = Object.entries(byDate)
      .map(([date, rows]) => ({ date, count: rows.length, rev: sum(rows, 'jumlah') }))
      .sort((a, b) => b.rev - a.rev)
      .slice(0, 5)
      .map((d, idx) => [
        `#${idx + 1}`,
        fmtDateID(d.date),
        fmtNum(d.count),
        fmtIDRFull(d.rev),
        fmtIDRFull(d.count ? d.rev / d.count : 0),
      ]);

    sections.push({
      heading: '4. Top 5 Hari Penerimaan Tertinggi',
      columns: ['Rank', 'Tanggal', 'Jumlah Dok.', 'Total Penerimaan', 'Rata-rata / Dok'],
      alignRight: [2, 3, 4],
      rows: top5,
    });
  } else if (templateId === 'lph_periodic') {
    const byDate = groupBy(filteredData, r => r.dateStr);
    const dates = Object.keys(byDate).sort();
    const dailyRows = dates.map(d => {
      const rows = byDate[d];
      const byT = groupBy(rows, r => r.docType);
      return [
        d,
        fmtNum(rows.length),
        fmtIDR(sum(byT['CD'] || [], 'jumlah')),
        fmtIDR(sum(byT['IMEI'] || [], 'jumlah')),
        fmtIDR(sum(byT['PIBK'] || [], 'jumlah')),
        fmtIDR(sum(byT['EKSPOR'] || [], 'jumlah')),
        fmtIDRFull(sum(rows, 'bm')),
        fmtIDRFull(sum(rows, 'ppn')),
        fmtIDRFull(sum(rows, 'pph')),
        fmtIDRFull(sum(rows, 'jumlah')),
      ];
    });
    const byAllT = groupBy(filteredData, r => r.docType);
    sections.push({
      heading: `Rekapitulasi Penerimaan Harian (${dates.length} Hari)`,
      columns: ['Tanggal', 'Dok.', 'CD', 'IMEI', 'PIBK', 'EKSPOR', 'BM', 'PPN', 'PPH', 'Grand Total'],
      alignRight: [1, 2, 3, 4, 5, 6, 7, 8, 9],
      rows: dailyRows,
      foot: [
        'TOTAL',
        fmtNum(totalDocs),
        fmtIDR(sum(byAllT['CD'] || [], 'jumlah')),
        fmtIDR(sum(byAllT['IMEI'] || [], 'jumlah')),
        fmtIDR(sum(byAllT['PIBK'] || [], 'jumlah')),
        fmtIDR(sum(byAllT['EKSPOR'] || [], 'jumlah')),
        fmtIDRFull(totalBM),
        fmtIDRFull(totalPPN),
        fmtIDRFull(totalPPH),
        fmtIDRFull(totalRev),
      ],
    });
  } else if (templateId === 'tax_component') {
    // 1. Komponen Pungutan per Jenis Dokumen
    const byType = groupBy(filteredData, r => r.docType);
    const rows1 = ['IMEI', 'PIBK', 'CD', 'EKSPOR']
      .map(t => {
        const rs = byType[t] || [];
        if (!rs.length) return null;
        const rev = sum(rs, 'jumlah');
        return [
          t,
          fmtNum(rs.length),
          fmtIDRFull(sum(rs, 'bm')),
          fmtIDRFull(sum(rs, 'ppn')),
          fmtIDRFull(sum(rs, 'pph')),
          fmtIDRFull(sum(rs, 'bk')),
          fmtIDRFull(rev),
          fmtIDRFull(rev / rs.length),
          `${((rev / (totalRev || 1)) * 100).toFixed(1)}%`,
        ];
      })
      .filter(Boolean);

    sections.push({
      heading: '1. Struktur Komponen Pungutan per Jenis Dokumen',
      columns: ['Jenis', 'Dok.', 'Bea Masuk (BM)', 'PPN', 'PPH', 'BK', 'Total', 'Avg / Dok', 'Share'],
      alignRight: [1, 2, 3, 4, 5, 6, 7, 8],
      rows: rows1,
      foot: [
        'TOTAL', fmtNum(totalDocs), fmtIDRFull(totalBM), fmtIDRFull(totalPPN),
        fmtIDRFull(totalPPH), fmtIDRFull(totalBK), fmtIDRFull(totalRev), fmtIDRFull(avgDoc), '100.0%',
      ],
    });

    // 2. Tren Bulanan
    const byMonth = groupBy(filteredData, r => r.monthStr);
    const months = Object.keys(byMonth).sort();
    const monthRows = months.map(mo => {
      const rs = byMonth[mo];
      const rev = sum(rs, 'jumlah');
      return [
        fmtMonthID(mo),
        fmtNum(rs.length),
        fmtIDRFull(sum(rs, 'bm')),
        fmtIDRFull(sum(rs, 'ppn')),
        fmtIDRFull(sum(rs, 'pph')),
        fmtIDRFull(sum(rs, 'bk')),
        fmtIDRFull(rev),
        `${((rev / (totalRev || 1)) * 100).toFixed(1)}%`,
      ];
    });
    sections.push({
      heading: '2. Rekapitulasi Pungutan per Bulan',
      columns: ['Bulan', 'Dok.', 'BM', 'PPN', 'PPH', 'BK', 'Total Penerimaan', 'Share'],
      alignRight: [1, 2, 3, 4, 5, 6, 7],
      rows: monthRows,
      foot: ['TOTAL', fmtNum(totalDocs), fmtIDRFull(totalBM), fmtIDRFull(totalPPN), fmtIDRFull(totalPPH), fmtIDRFull(totalBK), fmtIDRFull(totalRev), '100.0%'],
    });
  } else if (templateId === 'terminal_performance') {
    const locs = ['T3', 'T2'];
    const byLoc = groupBy(filteredData, r => r.lokasi || 'LAINNYA');

    // 1. Summary per terminal
    const locSummary = locs.map(loc => {
      const rs = byLoc[loc] || [];
      const rev = sum(rs, 'jumlah');
      return [
        loc === 'T3' ? 'Terminal 3 (T3)' : 'Terminal 2F (T2)',
        fmtNum(rs.length),
        `${((rs.length / (totalDocs || 1)) * 100).toFixed(1)}%`,
        fmtIDRFull(sum(rs, 'bm')),
        fmtIDRFull(sum(rs, 'ppn')),
        fmtIDRFull(sum(rs, 'pph')),
        fmtIDRFull(rev),
        `${((rev / (totalRev || 1)) * 100).toFixed(1)}%`,
      ];
    });
    sections.push({
      heading: '1. Komparasi Total Penerimaan Terminal 3 vs Terminal 2F',
      columns: ['Terminal', 'Dok.', '% Vol', 'BM', 'PPN', 'PPH', 'Total Penerimaan', '% Rev'],
      alignRight: [1, 2, 3, 4, 5, 6, 7],
      rows: locSummary,
      foot: ['TOTAL', fmtNum(totalDocs), '100.0%', fmtIDRFull(totalBM), fmtIDRFull(totalPPN), fmtIDRFull(totalPPH), fmtIDRFull(totalRev), '100.0%'],
    });

    // 2. Matrix Lokasi x Jenis Dokumen
    const matRows = [];
    ['IMEI', 'PIBK', 'CD', 'EKSPOR'].forEach(t => {
      const t3 = (byLoc['T3'] || []).filter(r => r.docType === t);
      const t2 = (byLoc['T2'] || []).filter(r => r.docType === t);
      if (t3.length === 0 && t2.length === 0) return;
      matRows.push([
        t,
        fmtNum(t3.length),
        fmtIDRFull(sum(t3, 'jumlah')),
        fmtNum(t2.length),
        fmtIDRFull(sum(t2, 'jumlah')),
        fmtIDRFull(sum(t3, 'jumlah') + sum(t2, 'jumlah')),
      ]);
    });
    sections.push({
      heading: '2. Matriks Jenis Dokumen per Terminal',
      columns: ['Jenis Dok.', 'Dok. T3', 'Penerimaan T3', 'Dok. T2', 'Penerimaan T2', 'Gabungan'],
      alignRight: [1, 2, 3, 4, 5],
      rows: matRows,
    });

    // 3. Matrix Lokasi x Kanal Pembayaran
    const channels = [...new Set(filteredData.map(r => r.keterangan || '-'))].sort();
    const chRows = channels.map(ch => {
      const t3 = (byLoc['T3'] || []).filter(r => (r.keterangan || '-') === ch);
      const t2 = (byLoc['T2'] || []).filter(r => (r.keterangan || '-') === ch);
      return [
        ch,
        fmtNum(t3.length),
        fmtIDRFull(sum(t3, 'jumlah')),
        fmtNum(t2.length),
        fmtIDRFull(sum(t2, 'jumlah')),
      ];
    });
    sections.push({
      heading: '3. Distribusi Kanal Pembayaran per Terminal',
      columns: ['Kanal Bayar', 'Dok. T3', 'Penerimaan T3', 'Dok. T2', 'Penerimaan T2'],
      alignRight: [1, 2, 3, 4],
      rows: chRows,
    });
  } else if (templateId === 'bank_reconciliation') {
    // 1. Kanal Pembayaran x Bank
    const byKey = groupBy(filteredData, r => `${r.keterangan || '-'}||${r.bank || '-'}`);
    const reconRows = Object.entries(byKey)
      .map(([k, rs]) => {
        const [ket, bank] = k.split('||');
        const rev = sum(rs, 'jumlah');
        return {
          rev,
          row: [
            ket,
            bank === '-' ? 'Langsung / Non-Bank (NTPN/Billing)' : bank,
            fmtNum(rs.length),
            fmtIDRFull(sum(rs, 'bm')),
            fmtIDRFull(sum(rs, 'ppn')),
            fmtIDRFull(sum(rs, 'pph')),
            fmtIDRFull(rev),
            `${((rev / (totalRev || 1)) * 100).toFixed(1)}%`,
          ],
        };
      })
      .sort((a, b) => b.rev - a.rev)
      .map(x => x.row);

    sections.push({
      heading: '1. Rekonsiliasi per Kanal Pembayaran & Bank Persepsi',
      columns: ['Kanal', 'Bank', 'Dok.', 'BM', 'PPN', 'PPH', 'Total Penerimaan', 'Share'],
      alignRight: [2, 3, 4, 5, 6, 7],
      rows: reconRows,
      foot: ['TOTAL', '', fmtNum(totalDocs), fmtIDRFull(totalBM), fmtIDRFull(totalPPN), fmtIDRFull(totalPPH), fmtIDRFull(totalRev), '100.0%'],
    });

    // 2. Ringkasan per Bank
    const byBank = groupBy(filteredData, r => r.bank || '-');
    const bankRows = Object.entries(byBank)
      .map(([bank, rs]) => {
        const rev = sum(rs, 'jumlah');
        return {
          rev,
          row: [
            bank === '-' ? 'Non-Bank / NTPN Langsung' : bank,
            fmtNum(rs.length),
            fmtIDRFull(rev),
            `${((rev / (totalRev || 1)) * 100).toFixed(1)}%`,
          ],
        };
      })
      .sort((a, b) => b.rev - a.rev)
      .map(x => x.row);

    sections.push({
      heading: '2. Ringkasan Total per Bank',
      columns: ['Bank', 'Jumlah Dok.', 'Total Penerimaan', 'Share'],
      alignRight: [1, 2, 3],
      rows: bankRows,
    });

    // 3. Transaksi Split Payment
    const splits = filteredData.filter(r => r.split > 0);
    if (splits.length > 0) {
      sections.push({
        heading: `3. Daftar Transaksi Split Payment (${splits.length} Transaksi)`,
        columns: ['Tanggal', 'No. Dokumen', 'Jenis', 'Kanal Utama', 'Nominal Split', 'Jenis Split', 'Total Jumlah', 'Bank'],
        alignRight: [4, 6],
        rows: splits.map(r => [
          r.dateStr,
          r.docNum,
          r.docType,
          r.keterangan,
          fmtIDRFull(r.split),
          r.jenisSplit || '—',
          fmtIDRFull(r.jumlah),
          r.bank || '-',
        ]),
        foot: ['TOTAL SPLIT', `${splits.length} dok`, '', '', fmtIDRFull(sum(splits, 'split')), '', fmtIDRFull(sum(splits, 'jumlah')), ''],
      });
    } else {
      sections.push({
        heading: '3. Daftar Transaksi Split Payment',
        columns: ['Keterangan'],
        alignRight: [],
        rows: [['Tidak terdapat transaksi Split Payment pada periode terpilih.']],
      });
    }
  } else if (templateId === 'officer_workload') {
    // 1. Petugas Penetapan (APBC vs PBC)
    const byPet = groupBy(filteredData, r => r.petugas || '(Belum Diisi)');
    const petRows = Object.entries(byPet)
      .map(([pet, rs]) => {
        const rev = sum(rs, 'jumlah');
        return {
          rev,
          row: [
            pet,
            fmtNum(rs.length),
            `${((rs.length / (totalDocs || 1)) * 100).toFixed(1)}%`,
            fmtIDRFull(rev),
            `${((rev / (totalRev || 1)) * 100).toFixed(1)}%`,
            fmtIDRFull(rs.length ? rev / rs.length : 0),
          ],
        };
      })
      .sort((a, b) => b.rev - a.rev)
      .map(x => x.row);

    sections.push({
      heading: '1. Realisasi berdasarkan Petugas Penetapan',
      columns: ['Petugas Penetapan', 'Jumlah Dok.', '% Vol', 'Total Penerimaan', '% Rev', 'Rata-rata / Dok'],
      alignRight: [1, 2, 3, 4, 5],
      rows: petRows,
      foot: ['TOTAL', fmtNum(totalDocs), '100.0%', fmtIDRFull(totalRev), '100.0%', fmtIDRFull(avgDoc)],
    });

    // 2. Produktivitas Admin Input
    const byAdm = groupBy(filteredData, r => r.admin || '(Belum Diisi)');
    const admRows = Object.entries(byAdm)
      .map(([adm, rs]) => {
        const rev = sum(rs, 'jumlah');
        const days = new Set(rs.map(r => r.dateStr)).size || 1;
        const t3Count = rs.filter(r => r.lokasi === 'T3').length;
        const t2Count = rs.filter(r => r.lokasi === 'T2').length;
        return {
          count: rs.length,
          row: [
            adm,
            fmtNum(rs.length),
            fmtNum(days),
            fmtNum(Math.round(rs.length / days)),
            `${fmtNum(t3Count)} / ${fmtNum(t2Count)}`,
            fmtIDRFull(rev),
          ],
        };
      })
      .sort((a, b) => b.count - a.count)
      .map(x => x.row);

    sections.push({
      heading: '2. Produktivitas Admin Input (Diurutkan berdasarkan Volume Dokumen)',
      columns: ['Admin Input', 'Total Dok.', 'Hari Aktif', 'Avg Dok / Hari', 'T3 / T2', 'Total Nilai Input'],
      alignRight: [1, 2, 3, 4, 5],
      rows: admRows,
    });
  }

  return {
    template: tpl,
    title: tpl.name,
    subtitle: 'KPU BEA DAN CUKAI TIPE C SOEKARNO-HATTA — TERMINAL 3 & TERMINAL 2F',
    periodLabel,
    filterSummary,
    generatedAt: new Date().toLocaleString('id-ID', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Asia/Jakarta',
    }) + ' WIB',
    kpis,
    insights: insights.bullets,
    sections,
  };
}

// ============================================================
// EXECUTIVE TEXT BRIEF (WhatsApp / Email Copy)
// ============================================================

export function buildExecutiveTextReport(model) {
  const sep = '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━';
  const lines = [
    `📊 *${model.title.toUpperCase()}*`,
    `_${model.subtitle}_`,
    sep,
    `📅 *Periode:* ${model.periodLabel}`,
    `🔎 *Filter:* ${model.filterSummary}`,
    '',
    `📌 *RINGKASAN KPI:*`,
    ...model.kpis.map(k => `• ${k.label}: *${k.value}* (${k.sub})`),
    '',
    `💡 *KEY INSIGHTS:*`,
    ...model.insights.map((b, i) => `${i + 1}. ${b}`),
    '',
    sep,
    `🕐 _Digenerate melalui TermiDash pada ${model.generatedAt}_`,
  ];
  return lines.join('\n');
}

// ============================================================
// PDF GENERATOR (jsPDF + jsPDF-AutoTable)
// ============================================================

export function generatePDFReport(templateId, filteredData, allData, options = {}) {
  if (!filteredData || filteredData.length === 0) {
    alert('Tidak ada data pada rentang yang dipilih untuk dibuat laporan PDF.');
    return;
  }
  if (!window.jspdf || !window.jspdf.jsPDF) {
    alert('Library jsPDF belum termuat. Silakan refresh halaman.');
    return;
  }

  const model = buildReportModel(templateId, filteredData, allData, options);
  const { includeSignature = true, includeInsights = true, signerTitle = 'Kepala Seksi Penerimaan / Pimpinan', signerName = '( ........................................ )' } = options;

  const orientation = model.template.orientation || 'portrait';
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation, unit: 'mm', format: 'a4' });

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentW = pageW - margin * 2;

  // Institutional Palette (Navy + Gold + Slate)
  const NAVY = [15, 41, 66];
  const GOLD = [196, 132, 29];
  const SLATE_DARK = [30, 41, 59];
  const SLATE_MUTED = [100, 116, 139];
  const BG_LIGHT = [248, 250, 252];
  const BORDER = [226, 232, 240];

  // --- HEADER BANNER ---
  doc.setFillColor(...NAVY);
  doc.rect(0, 0, pageW, 30, 'F');
  doc.setFillColor(...GOLD);
  doc.rect(0, 30, pageW, 1.5, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('KEMENTERIAN KEUANGAN REPUBLIK INDONESIA  ·  DIREKTORAT JENDERAL BEA DAN CUKAI', margin, 9);

  doc.setFontSize(13.5);
  doc.text(model.title.toUpperCase(), margin, 17);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  doc.text(`KPU Bea dan Cukai Tipe C Soekarno-Hatta  |  Periode: ${model.periodLabel}`, margin, 24.5);

  // Right-side timestamp & template tag
  doc.setFontSize(7.5);
  doc.setTextColor(226, 232, 240);
  doc.text(`Dicetak: ${model.generatedAt}`, pageW - margin, 24.5, { align: 'right' });

  let y = 37;

  // Filter pill bar
  doc.setFillColor(...BG_LIGHT);
  doc.setDrawColor(...BORDER);
  doc.roundedRect(margin, y, contentW, 8, 1.5, 1.5, 'FD');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...SLATE_MUTED);
  doc.text(`Cakupan Data:  ${model.filterSummary}`, margin + 3, y + 5.2);
  y += 12;

  // --- KPI SUMMARY STRIP (4 cards) ---
  const gap = 3;
  const cardW = (contentW - gap * 3) / 4;
  const cardH = 19;

  model.kpis.forEach((kpi, idx) => {
    const x = margin + idx * (cardW + gap);
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(...BORDER);
    doc.roundedRect(x, y, cardW, cardH, 1.5, 1.5, 'FD');

    // Top accent bar on first card
    doc.setFillColor(...(idx === 0 ? GOLD : NAVY));
    doc.rect(x, y, cardW, 1.2, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(...SLATE_MUTED);
    doc.text(kpi.label.toUpperCase(), x + 3, y + 5.5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(idx === 0 ? 10 : 9.5);
    doc.setTextColor(...(idx === 0 ? NAVY : SLATE_DARK));
    doc.text(String(kpi.value), x + 3, y + 11.8, { maxWidth: cardW - 6 });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(...SLATE_MUTED);
    doc.text(String(kpi.sub), x + 3, y + 16.5, { maxWidth: cardW - 6 });
  });
  y += cardH + 6;

  // --- KEY INSIGHTS CALLOUT BOX ---
  if (includeInsights && model.insights.length > 0) {
    const wrappedBullets = model.insights.map((b, i) =>
      doc.splitTextToSize(`${i + 1}. ${b}`, contentW - 10)
    );
    const totalLines = wrappedBullets.reduce((acc, lines) => acc + lines.length, 0);
    const boxH = 10 + totalLines * 4.1 + model.insights.length * 1.2;

    if (y + boxH > pageH - 22) {
      doc.addPage();
      y = 18;
    }

    doc.setFillColor(254, 251, 243);
    doc.setDrawColor(232, 206, 152);
    doc.roundedRect(margin, y, contentW, boxH, 1.5, 1.5, 'FD');
    doc.setFillColor(...GOLD);
    doc.rect(margin, y, 1.8, boxH, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...NAVY);
    doc.text('KEY INSIGHTS & RINGKASAN ANALISIS', margin + 5, y + 6);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...SLATE_DARK);
    let by = y + 11;
    wrappedBullets.forEach(lines => {
      doc.text(lines, margin + 5, by);
      by += lines.length * 4.1 + 1.2;
    });

    y += boxH + 6;
  }

  // --- TABLES FOR EACH SECTION ---
  model.sections.forEach(sec => {
    if (y > pageH - 36) {
      doc.addPage();
      y = 18;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(...NAVY);
    doc.text(sec.heading, margin, y);
    y += 3;

    const columnStyles = {};
    (sec.alignRight || []).forEach(idx => {
      columnStyles[idx] = { halign: 'right' };
    });

    doc.autoTable({
      startY: y,
      head: [sec.columns],
      body: sec.rows,
      foot: sec.foot ? [sec.foot] : undefined,
      margin: { left: margin, right: margin, bottom: 18 },
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: orientation === 'landscape' ? 7.5 : 8,
        cellPadding: 2.2,
        textColor: SLATE_DARK,
        lineColor: BORDER,
        lineWidth: 0.2,
      },
      headStyles: {
        fillColor: NAVY,
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        halign: 'left',
      },
      footStyles: {
        fillColor: [241, 245, 249],
        textColor: NAVY,
        fontStyle: 'bold',
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252],
      },
      columnStyles,
      didParseCell: (hookData) => {
        if (
          (hookData.section === 'head' || hookData.section === 'foot') &&
          (sec.alignRight || []).includes(hookData.column.index)
        ) {
          hookData.cell.styles.halign = 'right';
        }
      },
    });

    y = doc.lastAutoTable.finalY + 8;
  });

  // --- OPTIONAL OFFICIAL SIGNATURE BLOCK ---
  if (includeSignature) {
    if (y > pageH - 42) {
      doc.addPage();
      y = 22;
    }
    const sigX = pageW - margin - 68;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(...SLATE_DARK);
    doc.text(`Tangerang, ${fmtDateID(new Date().toISOString().slice(0, 10))}`, sigX, y + 4);
    doc.text(signerTitle, sigX, y + 9);
    doc.setFont('helvetica', 'bold');
    doc.text(signerName, sigX, y + 29);
  }

  // --- FOOTER WITH PAGE NUMBERS ---
  const totalPages = doc.internal.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(...BORDER);
    doc.line(margin, pageH - 12, pageW - margin, pageH - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...SLATE_MUTED);
    doc.text('TermiDash · KPU Bea dan Cukai Tipe C Soekarno-Hatta (Live Database)', margin, pageH - 7.5);
    doc.text(`Halaman ${i} dari ${totalPages}`, pageW - margin, pageH - 7.5, { align: 'right' });
  }

  const rangeTag = `${options.from || 'start'}_to_${options.to || 'end'}`;
  const fileName = `TermiDash_${templateId}_${rangeTag}.pdf`;
  doc.save(fileName);
  return fileName;
}
