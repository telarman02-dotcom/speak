/* Diction - slice.js : Tab 3, Slice (single-word pronunciation game).
 * Words drift down the screen. Say a word clearly and it is "cut". A word that reaches the bottom
 * counts as missed; missed words are listed at the end and feed the Weak Words bank.
 *
 * Fixed rules (nothing changes mid-round):
 *  - A round is a fixed set of words: 15 random ones from a starter pack, or ONE PART (up to 30 words) of your own list /
 *    of your weak words. It always ends.
 *  - Speed only sets how many words are on screen at once and how long each one stays.
 *  - Time is measured with one monotonic clock that stops while the game is paused.
 *  - One microphone user only: speech recognition. Needs internet, like the Read tab.
 */

import { createRecognizer, recognitionSupported } from './recognizer.js';
import { speakAsync, cancelSpeech } from './speech.js';

/** Exported so tests can shorten them. */
export const TIMING = { countdownMs: 3000, lifeScale: 1, spawnGapMs: 900, endDelayMs: 500, tickMs: 50, fadeMs: 350 };
export const SPEEDS = {
  slow: { label: 'Slow', visible: 1, lifeMs: 10000 },
  medium: { label: 'Medium', visible: 2, lifeMs: 8000 },
  fast: { label: 'Fast', visible: 3, lifeMs: 6000 }
};
export const ROUND_SIZE = 15;   // starter packs only
export const MIN_WORDS = 5;
export const PART_SIZE = 30;          // a list (or the weak words) longer than this is played in parts of 30
export const WEAK_LAST_PART_MIN = 10; // the LAST weak-words part only starts once it has 10 words
export const WEAK_MIN_LETTERS = 3;    // 1-2 letter words ("a", "is") are skipped in the game - the mic rarely hears them

let C = null, root = null, utils = null;
let h, icon, clear, append;
let packs = [];
let selectedId = null;       // survives tab switches
let speedKey = 'medium';     // survives tab switches
let voiceName = '';
let S = null;                // active round
let R = null;                // finished round waiting in the result sheet
let offNet = null;

/* ===================== lifecycle ===================== */

export async function mount(container, ctx) {
  C = ctx; root = container; utils = ctx.utils;
  h = utils.h; icon = utils.icon; clear = utils.clear; append = utils.append;
  try { voiceName = (await ctx.storage.getStats()).voiceName || ''; } catch (e) { voiceName = ''; }
  const onNet = function () { if (!S && root) renderIdle(); };
  window.addEventListener('online', onNet);
  window.addEventListener('offline', onNet);
  offNet = function () { window.removeEventListener('online', onNet); window.removeEventListener('offline', onNet); };
  await loadPacks();
  renderIdle();
}

export function unmount() {
  if (S) hardStop();
  R = null;
  cancelSpeech();
  if (offNet) offNet();
  offNet = null;
  if (C) C.ui.setActions([]);
  root = null; C = null;
}

/* ===================== word packs ===================== */

/** Cut a list into parts of `size`. A leftover shorter than `minLast` joins the part before it (own lists keep their order). */
export function splitIntoParts(words, size, minLast) {
  if (words.length <= size) return [words.slice()];
  const parts = [];
  for (let i = 0; i < words.length; i += size) parts.push(words.slice(i, i + size));
  if (minLast && parts.length > 1 && parts[parts.length - 1].length < minLast) {
    const tail = parts.pop();
    parts[parts.length - 1] = parts[parts.length - 1].concat(tail);
  }
  return parts;
}

