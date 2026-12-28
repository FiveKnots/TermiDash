// ============================================================
// SHARED INTERNAL AUTH & PRIVATE API PROXY CLIENT
// Connects Commodity & Cari Penumpang to the Private Google Apps
// Script Web App Proxy. Zero spreadsheet IDs, zero passwords, and
// zero password hashes are stored in client-side code.
// ============================================================

/**
 * Paste deployed Google Apps Script Web App URL here:
 * Example: 'https://script.google.com/macros/s/AKfycb.../exec'
 * See apps-script-commodity/README.md for 1-minute deployment steps.
 */
export const COMMODITY_API_URL = 'https://script.google.com/macros/s/AKfycbzajMp7rnllb1ey7Po8R22SmbvENWWPBMCqOnl4a11VekYp2Twi6PgsYiR6SPliD8z_/exec';

/**
 * Paste deployed Google Apps Script Web App URL for TermiDash IMEI Live Database here:
 * Example: 'https://script.google.com/macros/s/AKfycb.../exec'
 * See apps-script-imei/README.md for deployment steps.
 */
export const IMEI_API_URL = 'https://script.google.com/macros/s/AKfycbylJMkEhMFipyIi8IQe_1xLleZZ7wbe6_Kerr1OgUYR7YJqV0kkrCw2bM60pzvJPBFD/exec';

const SESSION_STORAGE_KEY = 'termidash_api_session_v2';
const listeners = new Set();
let cachedApiMeta = null;
let cachedImeiMeta = null;

export const getCachedApiMeta = () => cachedApiMeta;
export const setCachedApiMeta = (meta) => { cachedApiMeta = meta || null; };
export const getCachedImeiMeta = () => cachedImeiMeta;
export const setCachedImeiMeta = (meta) => { cachedImeiMeta = meta || null; };

export const isApiConfigured = () =>
  typeof COMMODITY_API_URL === 'string' && COMMODITY_API_URL.trim().startsWith('https://');

export const isImeiApiConfigured = () =>
  typeof IMEI_API_URL === 'string' && IMEI_API_URL.trim().startsWith('https://');

export const getInternalSession = () => {
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.token) return null;
    if (parsed.expiresAt && Date.now() >= Number(parsed.expiresAt)) {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
      cachedApiMeta = null;
      cachedImeiMeta = null;
      return null;
    }
    return parsed;
  } catch (_) {
    return null;
  }
};

export const isInternalUnlocked = () => Boolean(getInternalSession());

export const getInternalUsername = () => getInternalSession()?.username || 'PabeanTerminal';

export const getImeiToken = () => getInternalSession()?.imeiToken || '';

const notifyAuthListeners = (unlocked, reason = '') => {
  listeners.forEach(fn => {
    try { fn(Boolean(unlocked), reason); } catch (_) {}
  });
};

export const setInternalSession = (sessionObj) => {
  try {
    if (sessionObj && sessionObj.token) {
      sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({
        token: sessionObj.token,
        imeiToken: sessionObj.imeiToken || '',
        username: sessionObj.username || 'PabeanTerminal',
        expiresAt: sessionObj.expiresAt || (Date.now() + 8 * 3600 * 1000),
      }));
      notifyAuthListeners(true, '');
      return;
    }
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch (_) {}
  cachedApiMeta = null;
  cachedImeiMeta = null;
  notifyAuthListeners(false, '');
};

