/* Diction - app.js : app shell.
 * Boot -> loader -> login gate -> 4-tab routing, bottom sheets, toasts,
 * Android back-swipe state machine, session pause/resume, wake lock, settings, backup.
 *
 * MODULE CONTRACT (shadowing.js, teleprompter.js, slice.js, log.js):
 *   export async function mount(container, ctx) { ... }   // build UI inside container
 *   export function unmount() { ... }                       // stop timers, mic, TTS, listeners
 * ctx = { storage, starter, utils, settings, audio, env, ui }
 *   ui.setTitle(text)              ui.setActions([nodes])        ui.toast(text, ms)
 *   ui.openSheet({title, body, footer, onClose, confirmClose}) -> { close() }  ui.confirm({...}) -> Promise<boolean>
 *   ui.session.enter({ pause(reason), resume() })  ui.session.exit()  ui.session.pause()
 *   ui.openSettings()              ui.micDenied(onGranted)       ui.notice(text)
 *   ui.loadCss(href)               ui.registerCleanup(fn) -> off ui.onSettingsChange(fn) -> off
 *   ctx.audio                      shared TempAudioStore (RAM audio only, wiped automatically)
 */

import * as utils from './utils.js';
import * as storage from './storage.js';
import * as starter from './starterData.js';
import * as auth from './auth.js';
import { initLoginFx } from './login-fx.js';

const { h, icon, clear, append } = utils;
const APP_VERSION = '2.0.0';

const TABS = [
  { id: 'shadow', label: 'Shadow', icon: 'headphones', module: './shadowing.js', css: './shadowing.css' },
  { id: 'read', label: 'Read', icon: 'book', module: './teleprompter.js', css: './teleprompter.css' },
  { id: 'slice', label: 'Slice', icon: 'zap', module: './slice.js', css: './slice.css' },
  { id: 'log', label: 'Log', icon: 'list', module: './log.js', css: './log.css' }
];

const els = {};
const settings = { fontSize: 25, acceptHomophones: true, theme: 'system' };
const settingsListeners = new Set();
const cleanups = new Set();
const audio = new utils.TempAudioStore();
const sheets = [];
let deferredInstall = null;
let current = { id: null, mod: null };
let mountToken = 0;
let sessionState = { active: false, paused: false, handlers: null, layer: null };

/* ===================== Android back-swipe / history state machine ===================== */

const nav = (function () {
  const layers = [];
  let sentinel = false;
  let ignorePop = 0;
  let lastRootBack = 0;
  let exiting = false;
  let releaseTimer = null;

  function ensureSentinel() {
    if (!sentinel) { history.pushState({ diction: 'layer' }, ''); sentinel = true; }
  }
  function scheduleRelease() {
    if (releaseTimer) return;
    releaseTimer = setTimeout(function () {
      releaseTimer = null;
      if (sentinel && layers.length === 0) { sentinel = false; ignorePop++; history.back(); }
    }, 0);
  }
  function push(layer) { layers.push(layer); ensureSentinel(); return layer; }
  function remove(layer) {
    const i = layers.indexOf(layer);
    if (i >= 0) layers.splice(i, 1);
    scheduleRelease();
  }
  function onPop() {
    if (ignorePop > 0) { ignorePop--; return; }
    if (exiting) return;
    const top = layers[layers.length - 1];
    if (top) {
      sentinel = false;
      top.onBack();
      if (layers.length > 0) ensureSentinel();
      return;
    }
    const now = Date.now();
    if (now - lastRootBack < 2000) { exiting = true; history.back(); return; }
    lastRootBack = now;
    toast('Swipe back again to exit', 2000);
    history.pushState({ diction: 'root' }, '');
  }
  function init() {
    history.replaceState({ diction: 'base' }, '');
    history.pushState({ diction: 'root' }, '');
    window.addEventListener('popstate', onPop);
  }
  return { init: init, push: push, remove: remove };
})();

/* ===================== wake lock ===================== */

