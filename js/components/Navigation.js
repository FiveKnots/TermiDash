// ============================================================
// NAVIGATION COMPONENT
// ============================================================

const NAV_ICONS = {
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  analysis: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
  reports: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
  knowledge: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  commodity: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>',
  lookup: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><path d="M11 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/>',
  imei: '<rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>',
  pdtt: '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><path d="M9 16l2 2 4-4"/>',
};

const navIcon = (name) =>
  `<svg class="tab-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${NAV_ICONS[name]}</svg>`;

export const Navigation = () => {
  return `
    <nav class="tab-nav" aria-label="Navigasi utama">
      <div class="tab-nav-inner" role="tablist">
        <button type="button" class="tab-btn active" role="tab" aria-selected="true" data-tab="dashboard">
          ${navIcon('dashboard')}
          <span class="tab-label">Executive Overview</span>
        </button>
        <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="analysis">
          ${navIcon('analysis')}
          <span class="tab-label">Deep Analysis</span>
        </button>
        <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="reports">
          ${navIcon('reports')}
          <span class="tab-label">Reports &amp; Export</span>
        </button>
        <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="knowledge">
          ${navIcon('knowledge')}
          <span class="tab-label">Knowledge Repo</span>
        </button>
        <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="commodity">
          ${navIcon('commodity')}
          <span class="tab-label">Commodity</span>
        </button>
        <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="lookup">
          ${navIcon('lookup')}
          <span class="tab-label">Cari Penumpang</span>
        </button>
        <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="imei">
          ${navIcon('imei')}
          <span class="tab-label">Data IMEI</span>
        </button>
        <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="pdtt">
          ${navIcon('pdtt')}
          <span class="tab-label">Absen PDTT</span>
        </button>
      </div>
    </nav>
  `;
};

/**
 * Switch active tab programmatically or via click
 */
export const activateTab = (targetTab, onTabChangeCallback) => {
  const tabButtons = document.querySelectorAll('.tab-btn');
  const tabPanels = document.querySelectorAll('.tab-panel');

  tabButtons.forEach(b => {
    const isActive = b.dataset.tab === targetTab;
    b.classList.toggle('active', isActive);
    b.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  tabPanels.forEach(p => p.classList.toggle('active', p.id === `tab-${targetTab}`));

  if (typeof onTabChangeCallback === 'function') {
    onTabChangeCallback(targetTab);
  }
};

/**
 * Initializes the tab switching logic
 * @param {Function} onTabChangeCallback - Optional callback executed after a tab changes
 */
export const initNavigation = (onTabChangeCallback) => {
  const tabButtons = document.querySelectorAll('.tab-btn');

  tabButtons.forEach(btn => {
    btn.addEventListener('click', (e) => {
      const button = e.currentTarget;
      const targetTab = button.dataset.tab;
      activateTab(targetTab, onTabChangeCallback);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
};