export const clearInternalSession = (reason = '') => {
  cachedApiMeta = null;
  cachedImeiMeta = null;
  try {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch (_) {}
  notifyAuthListeners(false, reason);
};

export const setInternalUnlocked = (val, reason = '') => {
  if (!val) clearInternalSession(reason);
};

export const onInternalAuthChange = (cb) => {
  listeners.add(cb);
};

const sleepMs = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const postAppsScriptJson = async (url, body, serviceLabel, maxAttempts = 1) => {
  const attempts = Math.max(1, Number(maxAttempts) || 1);
  let lastErr = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    let resp;
    try {
      resp = await fetch(url.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body),
        redirect: 'follow',
      });
    } catch (_) {
      const act = body?.action ? ` (${body.action})` : '';
      lastErr = new Error(`Gagal terhubung ke server ${serviceLabel}${act}. Periksa koneksi internet, batas waktu eksekusi, atau versi deployment Apps Script.`);
      lastErr.code = 'NETWORK_ERROR';
      if (attempt < attempts) {
        await sleepMs(900 * attempt);
        continue;
      }
      throw lastErr;
    }

    if (!resp.ok) {
      lastErr = new Error(`Server ${serviceLabel} merespons HTTP ${resp.status}. Pastikan Web App di-deploy dengan "Who has access: Anyone".`);
      lastErr.code = 'HTTP_ERROR';
      if (resp.status >= 500 && attempt < attempts) {
        await sleepMs(1000 * attempt);
        continue;
      }
      throw lastErr;
    }

    let data;
    try {
      data = await resp.json();
    } catch (_) {
      const err = new Error(`Respons server ${serviceLabel} tidak valid. Pastikan URL Web App berakhiran /exec dan deployment sudah aktif.`);
      err.code = 'INVALID_JSON';
      throw err;
    }

    if (!data || data.ok !== true) {
      const msg = (data && data.error) ? data.error : `Permintaan ${serviceLabel} ditolak oleh server.`;
      const code = (data && data.code) ? data.code : 'API_ERROR';
      if (code === 'UNAUTHORIZED') {
        clearInternalSession(msg);
      }
      const err = new Error(msg);
      err.code = code;
      throw err;
    }

    return data;
  }

  throw lastErr;
};

/**
 * POST JSON to the Commodity Google Apps Script Web App using Content-Type: text/plain
 * so browsers treat it as a CORS simple request (no OPTIONS preflight).
 */
export const callCommodityApi = async (action, params = {}, opts = {}) => {
  if (!isApiConfigured()) {
    const err = new Error('Private API Proxy belum dikonfigurasi. Deploy Web App Apps Script lalu masukkan URL-nya ke COMMODITY_API_URL di js/auth.js.');
    err.code = 'API_NOT_CONFIGURED';
    throw err;
  }

  const body = { action, ...params };
  if (!opts.anonymous) {
    const session = getInternalSession();
    if (!session || !session.token) {
      clearInternalSession('Sesi tidak aktif. Silakan masuk kembali.');
      const err = new Error('Sesi tidak aktif. Silakan masuk kembali.');
      err.code = 'UNAUTHORIZED';
      throw err;
    }
    body.token = session.token;
  }

  return postAppsScriptJson(COMMODITY_API_URL, body, 'Private API Proxy', opts.retries || 2);
};

/**
 * POST JSON to the IMEI Live Database Google Apps Script Web App (Private API + Chunked Upload).
 */
export const callImeiApi = async (action, params = {}, opts = {}) => {
  if (!isImeiApiConfigured()) {
    const err = new Error('IMEI Private API belum dikonfigurasi. Deploy Web App apps-script-imei lalu masukkan URL /exec ke IMEI_API_URL di js/auth.js.');
    err.code = 'IMEI_API_NOT_CONFIGURED';
    throw err;
  }

  const body = { action, ...params };
  if (!opts.anonymous) {
    const session = getInternalSession();
    if (!session || !session.token) {
      clearInternalSession('Sesi tidak aktif. Silakan masuk kembali.');
      const err = new Error('Sesi tidak aktif. Silakan masuk kembali.');
      err.code = 'UNAUTHORIZED';
      throw err;
    }
    if (!session.imeiToken) {
      const err = new Error('Sesi cloud IMEI belum aktif. Klik "Kunci Halaman" lalu masuk kembali agar sinkronisasi Google Sheet IMEI aktif.');
      err.code = 'IMEI_TOKEN_MISSING';
      throw err;
    }
    body.token = session.imeiToken;
  }

  const defaultRetries = action === 'upload_commit' ? 1 : 3;
  return postAppsScriptJson(IMEI_API_URL, body, 'IMEI Private API', opts.retries || defaultRetries);
};