let wakeSentinel = null;
async function acquireWake() {
  if (!('wakeLock' in navigator)) return;
  try {
    if (wakeSentinel) return;
    wakeSentinel = await navigator.wakeLock.request('screen');
    wakeSentinel.addEventListener('release', function () { wakeSentinel = null; });
  } catch (e) { wakeSentinel = null; }
}
function releaseWake() {
  try { if (wakeSentinel) wakeSentinel.release(); } catch (e) { /* ignore */ }
  wakeSentinel = null;
}

/* ===================== temp audio / cleanup hooks ===================== */

function runCleanups() {
  cleanups.forEach(function (fn) { try { fn(); } catch (e) { console.warn('cleanup failed', e); } });
}
function wipeTemp() { runCleanups(); audio.releaseAll(); }

/* ===================== toasts, notices, banners ===================== */

function toast(msg, ms) {
  const t = h('div', { class: 'toast', role: 'status' }, String(msg));
  els.toastRoot.appendChild(t);
  while (els.toastRoot.childElementCount > 3) els.toastRoot.removeChild(els.toastRoot.firstChild);
  setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, ms || 2600);
}

function showNotice(text) {
  clear(els.notice);
  append(els.notice,
    h('span', {}, String(text)),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Dismiss message', on: { click: hideNotice } }, icon('x', { size: 18 })));
  els.notice.hidden = false;
}
function hideNotice() { els.notice.hidden = true; clear(els.notice); }

/* ---- microphone permission modal ----
   Chrome never re-shows its native prompt after the user picked "Block" (a site
   may not re-ask), so the modal has two views:
   'ask'    → state is still 'prompt': one tap fires Chrome's native prompt.
   'denied' → numbered steps for the actual surface (browser tab vs installed
              app) plus a live watch (poll + visibilitychange): the moment the
              grant appears the modal closes itself and runs the pending action
              (start / resume) — the user never has to tap anything after Allow. */
let micModal = null;

function micPermissionState() {
  try {
    if (navigator.permissions && navigator.permissions.query) {
      return navigator.permissions.query({ name: 'microphone' }).then(
        function (st) { return st.state; },
        function () { return null; }
      );
    }
  } catch (e) { /* unsupported */ }
  return Promise.resolve(null);
}

function micDenied(onGranted) {
  if (micModal) { if (onGranted) micModal.onGranted = onGranted; return; }
  micPermissionState().then(function (state) {
    if (micModal) { if (onGranted) micModal.onGranted = onGranted; return; }
    openMicModal(state === 'denied' ? 'denied' : 'ask', onGranted);
  });
}

function openMicModal(view, onGranted) {
  micModal = { onGranted: onGranted };
  let closed = false, sheet = null, poll = null;
  const standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;

  const askHint = h('p', { class: 'mic-hint', hidden: true },
    'No popup? This window can\u2019t use the mic - open Diction directly (the installed app or GitHub) and try there.');
  const askView = h('div', {},
    h('p', { class: 'mic-why' }, 'Diction needs the microphone to hear you and score your speaking.'),
    askHint);

  /* Mic permission lives in Chrome's per-site settings for THIS origin — never in
     Android's App info (WebAPKs get no mic entry there until Android prompts once,
     and Chrome short-circuits while the site itself is blocked). So both surfaces
     walk the user through Chrome site settings, with the exact address to open. */
  const site = location.host + (location.pathname === '/' ? '' : location.pathname);
  const steps = standalone
    ? ['Open this site in Chrome: ' + site, 'Tap the site icon (lock) in the address bar \u2192 Site settings', 'Microphone \u2192 Allow', 'Come back here - it resumes by itself']
    : ['Tap the site icon (lock) in Chrome\u2019s address bar', 'Open Site settings', 'Microphone \u2192 Allow', 'Come back here - it resumes by itself'];
  const deniedView = h('div', { hidden: true },
    h('p', { class: 'mic-why' }, standalone
      ? 'App info won\u2019t show the mic option - allow it in Chrome for ' + site + ':'
      : 'Chrome has Diction\u2019s microphone blocked. Allow it once:'),
    h('ol', { class: 'mic-steps' }, steps.map(function (s) { return h('li', {}, s); })));

  const actionBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Allow microphone');

  function setView(next) {
    view = next;
    askView.hidden = view !== 'ask';
    deniedView.hidden = view !== 'denied';
    actionBtn.textContent = view === 'ask' ? 'Allow microphone' : 'Check again';
  }
  function watch() {
    micPermissionState().then(function (st) { if (!closed && st === 'granted') finish(true); });
  }
  function cleanup() {
    if (closed) return;
    closed = true;
    clearInterval(poll);
    document.removeEventListener('visibilitychange', onVis);
    micModal = null;
  }
  function finish(ok) {
    if (closed) return;
    const cb = micModal && micModal.onGranted;
    if (sheet) sheet.close(); else cleanup();
    if (ok && cb) { try { cb(); } catch (e) { console.error(e); } }
  }
  function onVis() { if (!document.hidden) watch(); }

  actionBtn.addEventListener('click', function () {
    if (view === 'denied') {
      micPermissionState().then(function (st) {
        if (closed) return;
        if (st === 'granted') finish(true);
        else if (st === 'prompt' || st === null) setView('ask');
        else toast('Still blocked - please follow the steps.');
      });
      return;
    }
    actionBtn.disabled = true;
    let req;
    try { req = navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { req = Promise.reject(e); }
    req.then(function (stream) {
      stream.getTracks().forEach(function (t) { t.stop(); }); /* grant-only probe — release immediately */
      finish(true);
    }, function () {
      actionBtn.disabled = false;
      micPermissionState().then(function (st) {
        if (closed) return;
        if (st === 'denied') setView('denied');
        else askHint.hidden = false;
      });
    });
  });

  poll = setInterval(watch, 2000);
  document.addEventListener('visibilitychange', onVis);
  sheet = openSheet({
    title: 'Microphone',
    body: h('div', {}, askView, deniedView),
    footer: actionBtn,
    onClose: cleanup
  });
  setView(view);
}

function speechSupported() { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); }

function updateBanner() {
  let msg = '';
  if (!navigator.onLine) msg = 'Offline Mode - Live Word Match unavailable';
  else if (!speechSupported()) msg = 'Speech recognition is not supported in this browser - Live Word Match unavailable';
  els.banner.textContent = msg;
  els.banner.hidden = !msg;
}

/* ===================== sheets ===================== */

function openSheet(opts) {
  const prevFocus = document.activeElement;
  const titleId = 'sheet-title-' + utils.uid('t');
  let closed = false;

  const closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', on: { click: function () { requestClose(); } } }, icon('x', { size: 20 }));
  const panel = h('section', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1' },
    h('div', { class: 'sheet-handle', 'aria-hidden': 'true' }),
    h('div', { class: 'sheet-head' }, h('h2', { class: 'sheet-title', id: titleId }, opts.title || ''), closeBtn),
    h('div', { class: 'sheet-body' }, opts.body),
    opts.footer ? h('div', { class: 'sheet-foot' }, opts.footer) : null);
  const backdrop = h('div', { class: 'sheet-backdrop', on: { click: function () { requestClose(); } } });
  const layerEl = h('div', { class: 'sheet-layer' }, panel); /* backdrop lives beside the layer so the tabbar (z45) can sit between them */

  const layer = { type: 'sheet', onBack: function () { requestClose(); } };
  const api = { close: function () { finish(); }, el: panel };

  /* The user closed the sheet (X, outside tap, back). A sheet may ask first via opts.confirmClose()
     (returns true/false or a Promise of it). api.close() stays immediate, e.g. after a successful Save. */
  let asking = false;
  function requestClose() {
    if (closed || asking) return;
    if (typeof opts.confirmClose !== 'function') { finish(); return; }
    let verdict;
    try { verdict = opts.confirmClose(); } catch (e) { verdict = true; }
    if (verdict && typeof verdict.then === 'function') {
      asking = true;
      verdict.then(function (ok) { asking = false; if (ok) finish(); }, function () { asking = false; finish(); });
    } else if (verdict !== false) finish();
  }

  function finish() {
    if (closed) return;
    closed = true;
    const i = sheets.indexOf(api);
    if (i >= 0) sheets.splice(i, 1);
    if (layerEl.parentNode) layerEl.parentNode.removeChild(layerEl);
    if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
    nav.remove(layer);
    els.app.inert = sheets.length > 0;
    try { if (opts.onClose) opts.onClose(); } catch (e) { console.error(e); }
    if (sheets.length === 0) wipeTemp();
    if (prevFocus && document.contains(prevFocus) && typeof prevFocus.focus === 'function') {
      try { prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }

  sheets.push(api);
  els.sheetRoot.appendChild(backdrop);
  els.sheetRoot.appendChild(layerEl);
  els.app.inert = true;
  nav.push(layer);
  try { panel.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  return api;
}

function confirmSheet(opts) {
  return new Promise(function (resolve) {
    let answered = false;
    let sheet = null;
    function answer(v) { if (answered) return; answered = true; resolve(v); if (sheet) sheet.close(); }
    const cancel = h('button', { class: 'btn', type: 'button', on: { click: function () { answer(false); } } }, opts.cancelLabel || 'Cancel');
    const ok = h('button', { class: 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary'), type: 'button', on: { click: function () { answer(true); } } }, opts.confirmLabel || 'Confirm');
    sheet = openSheet({
      title: opts.title || 'Are you sure?',
      body: h('p', { style: { margin: '0', color: 'var(--muted)' } }, opts.message || ''),
      footer: [cancel, ok],
      onClose: function () { if (!answered) { answered = true; resolve(false); } }
    });
  });
}

/* ===================== session control =====================
   No separate top resume bar: the module's own Pause button toggles to Resume. */

function enterSession(handlers) {
  if (sessionState.active) exitSession();
  wipeTemp();
  sessionState = { active: true, paused: false, handlers: handlers || {}, layer: { type: 'session', onBack: function () { pauseSession('back'); } } };
  nav.push(sessionState.layer);
  document.body.classList.add('focus');
  acquireWake();
}

function exitSession() {
  if (!sessionState.active) return;
  const layer = sessionState.layer;
  sessionState = { active: false, paused: false, handlers: null, layer: null };
  nav.remove(layer);
  document.body.classList.remove('focus');
  releaseWake();
}

function pauseSession(reason) {
  if (!sessionState.active || sessionState.paused) return;
  sessionState.paused = true;
  try { if (sessionState.handlers.pause) sessionState.handlers.pause(reason); } catch (e) { console.error(e); }
  releaseWake();
}

function resumeSession() {
  if (!sessionState.active || !sessionState.paused) return;
  sessionState.paused = false;
  acquireWake();
  try { if (sessionState.handlers.resume) sessionState.handlers.resume(); } catch (e) { console.error(e); }
}

/* ===================== settings ===================== */

function applySettings(patch) {
  Object.assign(settings, patch);
  settingsListeners.forEach(function (fn) { try { fn(Object.assign({}, settings)); } catch (e) { console.error(e); } });
}

function downloadText(filename, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
}

function themeAPI() {
  // theme.js always loads first, but never let the UI hard-crash if it did not
  return window.DictionTheme || {
    get: function () { return 'system'; },
    resolve: function (m) { return m === 'dark' ? 'dark' : 'light'; },
    set: function () {},
    toggle: function () {}
  };
}

function openSettings() {
  const homophones = h('button', { class: 'row-switch', type: 'button', role: 'switch', 'aria-checked': String(settings.acceptHomophones) },
    h('span', {}, 'Accept homophones'),
    h('span', { class: 'switch', 'aria-hidden': 'true' }, h('span', { class: 'switch-knob' })));
  homophones.addEventListener('click', async function () {
    const next = homophones.getAttribute('aria-checked') !== 'true';
    homophones.setAttribute('aria-checked', String(next));
    applySettings({ acceptHomophones: next });
    try { await storage.saveSettings({ acceptHomophones: next }); } catch (e) { toast(e.message); }
  });

  const fileInput = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
  fileInput.addEventListener('change', async function () {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    const ok = await confirmSheet({
      title: 'Replace data on this device?',
      message: 'Importing a backup replaces the library, history and weak words stored here.',
      confirmLabel: 'Replace', danger: true
    });
    if (!ok) return;
    try {
      const counts = await storage.importBackup(file);
      const stats = await storage.getStats();
      applySettings({ fontSize: stats.fontSize, acceptHomophones: stats.acceptHomophones });
      toast('Imported: ' + counts.sessions + ' sessions, ' + counts.paragraphs + ' library items' + (counts.trimmed ? ' (trimmed to the app limits)' : ''), 3600);
      refreshTab();
    } catch (e) { toast(e.message || 'Import failed', 4000); }
  });

  const exportBtn = h('button', { class: 'btn btn-sm', type: 'button', style: { flex: '1' }, on: { click: async function () {
    try {
      const text = await storage.exportBackup();
      downloadText('diction-backup-' + utils.localDateStr() + '.json', text);
      toast('Backup saved to Downloads. Move or delete it after storing it safely.', 5000);
    } catch (e) { toast(e.message || 'Export failed', 4000); }
  } } }, icon('download', { size: 16 }), 'Export');
  const importBtn = h('button', { class: 'btn btn-sm', type: 'button', style: { flex: '1' }, on: { click: function () { fileInput.click(); } } }, icon('upload', { size: 16 }), 'Import');

  const logoutBtn = h('button', { class: 'btn btn-block', type: 'button', on: { click: async function () {
    const ok = await confirmSheet({
      title: 'Sign out?',
      message: 'Your practice data stays on this device. You can sign in again anytime.',
      confirmLabel: 'Sign out', danger: true
    });
    if (!ok) return;
    await auth.signOut();
    location.reload();
  } } }, icon('logout', { size: 16 }), 'Sign out');

  const standalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
  let installNode = null;
  if (!standalone && deferredInstall) {
    installNode = h('button', { class: 'btn btn-sm btn-block', type: 'button', on: { click: async function () {
      try { deferredInstall.prompt(); await deferredInstall.userChoice; } catch (e) { /* ignore */ }
      deferredInstall = null;
      if (installNode) installNode.hidden = true;
    } } }, 'Install App');
  }

  const body = h('div', { class: 'stack', style: { gap: '16px' } },
    homophones,
    h('div', { class: 'row' }, exportBtn, importBtn),
    fileInput,
    installNode,
    logoutBtn,
    h('p', { class: 'footnote', style: { margin: '0', textAlign: 'center' } },
      'Diction ' + APP_VERSION + (storage.isPersistent() ? '' : ' - storage blocked, data is not saved')));
  return openSheet({ title: 'Settings', body: body });
}

/* ===================== tabs ===================== */

function loadCss(href) {
  return new Promise(function (resolve) {
    const abs = new URL(href, document.baseURI).href;
    const existing = Array.prototype.find.call(document.querySelectorAll('link[rel="stylesheet"]'), function (l) { return l.href === abs; });
    if (existing) { resolve(); return; }
    const link = h('link', { rel: 'stylesheet', href: href });
    link.addEventListener('load', function () { resolve(); });
    link.addEventListener('error', function () { resolve(); });
    document.head.appendChild(link);
  });
}

function setTitle(text) { els.screenTitle.textContent = text; document.title = text + ' - Diction'; }

/* Modules set their own actions; then the theme toggle, then the settings gear (always last). */
let settingsGear = null;
let themeToggleBtn = null;
function setActions(nodes) {
  clear(els.topActions);
  append(els.topActions, nodes || []);
  if (!themeToggleBtn) {
    const sunIcon = icon('sun', { size: 20, stroke: 1.6 }); sunIcon.classList.add('i-sun');
    const moonIcon = icon('moon', { size: 20, stroke: 1.6 }); moonIcon.classList.add('i-moon');
    themeToggleBtn = h('button', {
      class: 'icon-btn theme-toggle', type: 'button', 'aria-label': 'Switch theme',
      title: 'Switch theme',
      on: { click: function () { themeAPI().toggle(); } }
    }, sunIcon, moonIcon);
  }
  append(els.topActions, themeToggleBtn);
  if (!settingsGear) {
    settingsGear = h('button', {
      class: 'icon-btn', type: 'button', 'aria-label': 'Settings',
      on: { click: openSettings }
    }, icon('settings', { size: 21 }));
  }
  append(els.topActions, settingsGear);
}

function teardownCurrent() {
  if (current.mod && typeof current.mod.unmount === 'function') {
    try { current.mod.unmount(); } catch (e) { console.error('unmount failed', e); }
  }
  current = { id: null, mod: null };
}

function renderModuleError(tab, err) {
  return h('div', { class: 'placeholder' },
    h('h2', {}, 'Could not open ' + tab.label),
    h('p', {}, String((err && err.message) || err)),
    h('button', { class: 'btn btn-sm', type: 'button', style: { marginTop: '16px' }, on: { click: function () { showTab(tab.id, true); } } }, 'Try again'));
}

async function showTab(id, force) {
  if (sessionState.active) return;
  const tab = TABS.find(function (t) { return t.id === id; });
  if (!tab) return;
  if (!force && current.id === id) return;

  teardownCurrent();
  wipeTemp();
  hideNotice();
  els.tabbar.querySelectorAll('.tab').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === id)); });
  setTitle(tab.label);
  setActions([]);
  clear(els.view);
  els.view.scrollTop = 0;
  current = { id: id, mod: null };

  const token = ++mountToken;
  let mod = null;
  try { mod = await import(tab.module); } catch (e) { mod = null; }
  if (token !== mountToken) return;

  if (mod && typeof mod.mount === 'function') {
    await loadCss(tab.css);
    if (token !== mountToken) return;
    current = { id: id, mod: mod };
    try { await mod.mount(els.view, ctx); }
    catch (err) { console.error(err); clear(els.view); els.view.appendChild(renderModuleError(tab, err)); }
  } else {
    clear(els.view);
    els.view.appendChild(h('div', { class: 'placeholder' },
      h('h2', {}, tab.label),
      h('p', {}, 'This screen could not be loaded.')));
  }
}

function refreshTab() { if (current.id) showTab(current.id, true); }

function buildTabbar() {
  TABS.forEach(function (t) {
    els.tabbar.appendChild(h('button', {
      class: 'tab', type: 'button', role: 'tab', 'aria-selected': 'false', 'data-tab': t.id,
      on: { click: function () { showTab(t.id); } }
    }, icon(t.icon, { size: 22 }), h('span', { class: 'tab-label' }, t.label)));
  });
}

function buildTopActions() { setActions([]); }

/* ===================== public ui + ctx ===================== */

const ui = {
  toast: toast,
  openSheet: openSheet,
  confirm: confirmSheet,
  setTitle: setTitle,
  setActions: setActions,
  openSettings: openSettings,
  micDenied: micDenied,
  notice: showNotice,
  loadCss: loadCss,
  showTab: showTab,
  refreshTab: refreshTab,
  registerCleanup: function (fn) { cleanups.add(fn); return function () { cleanups.delete(fn); }; },
  onSettingsChange: function (fn) { settingsListeners.add(fn); return function () { settingsListeners.delete(fn); }; },
  session: {
    enter: enterSession,
    exit: exitSession,
    pause: function () { pauseSession('button'); },
    resume: function () { resumeSession(); },
    isActive: function () { return sessionState.active; },
    isPaused: function () { return sessionState.paused; }
  },
};

const ctx = {
  storage: storage,
  starter: starter,
  utils: utils,
  settings: settings,
  audio: audio,
  ui: ui,
  env: {
    get online() { return navigator.onLine; },
    get speechSupported() { return speechSupported(); }
  }
};

/* ===================== login gate ===================== */

let loginFx = null;

function showLogin() {
  els.login.hidden = false;
  // restart entrance animations
  els.login.classList.remove('is-in');
  void els.login.offsetWidth;
  els.login.classList.add('is-in');
  document.title = 'Sign in - Diction';
  if (loginFx) loginFx.refresh(); // centre the background effect on the headline
  // no auto-focus: on phones it would pop the keyboard over the headline
}

function hideLogin() {
  els.login.hidden = true;
  els.login.classList.remove('is-in');
}

function bindLogin() {
  const errEl = document.getElementById('loginError');
  const googleBtn = document.getElementById('loginGoogle');
  const guestBtn = document.getElementById('loginGuest');

  const themeBtn = document.getElementById('loginTheme');
  themeBtn.addEventListener('click', function () { themeAPI().toggle(); });

  /* ---- PWA install (login topbar, left of the theme toggle) ----
     Tap → the browser's own install popup (no custom text). Browsers without
     the prompt API get one useful instruction line — nothing else. */
  const installBtn = document.getElementById('loginInstall');
  let installPrompt = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); /* keep the event so we can show the native prompt on tap */
    installPrompt = e;
    if (installBtn) installBtn.dataset.prompt = 'ready';
  });
  window.addEventListener('appinstalled', function () {
    installPrompt = null;
    if (installBtn) installBtn.hidden = true;
  });
  if (installBtn) {
    if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true) {
      installBtn.hidden = true; /* already installed */
    }
    installBtn.addEventListener('click', function () {
      if (installPrompt) {
        const p = installPrompt;
        installPrompt = null;
        try {
          p.prompt();
          if (p.userChoice) p.userChoice.then(function (c) { if (c && c.outcome === 'accepted' && installBtn) installBtn.hidden = true; });
        } catch (err) { /* ignore */ }
        return;
      }
      showInstallHelp();
    });
  }
  /* The manual way to install differs by phone: iPhone/iPad use Share, Android Chrome uses the menu. */
  function installHelpText() {
    const ua = navigator.userAgent || '';
    const isApple = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    return isApple ? 'Share \u2192 Add to Home Screen' : 'Menu (\u22EE) \u2192 Install app';
  }
  function showInstallHelp() {
    if (document.getElementById('installHelp')) return;
    const wrap = h('div', {
      class: 'install-help', id: 'installHelp',
      on: { click: function (e) { if (e.target === wrap) wrap.remove(); } }
    },
      h('div', { class: 'install-help-card', role: 'dialog', 'aria-label': 'Install app' },
        h('p', { class: 'install-help-text' }, installHelpText()),
        h('button', { class: 'btn btn-primary', type: 'button', on: { click: function () { wrap.remove(); } } }, 'Got it')));
    document.body.appendChild(wrap);
  }

  function showError(msg) {
    errEl.textContent = msg;
    errEl.hidden = false;
  }
  function clearError() { errEl.hidden = true; errEl.textContent = ''; }

  /* "Sign in with [G]" — one tap (demo identity until Firebase/Google is configured) */
  googleBtn.addEventListener('click', async function () {
    clearError();
    googleBtn.disabled = true;
    googleBtn.classList.add('is-busy');
    try {
      await auth.googleSignIn();
      enterApp();
    } catch (err) {
      showError((err && err.message) || 'Sign-in failed. Try again.');
      googleBtn.disabled = false;
      googleBtn.classList.remove('is-busy');
    }
  });

  /* "Continue without signing in" — warn first, enter only on Confirm */
  guestBtn.addEventListener('click', async function () {
    clearError();
    guestBtn.disabled = true;
    try {
      const confirmed = await confirmSheet({
        title: 'Continue without signing in?',
        message: 'Your data - including your Log history - is saved only in this browser. If you clear this browser\u2019s cookies or site data, it will be deleted for good. Without signing in, neither you nor Diction can recover it.',
        confirmLabel: 'Confirm',
        cancelLabel: 'Cancel',
        danger: true
      });
      if (!confirmed) { guestBtn.disabled = false; return; }
      await auth.guestSignIn();
      enterApp();
    } catch (err) {
      showError((err && err.message) || 'Could not continue. Try again.');
      guestBtn.disabled = false;
    }
  });
}

