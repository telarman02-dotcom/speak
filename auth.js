/* Diction - auth.js : session gate (demo mode).
 * Login = one-tap Google (demo identity) ya Continue without signing in (guest).
 * Koi password nahi liya jaata, koi backend nahi — session localStorage me rehta
 * hai aur practice data storage.js ki apni keys me (auth se alag).
 * Real Firebase/Google sign-in future me add hoga; firebase-config.js placeholder ready.
 * Public API:
 *   init() -> { email } | null      signOut()
 *   googleSignIn() -> { email }     guestSignIn() -> { email }
 */

const AUTH_KEY = 'diction:v1:auth'; // { email, local: true, provider?, guest? }
const LEGACY_ACCOUNTS_KEY = 'diction:v1:accounts'; // pre-r15 demo password hashes — wiped on boot

/* ---------------- tiny storage helpers (auth owns its keys; app data stays in storage.js) ---------------- */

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

/* ---------------- public API ---------------- */

let session = null;

export async function init() {
  removeKey(LEGACY_ACCOUNTS_KEY); /* purge old email/password demo hashes — no credentials ever stored */
  session = readJSON(AUTH_KEY, null);
  if (!session || !session.email) { session = null; return null; }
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