function isPlayableWeak(word) { return String(word).replace(/'/g, '').length >= WEAK_MIN_LETTERS; }

/**
 * Weak words in the order they BECAME weak (oldest first), 30 per part: Part 1 = the first 30, Part 2 = the next 30 ...
 * A new weak word always joins the last part; when that has 30, a new part begins.
 * `list` = storage entries ({ word, addedAt }). Always returns at least one (maybe empty) part.
 */
export function makeWeakPacks(list) {
  const seen = new Set();
  const words = [];
  list.slice().sort(function (a, b) {
    return ((a.addedAt || 0) - (b.addedAt || 0)) || String(a.word).localeCompare(String(b.word));
  }).forEach(function (w) {
    if (!w || seen.has(w.word) || !isPlayableWeak(w.word)) return;
    seen.add(w.word);
    words.push(w.word);
  });
  const parts = [];
  for (let i = 0; i < words.length; i += PART_SIZE) parts.push(words.slice(i, i + PART_SIZE));
  if (!parts.length) parts.push([]);
  return parts.map(function (ws, i) {
    return { id: 'weak-' + (i + 1), title: 'Weak words - Part ' + (i + 1), words: ws, kind: 'weak', part: i + 1, last: i === parts.length - 1 };
  });
}

/** A list of your own, as one pack - or as Part 1, Part 2 ... when it has more than 30 words. */
export function makeListPacks(p, words) {
  const parts = splitIntoParts(words, PART_SIZE, MIN_WORDS);
  if (parts.length === 1) return [{ id: p.id, title: p.title, words: parts[0], kind: 'mine', createdAt: p.createdAt }];
  return parts.map(function (ws, i) {
    return { id: p.id + '~' + (i + 1), title: p.title + ' - Part ' + (i + 1), words: ws, kind: 'mine', createdAt: p.createdAt, part: i + 1 };
  });
}

async function loadPacks() {
  const starter = C.starter.wordPacks.map(function (p) { return { id: p.id, title: p.title, words: p.words.slice(), kind: 'starter' }; });
  let weakList = [];
  try { weakList = await C.storage.getWeakWords(); } catch (e) { weakList = []; }
  const weakPacks = makeWeakPacks(weakList);
  let mine = [];
  try {
    const lists = await C.storage.getParagraphs('words');
    lists.forEach(function (p) { mine = mine.concat(makeListPacks(p, utils.cleanWordList(p.text).words)); });
  } catch (e) { C.ui.toast('Could not load your word lists.'); }
  // your own lists first, the built-in packs and the weak-words parts below them
  packs = mine.concat(starter, weakPacks);
  if (!packs.some(function (p) { return p.id === selectedId; })) {
    // a weak part that no longer exists (words were mastered) -> the last weak part; anything else -> the first pack
    selectedId = (/^weak-/.test(String(selectedId)) ? weakPacks[weakPacks.length - 1] : packs[0]).id;
  }
}

function currentPack() { return packs.find(function (p) { return p.id === selectedId; }) || packs[0]; }
function canListen() { return navigator.onLine !== false && recognitionSupported(); }
/** Words needed before this part can start. */
function minWords(pack) { return pack.kind === 'weak' && pack.last ? WEAK_LAST_PART_MIN : MIN_WORDS; }
function roundSize(pack) { return pack.kind === 'starter' ? Math.min(ROUND_SIZE, pack.words.length) : pack.words.length; }
/** Words for a new round: starter packs 15 random ones; a part is played in full, in a random order. */
function pickRoundWords(pack) {
  return shuffle(pack.words).slice(0, roundSize(pack));
}

function shuffle(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/* ===================== idle screen ===================== */

function renderIdle() {
  if (!root) return;
  clear(root);
  const pack = currentPack();
  const speed = SPEEDS[speedKey];

  C.ui.setTitle('Slice');
  C.ui.setActions([plusBtn()]);

  // Read-style dropdown: tap to open the list (your lists first, built-ins below)
  const select = h('button', { class: 'read-select', type: 'button', 'aria-haspopup': 'dialog', on: { click: openPackPicker } },
    h('span', { class: 'read-select-title' }, packLabel(pack)), icon('chevronDown', { size: 18 }));

  const preview = h('div', { class: 'chip-row' });
  const need = minWords(pack);
  pack.words.slice(0, 8).forEach(function (w) { preview.appendChild(h('span', { class: 'tag' }, w)); });
  if (pack.words.length > 8) preview.appendChild(h('span', { class: 'tag' }, '+ ' + (pack.words.length - 8)));

  let hint = null;
  if (pack.words.length < need) {
    hint = h('p', { class: 'footnote slice-hint' }, pack.kind === 'weak'
      ? 'Words you miss in Read or Slice are added here. This part starts at ' + need + ' words (' + pack.words.length + ' now).'
      : 'Add at least ' + need + ' words with the + button.');
  }

  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Speed' });
  Object.keys(SPEEDS).forEach(function (k) {
    seg.appendChild(h('button', {
      class: 'seg-btn', type: 'button', 'aria-pressed': String(k === speedKey),
      on: { click: function () { speedKey = k; renderIdle(); } }
    }, SPEEDS[k].label));
  });

  const card = h('div', { class: 'card slice-card' },
    h('div', { class: 'slice-card-head' },
      h('h2', { class: 'slice-card-title' }, pack.title),
      h('span', { class: 'slice-card-count' }, pack.words.length + (pack.words.length === 1 ? ' word' : ' words'))),
    preview,
    hint,
    h('hr', { class: 'slice-rule' }),
    h('div', { class: 'stack', style: { gap: '8px' } }, h('span', { class: 'caps' }, 'Speed'), seg,
      h('p', { class: 'footnote', style: { margin: '0' } },
        roundSize(pack) + ' words - ' + speed.visible + (speed.visible === 1 ? ' at a time - ' : ' at a time - ') + (speed.lifeMs / 1000) + ' seconds each')));

  const listen = canListen();
  const startBtn = h('button', { class: 'btn btn-primary btn-block', type: 'button', id: 'sliceStart', on: { click: function () { startRound(); } } }, 'Start');
  if (!listen || pack.words.length < need) startBtn.disabled = true;
  const note = listen ? null : h('p', { class: 'footnote slice-offline' },
    recognitionSupported() ? 'Internet required for Live Word Match' : 'Live Word Match is not supported in this browser.');

  root.appendChild(h('div', { class: 'slice-screen' }, select, h('div', { class: 'slice-body' }, card), h('div', { class: 'dock' }, note, startBtn)));
}

/** Topbar [+] — app.js appends the theme toggle and the settings gear after it. */
function plusBtn() {
  return h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Add words', on: { click: openAddWords } }, icon('plus', { size: 22 }));
}

function packLabel(p) {
  return (p.kind === 'weak' || p.part) ? p.title + ' (' + p.words.length + ')' : p.title;
}

function openPackPicker() {
  const list = h('div', { class: 'stack', style: { gap: '8px' } });
  let sheet = null;
  function group(label, rows) {
    if (!rows.length) return;
    list.appendChild(h('span', { class: 'caps' }, label));
    rows.forEach(function (p) {
      const btn = h('button', { class: 'voice-option', type: 'button', 'aria-pressed': String(p.id === selectedId) },
        h('span', { class: 'voice-option-text' },
          h('span', { class: 'voice-option-name' }, p.title),
          h('span', { class: 'voice-option-meta' }, p.words.length + (p.words.length === 1 ? ' word' : ' words'))),
        p.id === selectedId ? icon('check', { size: 18 }) : null);
      btn.addEventListener('click', function () { selectedId = p.id; sheet.close(); renderIdle(); });
      list.appendChild(btn);
    });
  }
  group('My lists', packs.filter(function (p) { return p.kind === 'mine'; }));
  group('Starter packs', packs.filter(function (p) { return p.kind === 'starter'; }));
  group('Weak words', packs.filter(function (p) { return p.kind === 'weak'; }));
  sheet = C.ui.openSheet({ title: 'Choose word list', body: list });
}

/* ===================== add words ===================== */

function openAddWords() {
  const title = h('input', { class: 'input', type: 'text', maxlength: '60', placeholder: 'List name (e.g. My words)', 'aria-label': 'List name' });
  const text = h('textarea', { class: 'input', rows: '7', maxlength: '5000', placeholder: 'Type or paste words. Separate them with spaces, commas or new lines.', 'aria-label': 'Words' });
  const pasteBtn = h('button', { class: 'btn btn-sm', type: 'button', on: { click: async function () {
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip) throw new Error('empty');
      text.value = clip.slice(0, 5000);
      text.focus();
    } catch (e) {
      text.focus();
      C.ui.toast('Long-press the box and tap Paste', 3200);
    }
  } } }, 'Paste from clipboard');
  const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Save');
  let sheet = null;
  saveBtn.addEventListener('click', async function () {
    const cleaned = utils.cleanWordList(text.value);
    const d = cleaned.dropped;
    if (!cleaned.words.length) {
      C.ui.toast(d.short ? 'Words need at least 4 letters.' : 'Add some words first.', 3000);
      return;
    }
    const name = title.value.trim() || utils.deriveTitle(cleaned.words.join(' '));
    saveBtn.disabled = true;
    try {
      const existing = (await C.storage.getParagraphs('words')).find(function (p) { return p.title === name; });
      const merged = utils.cleanWordList((existing ? utils.cleanWordList(existing.text).words : []).concat(cleaned.words));
      const saved = await C.storage.saveParagraph({
        id: existing ? existing.id : undefined, createdAt: existing ? existing.createdAt : undefined,
        title: name, text: merged.words.join('\n'), type: 'words'
      });
      selectedId = saved.id;
      await loadPacks();
      const notes = [];
      if (d.short) notes.push(d.short + ' too short');
      if (d.duplicate) notes.push(d.duplicate + ' repeated');
      if (d.invalid) notes.push(d.invalid + ' not a word');
      C.ui.toast('Saved ' + cleaned.words.length + (cleaned.words.length === 1 ? ' word' : ' words') + (notes.length ? ' (removed: ' + notes.join(', ') + ')' : ''), 3500);
      sheet.close();
      renderIdle();
    } catch (e) { saveBtn.disabled = false; C.ui.toast((e && e.message) || 'Could not save.', 4000); }
  });
  /* Same clean layout as Shadow/Read "+": fields + paste + save (no labels/helper) */
  sheet = C.ui.openSheet({
    title: 'Add words',
    body: h('div', { class: 'stack', style: { gap: '16px' } },
      title,
      text,
      pasteBtn),
    footer: [saveBtn]
  });
}

/* ===================== word matching ===================== */

/** Pronunciation game: exact / same-sounding match — short words need a near-miss, long words tolerate one typo. */
function sameWord(target, heard) {
  if (target === heard) return true;
  if (utils.isHomophone(target, heard)) return true;
  const len = Math.max(target.length, heard.length);
  if (len >= 10 && utils.similarity(target, heard) >= 0.85) return true;
  if (len >= 7 && utils.similarity(target, heard) >= 0.8) return true;
  if (len >= 5 && utils.similarity(target, heard) >= 0.75) return true;   // was exact-only before this
  return false;
}

/** Does any heard word (or two neighbours joined, "comfort able") match the target? */
function heardTarget(target, tokens) {
  for (let i = 0; i < tokens.length; i++) {
    if (sameWord(target, tokens[i])) return true;
    if (i + 1 < tokens.length && sameWord(target, tokens[i] + tokens[i + 1])) return true;
  }
  return false;
}

/* ===================== round ===================== */

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function now() { return S.sw.elapsedMs(); }

function startRound(opts) {
  const pack = (opts && opts.pack) || currentPack();
  const words = (opts && opts.words) || pickRoundWords(pack);
  if (!canListen() || !words.length) return;
  if (!opts && pack.words.length < minWords(pack)) return;

  R = null;
  C.ui.session.enter({ pause: onPause, resume: onResume });
  S = {
    pack: { id: pack.id, title: pack.title }, speedKey: speedKey, speed: SPEEDS[speedKey],
    queue: words.slice(), total: words.length, live: [], lanes: new Set(),
    cuts: [], misses: new Map(), streak: 0, best: 0,
    sw: new utils.Stopwatch(), paused: false, frozen: false, ended: false, playing: false,
    lastSpawn: -1e9, lastWordsAt: performance.now(),
    rec: null, tick: null, endTimer: null, countToken: 0, ui: null
  };
  renderStage();
  S.rec = createRecognizer({
    lang: 'en-IN', revise: true, alternatives: 3,   // also looks at the engine's 2nd and 3rd best guesses
    onWords: onWords, onStatus: setStatus,
    onError: function () { C.ui.session.pause(); C.ui.micDenied(function () { C.ui.session.resume(); }); },
    // keep trying during a round instead of silently giving up mid-game
    onGiveUp: function () {
      const st = S;
      if (!st || st.ended || st.paused) return;
      setTimeout(function () { if (S === st && !st.ended && !st.paused && S.rec) S.rec.start(); }, 500);
    }
  });
  S.rec.start();                       // starts early, so the microphone prompt never appears mid-game
  S.tick = setInterval(tick, TIMING.tickMs);
  runCountdown();
}

function renderStage() {
  clear(root);
  const dot = h('span', { class: 'dot' });
  const pillText = h('span', {}, 'Listening');
  const pill = h('span', { class: 'status-pill', 'data-state': 'listening', role: 'status' }, dot, pillText);
  const pauseBtn = h('button', { class: 'btn', type: 'button', on: { click: onTogglePause } }, icon('pause', { size: 18 }), 'Pause');
  // values are separate spans so labels/values/separators can be spaced with CSS
  const cutVal = h('span', { class: 'slice-stat-v tabular' }, '0/15');
  const missVal = h('span', { class: 'slice-stat-v tabular' }, '0');
  const streakVal = h('span', { class: 'slice-stat-v tabular' }, '0');
  const count = h('div', { class: 'slice-count', 'aria-live': 'polite' }, '');
  const stage = h('div', { class: 'slice-stage' }, count);
  // red Finish — same dock style as Shadow's Stop
  const finishBtn = h('button', { class: 'btn btn-danger', type: 'button', on: { click: function () { endRound(true); } } }, icon('stop', { size: 18 }), 'Finish');

  // stats pill beside Listening — segments + CSS gaps (never rely on raw string spaces)
  function statSeg(label, val) {
    return h('span', { class: 'slice-stat' }, h('span', { class: 'slice-stat-k' }, label), val);
  }
  const statsPill = h('span', { class: 'slice-stats-pill tabular' },
    statSeg('Cut', cutVal),
    h('span', { class: 'slice-stat-sep' }, '\u00b7'),
    statSeg('Missed', missVal),
    h('span', { class: 'slice-stat-sep' }, '\u00b7'),
    statSeg('Streak', streakVal));

  root.appendChild(h('div', { class: 'slice-screen' },
    h('div', { class: 'slice-bar' }, pill, statsPill),
    stage,
    h('div', { class: 'dock slice-dock' }, pauseBtn, finishBtn)));
  C.ui.setActions([plusBtn()]);
  S.ui = { pill: pill, pillText: pillText, cutVal: cutVal, missVal: missVal, streakVal: streakVal, stage: stage, count: count, pauseBtn: pauseBtn };
  updateScore();
}

function setPauseBtn(paused) {
  if (!S || !S.ui) return;
  const b = S.ui.pauseBtn;
  clear(b);
  append(b, icon(paused ? 'play' : 'pause', { size: 16 }), paused ? 'Resume' : 'Pause');
}
function onTogglePause() {
  if (!S) return;
  if (S.paused) C.ui.session.resume();
  else C.ui.session.pause();
}

function setStatus(state) {
  if (!S || !S.ui) return;
  S.ui.pillText.textContent = { listening: 'Listening', reconnecting: 'Reconnecting', paused: 'Paused' }[state] || 'Listening';
  S.ui.pill.setAttribute('data-state', state);
  // While the microphone reconnects nothing you say can be heard, so the round stands still (clock and falling words)
  // and a word is never counted as missed for that time. It carries on the moment the mic is back.
  if (S.playing && !S.paused && !S.ended) {
    if (state === 'reconnecting' || state === 'paused') freezeRound();
    else if (state === 'listening') thawRound();
  }
}

function freezeRound() {
  if (!S || S.frozen) return;
  S.frozen = true;
  S.sw.pause();
  S.live.forEach(function (w) { if (w.anim) { try { w.anim.pause(); } catch (e) { /* ignore */ } } });
}

function thawRound() {
  if (!S || !S.frozen) return;
  S.frozen = false;
  S.lastWordsAt = performance.now();
  S.sw.start();
  S.live.forEach(function (w) { if (w.anim) { try { w.anim.play(); } catch (e) { /* ignore */ } } });
}

function updateScore() {
  if (!S || !S.ui) return;
  S.ui.cutVal.textContent = S.cuts.length + '/' + S.total;
  S.ui.missVal.textContent = String(S.misses.size);
  S.ui.streakVal.textContent = String(S.streak);
}

async function runCountdown() {
  const st = S;
  const token = ++st.countToken;
  const step = TIMING.countdownMs / 3;
  for (let n = 3; n >= 1; n--) {
    if (S !== st || st.ended || st.paused || st.countToken !== token) return;
    st.ui.count.textContent = String(n);
    await sleep(step);
  }
  if (S !== st || st.ended || st.paused || st.countToken !== token) return;
  st.ui.count.textContent = '';
  st.playing = true;
  st.sw.start();
}

function lifeMs() { return Math.max(60, Math.round(S.speed.lifeMs * TIMING.lifeScale)); }

function tick() {
  if (!S || S.ended || S.paused || !S.playing || S.frozen) return;
  const t = now();
  // stall watchdog: words are falling but the engine has gone quiet for too long
  if (S.live.length && performance.now() - S.lastWordsAt > 10000) restartRecognition();
  S.live.slice().forEach(function (w) { if (t >= w.expireAt) missWord(w); });
  while (S.live.length < S.speed.visible && S.queue.length && t - S.lastSpawn >= TIMING.spawnGapMs) spawn(t);
  if (!S.queue.length && !S.live.length && !S.endTimer) {
    const st = S;
    S.endTimer = setTimeout(function () { if (S === st && !st.ended) endRound(false); }, TIMING.endDelayMs);
  }
}

function freeLane() {
  for (let i = 0; i < S.speed.visible; i++) if (!S.lanes.has(i)) return i;
  return 0;
}

function spawn(t) {
  const text = S.queue.shift();
  const lane = freeLane();
  S.lanes.add(lane);
  const el = h('span', { class: 'slice-word' }, text);   // every word renders at the same size
  S.ui.stage.appendChild(el);

  const stageW = S.ui.stage.clientWidth, stageH = S.ui.stage.clientHeight;
  const centers = { 1: [0.5], 2: [0.27, 0.73], 3: [0.2, 0.5, 0.8] }[S.speed.visible];
  const w = el.offsetWidth || 0;
  const left = Math.min(Math.max(centers[lane] * stageW, w / 2 + 8), Math.max(w / 2 + 8, stageW - w / 2 - 8));
  el.style.left = left + 'px';

  const life = lifeMs();
  let anim = null;
  if (typeof el.animate === 'function') {
    // Fruit-toss arc: launched from below the bottom edge, rises to a peak, then falls back out at the bottom.
    const below = stageH + 12;
    const peak = Math.max(0, stageH * (0.08 + Math.random() * 0.14));
    const drift = (Math.random() < 0.5 ? -1 : 1) * (14 + Math.random() * 22);
    const at = function (dx, y) { return 'translate(calc(-50% + ' + dx.toFixed(1) + 'px), ' + Math.round(y) + 'px)'; };
    anim = el.animate([
      { transform: at(-drift, below), offset: 0, easing: 'cubic-bezier(0.2, 0.8, 0.4, 1)' },
      { transform: at(0, peak), offset: 0.42, easing: 'cubic-bezier(0.55, 0, 0.9, 0.45)' },
      { transform: at(drift, below), offset: 1 }
    ], { duration: life, fill: 'forwards' });
  }
  const word = { text: text, norm: utils.normalizeSpoken(text).join(''), lane: lane, el: el, anim: anim, bornAt: t, expireAt: t + life };
  S.live.push(word);
  S.lastSpawn = t;
}

function release(w) {
  const i = S.live.indexOf(w);
  if (i >= 0) S.live.splice(i, 1);
  S.lanes.delete(w.lane);
  if (w.anim) { try { w.anim.pause(); } catch (e) { /* ignore */ } }
}

function fadeOut(w, cls) {
  w.el.classList.add(cls);
  setTimeout(function () { if (w.el.parentNode) w.el.parentNode.removeChild(w.el); }, TIMING.fadeMs);
}

function cutWord(w) {
  release(w);
  S.cuts.push(w.text);
  S.streak++;
  S.best = Math.max(S.best, S.streak);
  fadeOut(w, 'is-cut');
  updateScore();
}

function missWord(w) {
  release(w);
  S.misses.set(w.text, {});
  S.streak = 0;
  fadeOut(w, 'is-miss');
  updateScore();
}

function onWords(words) {
  if (!S || S.ended || S.paused || !S.playing) return;
  S.lastWordsAt = performance.now();
  S.live.slice().forEach(function (w) { if (heardTarget(w.norm, words)) cutWord(w); });
}

/* Chrome's recognition stream sometimes stalls mid-round without any error.
 * If nothing has arrived for a while while words are on screen, force a fresh session. */
function restartRecognition() {
  if (!S || !S.rec || S.ended || S.paused) return;
  S.lastWordsAt = performance.now();
  try { S.rec.pause(); } catch (e) { /* ignore */ }
  try { S.rec.start(); } catch (e) { /* ignore */ }
}

function onPause() {
  if (!S || S.ended) return;
  S.paused = true;
  S.frozen = false;   // the pause takes over from a mic-reconnect freeze
  S.countToken++;
  S.sw.pause();
  S.live.forEach(function (w) { if (w.anim) { try { w.anim.pause(); } catch (e) { /* ignore */ } } });
  if (S.rec) S.rec.pause();
  setPauseBtn(true);
  setStatus('paused');
}

function onResume() {
  if (!S || S.ended) return;
  S.paused = false;
  S.frozen = false;
  S.lastWordsAt = performance.now();
  setPauseBtn(false);
  setStatus('listening');
  S.rec.start();
  if (!S.playing) { runCountdown(); return; }
  S.sw.start();
  S.live.forEach(function (w) { if (w.anim) { try { w.anim.play(); } catch (e) { /* ignore */ } } });
}

function clearTimers(st) {
  clearInterval(st.tick); st.tick = null;
  clearTimeout(st.endTimer); st.endTimer = null;
}

function hardStop() {
  const st = S;
  if (!st) return;
  st.ended = true;
  clearTimers(st);
  if (st.rec) st.rec.destroy();
  S = null;
  try { C.ui.session.exit(); } catch (e) { /* ignore */ }
}

function endRound(early) {
  const st = S;
  if (!st || st.ended) return;
  st.ended = true;
  clearTimers(st);
  if (st.rec) st.rec.destroy();
  st.sw.pause();
  C.ui.session.exit();
  S = null;

  const resolved = st.cuts.length + st.misses.size;
  renderIdle();
  if (!resolved) { C.ui.toast(early ? 'Round stopped' : 'Round finished'); return; }
  R = {
    pack: st.pack, speedKey: st.speedKey, cuts: st.cuts, misses: st.misses, best: st.best,
    total: st.total, seconds: Math.round(st.sw.elapsedSec()),
    accuracy: Math.round(st.cuts.length / resolved * 100), resolved: resolved
  };
  openResultSheet();
}

/* ===================== result sheet ===================== */

function openResultSheet() {
  const res = R;
  const stat = function (value, label) {
    return h('div', { class: 'stat' }, h('span', { class: 'stat-value' }, String(value)), h('span', { class: 'stat-label' }, label));
  };
  const list = h('div', { class: 'chip-row' });
  res.misses.forEach(function (info, word) {
    const chip = h('button', { class: 'chip', type: 'button', 'aria-label': 'Hear the word ' + word,
      on: { click: function () { utils.flashChip(chip); speakAsync(word, { rate: 0.7, voiceName: voiceName }); } } }, word);
    list.appendChild(chip);
  });
  const missedBlock = res.misses.size
    ? h('div', { class: 'stack', style: { gap: '8px' } }, h('span', { class: 'caps' }, 'Missed words'), list)
    : h('p', { class: 'result-summary', style: { margin: '0' } }, 'No missed words.');

  const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Save');
  const againBtn = h('button', { class: 'btn', type: 'button' }, 'Practice missed');
  if (!res.misses.size) againBtn.hidden = true;
  let sheet = null;
  let saved = false;

  async function save() {
    if (saved) return true;
    try {
      const missedObj = {};
      res.misses.forEach(function (info, word) { missedObj[word] = 1; });
      await C.storage.saveSession({
        mode: 'slice', sourceId: res.pack.id, sourceTitle: res.pack.title,
        localDate: utils.localDateStr(), createdAt: Date.now(),
        durationSec: res.seconds, wordCount: res.resolved, wpm: null, accuracyPct: res.accuracy,
        transcript: '', missedWords: Array.from(res.misses.keys()), note: 'Speed: ' + SPEEDS[res.speedKey].label
      }, { missed: missedObj, green: res.cuts });
      saved = true;
      return true;
    } catch (e) {
      C.ui.toast((e && e.message) || 'Could not save. Tap Save to try again.', 4000);
      return false;
    }
  }

  saveBtn.addEventListener('click', async function () {
    saveBtn.disabled = true; againBtn.disabled = true;
    if (await save()) { C.ui.toast('Round saved'); sheet.close(); }
    else { saveBtn.disabled = false; againBtn.disabled = false; }
  });
  againBtn.addEventListener('click', async function () {
    saveBtn.disabled = true; againBtn.disabled = true;
    if (!(await save())) { saveBtn.disabled = false; againBtn.disabled = false; return; }
    const again = { pack: { id: res.pack.id, title: res.pack.title, words: [] }, words: Array.from(res.misses.keys()) };
    sheet.close();
    await sleep(80);
    if (root) { await loadPacks(); startRound(again); }
  });

  sheet = C.ui.openSheet({
    title: 'Round Complete',
    body: h('div', { class: 'stack', style: { gap: '16px' } },
      h('div', { class: 'stat-strip slice-stats' }, stat(res.cuts.length + '/' + res.resolved, 'Cut'), stat(res.accuracy + '%', 'Accuracy'), stat(res.best, 'Best streak')),
      missedBlock,
      h('p', { class: 'footnote', style: { margin: '0' } }, 'Missed words are added to My weak words when you save, so you can practise them here.')),
    footer: [againBtn, saveBtn],
    confirmClose: function () {
      return saved ? true : C.ui.confirm({
        title: 'Close without saving?',
        message: 'This round is not saved yet. If you close now, it will not appear in your Log and your missed words will not be added.',
        confirmLabel: 'Close anyway', cancelLabel: 'Keep open', danger: true
      });
    },
    onClose: function () { cancelSpeech(); R = null; }
  });
}