function enterApp() {
  hideLogin();
  els.app.hidden = false;
  bootApp().catch(function (e) {
    console.error(e);
    // never leave the user on a blank screen
    els.app.hidden = true;
    showLogin();
    const errEl = document.getElementById('loginError');
    if (errEl) { errEl.textContent = 'Could not start the app: ' + ((e && e.message) || e); errEl.hidden = false; }
  });
}

/* ===================== service worker ===================== */

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const go = function () { navigator.serviceWorker.register('./sw.js').catch(function (e) { console.warn('SW registration failed', e); }); };
  if (document.readyState === 'complete') go(); else window.addEventListener('load', go);
}

/* ===================== app boot (after login) ===================== */

let appBooted = false;
let appListenersBound = false;
let lastErrorToast = 0;
function reportError(msg) {
  const now = Date.now();
  if (now - lastErrorToast < 3000) return;
  lastErrorToast = now;
  toast('Error: ' + String(msg).slice(0, 120), 4500);
}

async function bootApp() {
  if (appBooted) { refreshTab(); return; }
  appBooted = true;

  try {
    nav.init();
    buildTabbar();
    buildTopActions();
    updateBanner();

    if (!appListenersBound) {
      appListenersBound = true;
      window.addEventListener('online', updateBanner);
      window.addEventListener('offline', updateBanner);
      window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferredInstall = e; });
      window.addEventListener('appinstalled', function () { deferredInstall = null; });
      window.addEventListener('pagehide', function () { wipeTemp(); releaseWake(); });
      document.addEventListener('visibilitychange', function () { if (document.hidden) pauseSession('hidden'); });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && sheets.length) sheets[sheets.length - 1].close();
      });
      window.addEventListener('error', function (e) { reportError(e.message); });
      window.addEventListener('unhandledrejection', function (e) { reportError(e.reason && e.reason.message ? e.reason.message : e.reason); });
    }

    try {
      const stats = await storage.getStats();
      applySettings({ fontSize: stats.fontSize, acceptHomophones: stats.acceptHomophones });
    } catch (e) { console.warn('settings load failed', e); }
    if (!storage.isPersistent()) showNotice('This browser is blocking storage. Practice works, but nothing will be saved.');

    await showTab('shadow');
  } catch (e) {
    appBooted = false; // allow a retry via enterApp's error path
    throw e;
  }
}

