// ============================================================
// HEADER COMPONENT
// ============================================================

export const Header = () => {
  return `
    <header class="header">
      <div class="header-inner">
        <div class="header-left">
          <img class="logo-emblem-img" src="./assets/favicon.svg" alt="TermiDash" width="36" height="36" />
          <div class="brand-text">
            <h1 class="header-title">TermiDash</h1>
            <p class="header-sub">KPU Bea dan Cukai Tipe C Soekarno-Hatta · Terminal 3 &amp; 2F</p>
          </div>
        </div>
        <div class="header-right">
          <div class="status-group">
            <span class="live-badge" id="data-status">LIVE DATABASE</span>
            <span id="last-updated" class="last-updated">Memuat data…</span>
          </div>
          <button type="button" class="theme-toggle-btn" id="theme-toggle-btn" aria-label="Ganti tema tampilan" title="Ganti Light / Dark Mode">
            <svg class="ui-icon" id="theme-toggle-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
            </svg>
            <span id="theme-toggle-label">Mode Gelap</span>
          </button>
        </div>
      </div>
    </header>
  `;
};
