import { Header } from './components/Header.js';
import { Navigation, initNavigation } from './components/Navigation.js?v=20261228i';
import { DashboardView, initDashboard, applyFilters } from './views/DashboardView.js?v=20270101b';
import { AnalysisView, initAnalysis } from './views/AnalysisView.js';
import { ReportsView, initReports } from './views/ReportsView.js?v=20270101b';
import { KnowledgeView, initKnowledge } from './views/KnowledgeView.js';
import { CommodityView, initCommodity, loadCommodityData } from './views/CommodityView.js?v=20270101a';
import { PassengerLookupView, initPassengerLookup, openPassengerLookup } from './views/PassengerLookupView.js?v=20261228f';
import { ImeiView, initImei, openImeiView } from './views/ImeiView.js?v=20261228h';
import { AbsenPdttView, initAbsenPdtt, openAbsenPdtt } from './views/AbsenPdttView.js?v=20261228k';
import { fetchGoogleSheetsData } from './api.js?v=20261228f';
import { parseRows, today } from './utils.js';

// ============================================================
// GLOBAL STATE
// ============================================================
export const appState = {
  rawData: [],
  filteredData: [],
  searchQuery: '',
  currentPage: 1,
  PAGE_SIZE: 12,
  docColors: {
    CD: '#2563eb',
    IMEI: '#d97706',
    PIBK: '#059669',
    EKSPOR: '#0891b2',
  },
  docTypes: ['IMEI', 'PIBK', 'CD', 'EKSPOR'],

  // Chart instances to destroy/rebuild cleanly
  charts: {
    donut: null,
    trend: null,
    monthlyTrend: null,
    channel: null,
  },
};

// ============================================================
// THEME MANAGEMENT (Executive Light default + Dark Mode toggle)
// ============================================================
const THEME_ICONS = {
  dark: '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>',
  light: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
};

const syncThemeButton = (theme) => {
  const lbl = document.getElementById('theme-toggle-label');
  if (lbl) lbl.textContent = theme === 'dark' ? 'Mode Terang' : 'Mode Gelap';
  const icon = document.getElementById('theme-toggle-icon');
  if (icon) icon.innerHTML = theme === 'dark' ? THEME_ICONS.dark : THEME_ICONS.light;
};

const applyTheme = (theme) => {
  document.documentElement.setAttribute('data-theme', theme);
  try {
    localStorage.setItem('termidash_theme', theme);
  } catch (_) {}
  syncThemeButton(theme);
  // Re-render charts so grid/tick colors match active theme
  if (appState.rawData.length > 0) {
    applyFilters(appState);
    const activeAnalysis = document.getElementById('tab-analysis')?.classList.contains('active');
    if (activeAnalysis) initAnalysis(appState);
  }
  if (typeof appState.reloadCommodityIfActive === 'function') {
    appState.reloadCommodityIfActive();
  }
  if (typeof appState.reloadImeiIfActive === 'function') {
    appState.reloadImeiIfActive();
  }
};

const initTheme = () => {
  let saved = 'light';
  try {
    saved = localStorage.getItem('termidash_theme') || 'light';
  } catch (_) {}
  document.documentElement.setAttribute('data-theme', saved);
  syncThemeButton(saved);

  document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });
};

// ============================================================
// APP INITIALIZATION
// ============================================================

const renderApp = () => {
  const appContainer = document.getElementById('app');
  appContainer.innerHTML = `
    <div class="top-sticky-bar">
      ${Header()}
      ${Navigation()}
    </div>
    <main class="main-shell">
      ${DashboardView()}
      ${AnalysisView()}
      ${ReportsView()}
      ${KnowledgeView()}
      ${CommodityView()}
      ${PassengerLookupView()}
      ${ImeiView()}
      ${AbsenPdttView()}

      <!-- Empty State -->
      <div id="empty-state" class="empty-state visible">
        <div class="empty-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>
        </div>
        <p class="empty-title">Memuat Database Live</p>
        <p class="empty-sub">Menghubungkan ke TermiDash Live Database…</p>
      </div>
    </main>

    <!-- Loading overlay -->
    <div id="loading-overlay" class="loading-overlay" role="status" aria-live="polite">
      <div class="loading-card">
        <div class="loading-ring" aria-hidden="true"></div>
        <div class="loading-spinner">Memuat data penerimaan…</div>
      </div>
    </div>
  `;
};

const setStatus = (msg, type = '') => {
  const el = document.getElementById('data-status');
  if (el) {
    el.textContent = msg;
    el.className = 'live-badge' + (type ? ' ' + type : '');
  }
};

