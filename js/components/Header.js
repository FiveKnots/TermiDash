// ============================================================
// HEADER COMPONENT
// ============================================================

export const Header = () => {
  return `
    <header class="header">
      <div class="header-inner">
        <div class="header-left">
          <div class="logo-emblem" aria-hidden="true">
            <span>TD</span>
          </div>
          <div class="brand-text">
            <h1 class="header-title">TermiDash</h1>
            <p class="header-sub">KPU Bea dan Cukai Tipe C Soekarno-Hatta · Terminal 3 & 2F</p>
          </div>
        </div>
        <div class="header-right">
          <div class="status-group">
            <span class="live-badge" id="data-status">● LIVE DATABASE</span>
            <span id="last-updated" class="last-updated">Memuat data…</span>
          </div>
          <button type="button" class="theme-toggle-btn" id="theme-toggle-btn" aria-label="Ganti tema tampilan" title="Ganti Light / Dark Mode">
            <span id="theme-toggle-label">Mode Gelap</span>
          </button>
        </div>
      </div>
    </header>
  `;
};