export const loginInternalApi = async (username, password) => {
  const u = String(username || '').trim();
  const p = String(password || '');
  if (!u || !p) {
    const err = new Error('Username dan password wajib diisi.');
    err.code = 'INVALID_CREDENTIALS';
    throw err;
  }

  const commodityPromise = callCommodityApi('login', { username: u, password: p }, { anonymous: true });
  const imeiPromise = isImeiApiConfigured()
    ? callImeiApi('login', { username: u, password: p }, { anonymous: true }).catch((err) => {
      console.warn('IMEI API login dilewati:', err?.message || err);
      return null;
    })
    : Promise.resolve(null);

  const [res, imeiRes] = await Promise.all([commodityPromise, imeiPromise]);
  if (res.meta && res.meta.ok) setCachedApiMeta(res.meta);
  if (imeiRes && imeiRes.meta && imeiRes.meta.ok) setCachedImeiMeta(imeiRes.meta);

  setInternalSession({
    token: res.token,
    imeiToken: imeiRes && imeiRes.token ? imeiRes.token : '',
    username: res.username || u,
    expiresAt: res.expiresAt,
  });
  return res;
};

/**
 * Shared HTML template for an inline access-gate card.
 * @param {{ prefix: string, title: string, desc: string, buttonLabel: string, ariaLabel: string }} cfg
 */
export const renderAccessGate = ({ prefix, title, desc, buttonLabel, ariaLabel }) => `
  <section class="lookup-gate-wrap" id="${prefix}-gate" aria-label="${ariaLabel}">
    <div class="lookup-gate-card">
      <div class="lookup-gate-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
          <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
        </svg>
      </div>
      <h2 class="lookup-gate-title">${title}</h2>
      <p class="lookup-gate-desc">${desc}</p>

      <form id="${prefix}-login-form" class="lookup-login-form" autocomplete="on" novalidate>
        <div class="filter-group">
          <label for="${prefix}-username">USERNAME</label>
          <input type="text" id="${prefix}-username" name="username" class="filter-input" placeholder="Masukkan username internal" autocomplete="username" required />
        </div>
        <div class="filter-group">
          <label for="${prefix}-password">PASSWORD</label>
          <div class="password-input-wrap">
            <input type="password" id="${prefix}-password" name="password" class="filter-input" placeholder="Masukkan password" autocomplete="current-password" required />
            <button type="button" class="password-toggle-btn" id="${prefix}-toggle-pass" aria-label="Tampilkan atau sembunyikan password" title="Tampilkan password">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
            </button>
          </div>
        </div>
        <p id="${prefix}-login-error" class="lookup-error" role="alert" hidden></p>
        <button type="submit" class="btn btn-navy lookup-submit-btn" id="${prefix}-login-submit">${buttonLabel}</button>
      </form>
    </div>
  </section>
`;

/**
 * Bind async server-side login form submit & password visibility toggle for a gate instance.
 */
export const wireAccessGate = (prefix, onSuccess) => {
  const formEl = document.getElementById(`${prefix}-login-form`);
  const submitBtn = document.getElementById(`${prefix}-login-submit`);
  const defaultBtnLabel = submitBtn?.textContent || 'Masuk';

  // Surface expiry/lock messages when session is revoked or expired
  onInternalAuthChange((unlocked, reason) => {
    const errEl = document.getElementById(`${prefix}-login-error`);
    if (!errEl) return;
    if (!unlocked && reason) {
      errEl.textContent = reason;
      errEl.hidden = false;
    } else if (unlocked) {
      errEl.hidden = true;
      errEl.textContent = '';
    }
  });

  formEl?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const uEl = document.getElementById(`${prefix}-username`);
    const pEl = document.getElementById(`${prefix}-password`);
    const errEl = document.getElementById(`${prefix}-login-error`);

    if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Memverifikasi…';
    }

    try {
      await loginInternalApi(uEl?.value, pEl?.value);
      if (pEl) pEl.value = '';
      if (typeof onSuccess === 'function') onSuccess();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err?.message || 'Username atau password tidak sesuai. Silakan periksa kembali.';
        errEl.hidden = false;
      }
      pEl?.focus();
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = defaultBtnLabel;
      }
    }
  });

  document.getElementById(`${prefix}-toggle-pass`)?.addEventListener('click', () => {
    const pEl = document.getElementById(`${prefix}-password`);
    if (!pEl) return;
    pEl.type = pEl.type === 'password' ? 'text' : 'password';
  });
};
