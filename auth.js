/* Diction - auth.js : email + password login.
 * Two modes, chosen automatically:
 *   - Configured Firebase -> REST Identity Toolkit API (signUp / signInWithPassword / refresh).
 *     No SDK bundle needed; token kept in localStorage, auto-refreshed.
 *   - No config yet (demo mode) -> local account on this device (SHA-256 hashed password).
 * Public API:
 *   init() -> { email } | null      signIn(email, password) -> { email }  (throws Error with friendly msg)
 *   signOut()                       isConfigured()
 *   currentUser() -> { email } | null
 */

import { firebaseConfig, isConfigured } from './firebase-config.js';

const AUTH_KEY = 'diction:v1:auth';        // { email, idToken?, refreshToken?, expiresAt?, local? }
const ACCOUNTS_KEY = 'diction:v1:accounts'; // demo mode: email -> { hash, createdAt }

/* ---------------- tiny storage helpers (auth is allowed its own keys; app data stays in storage.js) ---------------- */

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch (e) { return fallback; }
}
function writeJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* best effort */ }
}
function removeKey(key) {
  try { localStorage.removeItem(key); } catch (e) { /* best effort */ }
}

/* ---------------- password hashing (demo mode) ---------------- */

async function hashPassword(email, password) {
  const data = new TextEncoder().encode('diction::' + email.toLowerCase() + '::' + password);
  if (crypto && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  // extremely old browser fallback: not cryptographically strong, demo only
  let h = 5381;
  const s = String.fromCharCode.apply(null, data);
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return 'f' + h.toString(16);
}

/* ---------------- Firebase REST ---------------- */

const IDP = 'https://identitytoolkit.googleapis.com/v1';
const SECURE = 'https://securetoken.googleapis.com/v1';

async function fbPost(path, body) {
  const url = IDP + '/' + path + '?key=' + encodeURIComponent(firebaseConfig.apiKey);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  } catch (e) {
    throw new Error('Network error. Check your internet connection.');
  }
  let data = null;
  try { data = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok) {
    const code = data && data.error && data.error.message;
    throw new Error(fbErrorMessage(code));
  }
  return data;
}

function fbErrorMessage(code) {
  switch (code) {
    case 'EMAIL_NOT_FOUND': return 'No account found with this email.';
    case 'INVALID_PASSWORD': return 'Wrong email or password.';
    case 'INVALID_LOGIN_CREDENTIALS': return 'Wrong email or password.';
    case 'EMAIL_EXISTS': return 'An account with this email already exists.';
    case 'WEAK_PASSWORD : Password should be at least 6 characters.':
    case 'WEAK_PASSWORD': return 'Password should be at least 6 characters.';
    case 'TOO_MANY_ATTEMPTS_TRY_LATER': return 'Too many attempts. Try again in a few minutes.';
    case 'USER_DISABLED': return 'This account has been disabled.';
    case 'OPERATION_NOT_ALLOWED': return 'Email/password sign-in is not enabled in this Firebase project.';
    case 'INVALID_EMAIL': return 'Enter a valid email address.';
    default:
      if (!code) return 'Sign-in failed. Try again.';
      if (code.indexOf('NETWORK') >= 0) return 'Network error. Check your internet connection.';
      return 'Sign-in failed (' + code.toLowerCase().replace(/[_:]+/g, ' ') + ').';
  }
}

function storeFirebaseSession(data, email) {
  const session = {
    email: email,
    localId: data.localId || '',
    idToken: data.idToken,
    refreshToken: data.refreshToken,
    expiresAt: Date.now() + (Number(data.expiresIn) || 3600) * 1000,
    local: false
  };
  writeJSON(AUTH_KEY, session);
  return session;
}

