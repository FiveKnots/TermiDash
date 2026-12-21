// ============================================================
// NAVIGATION COMPONENT
// ============================================================

export const Navigation = () => {
  return `
    <nav class="tab-nav" aria-label="Navigasi utama">
      <div class="tab-nav-inner">
        <button type="button" class="tab-btn active" data-tab="dashboard">
          <span class="tab-idx">01</span>
          <span class="tab-label">Executive Overview</span>
        </button>
        <button type="button" class="tab-btn" data-tab="analysis">
          <span class="tab-idx">02</span>
          <span class="tab-label">Deep Analysis</span>
        </button>
        <button type="button" class="tab-btn" data-tab="reports">
          <span class="tab-idx">03</span>
          <span class="tab-label">Reports & Export</span>
        </button>
        <button type="button" class="tab-btn" data-tab="knowledge">
          <span class="tab-idx">04</span>
          <span class="tab-label">Knowledge Repo</span>
        </button>
        <button type="button" class="tab-btn" data-tab="commodity">
          <span class="tab-idx">05</span>
          <span class="tab-label">Commodity</span>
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

  tabButtons.forEach(b => b.classList.toggle('active', b.dataset.tab === targetTab));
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