/* ===================== root boot ===================== */

async function boot() {
  ['app', 'view', 'screenTitle', 'topActions', 'tabbar', 'banner', 'notice', 'resumeBar', 'sheetRoot', 'toastRoot', 'loader', 'login']
    .forEach(function (id) { els[id] = document.getElementById(id); });

  bindLogin();
  loginFx = initLoginFx(document.getElementById('loginFx'), document.querySelector('.login-hero'), els.login);
  registerServiceWorker(); // at app start, so Install also works from the login screen

  const loader = els.loader;
    const minLoaderMs = 1200; // let the ripple-pulse loader breathe once before it fades
  const t0 = Date.now();

  let user = null;
  let authError = null;
  try { user = await auth.init(); }
  catch (e) { authError = e; user = null; }

  const wait = Math.max(0, minLoaderMs - (Date.now() - t0));
  setTimeout(function () {
    loader.classList.add('is-done');
    setTimeout(function () { loader.hidden = true; }, 500);

    if (user && !authError) {
      els.app.hidden = false;
      bootApp();
    } else {
      showLogin();
      if (authError) {
        // stored Firebase session could not be refreshed -> sit on login with a hint
        const errEl = document.getElementById('loginError');
        if (errEl) { errEl.textContent = authError.message; errEl.hidden = false; }
      }
    }
  }, wait);
}

boot();