async function fbSignIn(email, password) {
  try {
    const data = await fbPost('accounts:signInWithPassword', {
      email: email, password: password, returnSecureToken: true
    });
    return storeFirebaseSession(data, email);
  } catch (e) {
    // first time on this email -> create the account silently (app offers "login" only).
    // Newer Firebase merges "no such email" and "wrong password" into
    // INVALID_LOGIN_CREDENTIALS, so on any credential failure we TRY signUp:
    //   signUp success            -> it was a new account, we are in
    //   signUp -> EMAIL_EXISTS     -> it was a wrong password, report that
    const mayBeNew =
      e.message === 'No account found with this email.' ||
      e.message === 'Wrong email or password.';
    if (mayBeNew) {
      try {
        const data = await fbPost('accounts:signUp', {
          email: email, password: password, returnSecureToken: true
        });
        return storeFirebaseSession(data, email);
      } catch (signupErr) {
        if (signupErr.message === 'An account with this email already exists.') {
          throw new Error('Wrong email or password.');
        }
        throw signupErr;
      }
    }
    throw e;
  }
}

async function fbRefresh(session) {
  const url = SECURE + '/token?key=' + encodeURIComponent(firebaseConfig.apiKey);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: session.refreshToken
      })
    });
  } catch (e) { throw new Error('Network error. Check your internet connection.'); }
  let data = null;
  try { data = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok || !data || !data.idToken) throw new Error('Session expired. Please sign in again.');
  session.idToken = data.idToken;
  session.refreshToken = data.refresh_token || session.refreshToken;
  session.expiresAt = Date.now() + (Number(data.expires_in) || 3600) * 1000;
  writeJSON(AUTH_KEY, session);
  return session;
}

/* ---------------- demo (local) mode ---------------- */

async function localSignIn(email, password) {
  const accounts = readJSON(ACCOUNTS_KEY, {});
  const key = email.toLowerCase();
  const hash = await hashPassword(email, password);
  const existing = accounts[key];
  if (existing) {
    if (existing.hash !== hash) throw new Error('Wrong email or password.');
  } else {
    accounts[key] = { hash: hash, createdAt: Date.now() };
    writeJSON(ACCOUNTS_KEY, accounts);
  }
  const session = { email: email, local: true, expiresAt: 0 };
  writeJSON(AUTH_KEY, session);
  return session;
}

/* ---------------- public API ---------------- */

let session = null;

export function currentUser() {
  return session ? { email: session.email } : null;
}

export function authConfigured() { return isConfigured(); }

export async function init() {
  session = readJSON(AUTH_KEY, null);
  if (!session || !session.email) { session = null; return null; }

  if (session.local) return { email: session.email };

  // Firebase session: refresh when expired / near expiry
  if (!session.refreshToken) { removeKey(AUTH_KEY); session = null; return null; }
  if (Date.now() > session.expiresAt - 60000) {
    try { await fbRefresh(session); }
    catch (e) {
      // Network problem: keep the session (app data is local anyway) — only a real
      // auth rejection means the refresh token is dead.
      if (e.message !== 'Network error. Check your internet connection.') {
        removeKey(AUTH_KEY);
        session = null;
        throw e;
      }
    }
  }
  return { email: session.email };
}

export async function signIn(email, password) {
  const mail = String(email || '').trim();
  const pass = String(password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) throw new Error('Enter a valid email address.');
  if (pass.length < 6) throw new Error('Password should be at least 6 characters.');
  if (pass.length > 72) throw new Error('Password is too long.');

  session = isConfigured() ? await fbSignIn(mail, pass) : await localSignIn(mail, pass);
  return { email: session.email };
}

/* One-tap "Sign in with Google": demo identity until a Firebase/Google
   setup exists (firebase-config.js is empty today) — same instant entry. */
export async function googleSignIn() {
  session = { email: 'google-user@diction.app', local: true, provider: 'google', expiresAt: 0 };
  writeJSON(AUTH_KEY, session);
  return { email: session.email };
}

/* Guest: no sign-in at all — data lives only in this browser (the login
   screen warns about that before we get here). */
export async function guestSignIn() {
  session = { email: 'guest@diction.app', local: true, guest: true, expiresAt: 0 };
  writeJSON(AUTH_KEY, session);
  return { email: session.email };
}

export async function signOut() {
  removeKey(AUTH_KEY);
  session = null;
}

/** Call before sensitive calls if the token may be stale (optional belt & braces). */
export async function ensureFreshToken() {
  if (!session || session.local || !session.refreshToken) return;
  if (Date.now() > session.expiresAt - 60000) await fbRefresh(session);
}