const loadData = (rows, label) => {
  const parsed = parseRows(rows);
  if (parsed.length === 0) {
    setStatus('Tidak ada data valid', 'err');
    return;
  }

  appState.rawData = parsed.sort((a, b) => a.date - b.date);

  const lastUpdatedEl = document.getElementById('last-updated');
  if (lastUpdatedEl) {
    const timeStr = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    lastUpdatedEl.textContent = `${parsed.length.toLocaleString('id-ID')} transaksi · Sync ${timeStr}`;
  }

  setStatus(label, 'ok');

  // Set default date range to YTD of latest year in dataset (e.g. 2027-01-01..dMax once 2027 data exists)
  const dates = [...new Set(appState.rawData.map(r => r.dateStr))].sort();
  const firstDate = dates[0] || today();
  const latestDate = dates[dates.length - 1] || today();
  const activeYear = latestDate.slice(0, 4);
  const ytdStart = activeYear ? `${activeYear}-01-01` : firstDate;
  const defaultFrom = firstDate > ytdStart ? firstDate : ytdStart;
  const dateFromEl = document.getElementById('date-from');
  const dateToEl = document.getElementById('date-to');

  if (dateFromEl) dateFromEl.value = defaultFrom;
  if (dateToEl) dateToEl.value = latestDate;

  const emptyState = document.getElementById('empty-state');
  if (emptyState) emptyState.classList.remove('visible');

  initDashboard(appState);
  initAnalysis(appState);
  initReports(appState);
};

const initApp = async () => {
  renderApp();
  initTheme();

  initNavigation((targetTab) => {
    if (targetTab === 'analysis' && appState.rawData.length > 0) {
      initAnalysis(appState);
    } else if (targetTab === 'reports' && appState.rawData.length > 0) {
      initReports(appState);
    } else if (targetTab === 'dashboard' && appState.rawData.length > 0) {
      applyFilters(appState);
    } else if (targetTab === 'commodity') {
      loadCommodityData();
    } else if (targetTab === 'lookup') {
      openPassengerLookup();
    } else if (targetTab === 'imei') {
      openImeiView();
    } else if (targetTab === 'pdtt') {
      openAbsenPdtt();
    }
  });

  initKnowledge();
  initCommodity(appState);
  initPassengerLookup();
  initImei(appState);
  initAbsenPdtt();

  const loadingOverlay = document.getElementById('loading-overlay');
  if (loadingOverlay) loadingOverlay.classList.add('visible');

  // Fetch Data from Google Sheets (TermiDash Live Database 2026 — merged & cleaned)
  const SHEET_URL = "https://docs.google.com/spreadsheets/d/1dUIvBnnjXMEcOBiQ5_L9erWePzIduBmsAhVRNLLOIVM/export?format=csv";

  try {
    const rawRows = await fetchGoogleSheetsData(SHEET_URL);
    loadData(rawRows, "LIVE DATABASE");

    try {
      localStorage.setItem('revenue_raw_data', JSON.stringify(appState.rawData));
    } catch (storageErr) {
      console.warn("Offline cache skipped (dataset exceeds localStorage quota):", storageErr);
    }
  } catch (error) {
    console.warn("Gagal memuat Google Sheets. Mencoba Local Storage...", error);

    const savedData = localStorage.getItem('revenue_raw_data');
    if (savedData) {
      try {
        const parsed = JSON.parse(savedData);
        appState.rawData = parsed.map(r => {
          if (r.date) r.date = new Date(r.date);
          return r;
        });

        const emptyState = document.getElementById('empty-state');
        if (emptyState) emptyState.classList.remove('visible');

        const dates = [...new Set(appState.rawData.map(r => r.dateStr))].sort();
        const firstDate = dates[0] || today();
        const latestDate = dates[dates.length - 1] || today();
        const activeYear = latestDate.slice(0, 4);
        const ytdStart = activeYear ? `${activeYear}-01-01` : firstDate;
        const dateFromEl = document.getElementById('date-from');
        const dateToEl = document.getElementById('date-to');
        if (dateFromEl) dateFromEl.value = firstDate > ytdStart ? firstDate : ytdStart;
        if (dateToEl) dateToEl.value = latestDate;

        initDashboard(appState);
        initAnalysis(appState);
        initReports(appState);

        setStatus('OFFLINE CACHE', 'ok');
      } catch (e) {
        document.getElementById('empty-state')?.classList.add('visible');
      }
    } else {
      const emptyState = document.getElementById('empty-state');
      if (emptyState) {
        emptyState.classList.add('visible');
        const title = emptyState.querySelector('.empty-title');
        const sub = emptyState.querySelector('.empty-sub');
        if (title) title.textContent = 'Gagal Memuat Live Database';
        if (sub) sub.textContent = 'Pastikan koneksi internet aktif dan Google Sheet sudah diatur ke "Anyone with the link → Viewer".';
      }
      setStatus('KONEKSI GAGAL', 'err');
    }
  } finally {
    if (loadingOverlay) loadingOverlay.classList.remove('visible');
  }
};

document.addEventListener('DOMContentLoaded', initApp);
