// ============================================================
// SHARED INTERNAL ACCESS GATE (Commodity & Cari Penumpang)
// Protects sensitive passenger/commodity tabs behind a shared
// SHA-256 salted credential check stored in sessionStorage.
// ============================================================

const AUTH_SESSION_KEY = 'termidash_lookup_session_v1';
const AUTH_SALT = 'TermiDash::Lookup::';
const AUTH_EXPECTED_HASH = 'd3da5634a17d7b61caf090f053eb086d8c3e4fd5a033487a725d04b6f4d6d10e';

const listeners = new Set();

// Pure-JS SHA-256 (works identically on HTTPS and local HTTP previews)
function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str);
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];

  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  for (let i = 0; i < paddedLen; i += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(i + t * 4, false);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return H.map(x => x.toString(16).padStart(8, '0')).join('');
}

export const verifyInternalCredentials = (username, password) => {
  const u = String(username || '').trim().toLowerCase();
  const p = String(password || '');
  if (!u || !p) return false;
  return sha256Hex(`${AUTH_SALT}${u}::${p}`) === AUTH_EXPECTED_HASH;
};

export const isInternalUnlocked = () => {
  try {
    return sessionStorage.getItem(AUTH_SESSION_KEY) === '1';
  } catch (_) {
    return false;
  }
};

export const setInternalUnlocked = (val) => {
  try {
    if (val) sessionStorage.setItem(AUTH_SESSION_KEY, '1');
    else sessionStorage.removeItem(AUTH_SESSION_KEY);
  } catch (_) {}
  listeners.forEach(fn => {
    try { fn(Boolean(val)); } catch (_) {}
  });
};

export const onInternalAuthChange = (cb) => {
  listeners.add(cb);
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
        <button type="submit" class="btn btn-navy lookup-submit-btn">${buttonLabel}</button>
      </form>
    </div>
  </section>
`;

/**
 * Bind form submit & password visibility toggle for a gate instance.
 */
export const wireAccessGate = (prefix, onSuccess) => {
  document.getElementById(`${prefix}-login-form`)?.addEventListener('submit', (e) => {
    e.preventDefault();
    const uEl = document.getElementById(`${prefix}-username`);
    const pEl = document.getElementById(`${prefix}-password`);
    const errEl = document.getElementById(`${prefix}-login-error`);

    if (verifyInternalCredentials(uEl?.value, pEl?.value)) {
      if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
      if (pEl) pEl.value = '';
      setInternalUnlocked(true);
      if (typeof onSuccess === 'function') onSuccess();
    } else {
      if (errEl) {
        errEl.textContent = 'Username atau password tidak sesuai. Silakan periksa kembali.';
        errEl.hidden = false;
      }
      pEl?.focus();
    }
  });

  document.getElementById(`${prefix}-toggle-pass`)?.addEventListener('click', () => {
    const pEl = document.getElementById(`${prefix}-password`);
    if (!pEl) return;
    pEl.type = pEl.type === 'password' ? 'text' : 'password';
  });
};
