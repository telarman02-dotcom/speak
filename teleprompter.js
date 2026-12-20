/* Diction - teleprompter.js : Tab 2, Read (Word Match / Reading Check).
 * You read a paragraph aloud; every word turns green (heard), red (skipped/missed) as you go.
 * This is a speech-to-text estimate, not a certified pronunciation grader.
 */

import { Matcher } from './matcher.js';
import { createRecognizer, recognitionSupported } from './recognizer.js';
import { speakAsync, cancelSpeech } from './speech.js';

/** Exported so tests can shorten them. */
export const TIMING = { lastWordMs: 3000, doneDelayMs: 500, scrollAnchor: 0.35 };

const MIN_SIZE = 18, MAX_SIZE = 32;

let C = null, root = null, utils = null;
let h, icon, clear, append;
let items = [];
let selectedId = null;       // survives tab switches
let voiceName = '';
let S = null;                // active reading session
let R = null;                // finished session waiting in the result sheet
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
  await loadItems();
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

/* ===================== texts ===================== */

/** Topbar [+] — app.js appends the theme toggle and the settings gear after it.
 *  Mid-session it first abandons the running session so state never leaks. */
function plusBtn() {
  return h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Add text', on: { click: function () {
    if (S && !S.ended) hardStop();
    openAddText();
  } } }, icon('plus', { size: 22 }));
}

async function loadItems() {
  const starter = C.starter.teleprompterPassages.map(function (p) { return { id: p.id, title: p.title, text: p.text, user: false }; });
  let mine = [];
  try {
    const list = await C.storage.getParagraphs('teleprompter');
    mine = list.map(function (p) { return { id: p.id, title: p.title, text: p.text, user: true }; });
  } catch (e) { C.ui.toast('Could not load your saved texts.'); }
  items = starter.concat(mine);
  if (!items.some(function (t) { return t.id === selectedId; })) selectedId = items[0].id;
}

function current() { return items.find(function (t) { return t.id === selectedId; }) || items[0]; }

function canListen() { return navigator.onLine !== false && recognitionSupported(); }

function sliderFill(value) {
  const t = (value - MIN_SIZE) / (MAX_SIZE - MIN_SIZE);
  return 'calc(' + (t * 100).toFixed(2) + '% + ' + ((0.5 - t) * 18).toFixed(2) + 'px)';
}

function buildText(tokens) {
  const p = h('p', { class: 'read-text' });
  const spans = [];
  tokens.forEach(function (t, i) {
    const s = h('span', { class: 'tok' }, t.raw);
    spans.push(s);
    p.appendChild(s);
    if (!t.joinNext && i < tokens.length - 1) p.appendChild(document.createTextNode(' '));
  });
  return { p: p, spans: spans };
}

/* Scroll word reveal — rolling 2-line window:
 * only the reading line + the next 2 lines are clear; everything else stays blurred.
 * The window follows the reading position, so a fast scroll never "loads" the whole text. */
function attachWordReveal(scroll, spans, getAnchorY) {
  let raf = 0;
  function update() {
    raf = 0;
    if (!scroll.isConnected || !spans.length) return;
    const top = scroll.scrollTop;
    const first = spans[0];
    // line PITCH (computed line-height), not the span's own box — counts real lines
    const cs = getComputedStyle(first);
    let lineH = parseFloat(cs.lineHeight);
    if (!lineH || Number.isNaN(lineH)) lineH = first.offsetHeight || 40;
    const anchor = getAnchorY ? getAnchorY(top) : 0;           // viewport-y of the reading position
    const start = anchor - lineH * 0.5;                        // hide the line above the window
    const end = anchor + lineH * 3.05;                         // current line + exactly two below
    // read every position first, then write: changing a class between reads forced a fresh layout for EVERY word
    const ys = new Array(spans.length);
    for (let i = 0; i < spans.length; i++) ys[i] = spans[i].offsetTop - top;
    for (let i = 0; i < spans.length; i++) {
      const want = ys[i] >= start && ys[i] < end;               // non-cumulative rolling window
      const el = spans[i];
      if (el.classList.contains('lit') !== want) el.classList.toggle('lit', want);   // only touch words that changed
    }
  }
  function onScroll() {
    if (!raf) raf = requestAnimationFrame(update);
  }
  scroll.addEventListener('scroll', onScroll, { passive: true });
  // initial paint: element may not be in the DOM yet when this runs
  requestAnimationFrame(update);
  requestAnimationFrame(function () { requestAnimationFrame(update); });
  return {
    update: function () { if (!raf && scroll.isConnected) raf = requestAnimationFrame(update); },
    detach: function () {
      scroll.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    }
  };
}

/* ===================== idle screen ===================== */

function renderIdle() {
  if (!root) return;
  clear(root);
  const item = current();
  const tokens = utils.scriptTokens(item.text);

  C.ui.setTitle('Read');
  C.ui.setActions([plusBtn()]);

  const select = h('button', { class: 'read-select', type: 'button', 'aria-haspopup': 'dialog', on: { click: openPicker } },
    h('span', { class: 'read-select-title' }, item.title), icon('chevronDown', { size: 18 }));

  const text = buildText(tokens);
  const scroll = h('div', { class: 'read-scroll' }, text.p);
  scroll.style.setProperty('--read-size', C.settings.fontSize + 'px');
  attachWordReveal(scroll, text.spans); // auto-disposes: listener dies with the element

  const value = h('span', { class: 'tabular read-size-value' }, C.settings.fontSize + 'px');
  const range = h('input', { type: 'range', min: String(MIN_SIZE), max: String(MAX_SIZE), step: '1', value: String(C.settings.fontSize), 'aria-label': 'Reading size' });
  const fill = h('div', { class: 'slider-fill' });
  fill.style.width = sliderFill(C.settings.fontSize);
  range.addEventListener('input', function () {
    const v = Number(range.value);
    C.settings.fontSize = v;
    value.textContent = v + 'px';
    fill.style.width = sliderFill(v);
    scroll.style.setProperty('--read-size', v + 'px');
  });
  range.addEventListener('change', async function () {
    try { await C.storage.saveSettings({ fontSize: Number(range.value) }); } catch (e) { C.ui.toast(e.message || 'Could not save.'); }
  });
  const sizeStrip = h('div', { class: 'read-size' },
    h('div', { class: 'slider read-slider' }, h('div', { class: 'slider-track' }), fill, range), value);

  const listen = canListen();
  const startBtn = h('button', { class: 'btn btn-primary btn-block', type: 'button', id: 'readStart', on: { click: startReading } }, 'Start Reading');
  if (!listen || !tokens.length) startBtn.disabled = true;
  const note = listen ? null : h('p', { class: 'footnote read-offline' },
    recognitionSupported() ? 'Internet required for Live Word Match' : 'Live Word Match is not supported in this browser.');

  root.appendChild(h('div', { class: 'read-screen' }, select, sizeStrip, scroll, h('div', { class: 'dock' }, note, startBtn)));
}

function openPicker() {
  const list = h('div', { class: 'stack', style: { gap: '8px' } });
  let sheet = null;
  function group(label, rows) {
    if (!rows.length) return;
    list.appendChild(h('span', { class: 'caps' }, label));
    rows.forEach(function (t) {
      const words = utils.countWords(t.text);
      const btn = h('button', { class: 'voice-option', type: 'button', 'aria-pressed': String(t.id === selectedId) },
        h('span', { class: 'voice-option-text' }, h('span', { class: 'voice-option-name' }, t.title), h('span', { class: 'voice-option-meta' }, words + ' words')),
        t.id === selectedId ? icon('check', { size: 18 }) : null);
      btn.addEventListener('click', function () { selectedId = t.id; sheet.close(); renderIdle(); });
      list.appendChild(btn);
    });
  }
  group('My texts', items.filter(function (t) { return t.user; }));
  group('Starter texts', items.filter(function (t) { return !t.user; }));
  sheet = C.ui.openSheet({ title: 'Choose text', body: list });
}

function openAddText() {
  const title = h('input', { class: 'input', type: 'text', maxlength: '120', placeholder: 'Title (optional)', 'aria-label': 'Title' });
  const maxChars = (C.storage && C.storage.MAX_TEXT_CHARS) || 10000;
  const text = h('textarea', { class: 'input', rows: '8', maxlength: String(maxChars), placeholder: 'Paste or type the text you want to read aloud...', 'aria-label': 'Text to read' });
  const pasteBtn = h('button', { class: 'btn btn-sm', type: 'button', on: { click: async function () {
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip) throw new Error('empty');
      text.value = clip.slice(0, maxChars);
      text.focus();
    } catch (e) { text.focus(); C.ui.toast('Long-press the box and tap Paste', 3200); }
  } } }, 'Paste from clipboard');
  const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Save');
  let sheet = null;
  saveBtn.addEventListener('click', async function () {
    const clean = utils.cleanPasted(text.value);
    if (!utils.scriptTokens(clean).length) { C.ui.toast('Add some text first.'); return; }
    const name = title.value.trim() || utils.deriveTitle(clean);
    saveBtn.disabled = true;
    try {
      const parts = utils.chunkText(name, clean);
      // all parts are saved together: either every part or none
      const savedParts = await C.storage.saveParagraphs(parts.map(function (part) {
        return { title: part.title, text: part.text, type: 'teleprompter' };
      }));
      selectedId = savedParts[0].id;
      await loadItems();
      C.ui.toast(parts.length > 1 ? 'Saved in ' + parts.length + ' parts' : 'Saved');
      sheet.close();
      renderIdle();
    } catch (e) { saveBtn.disabled = false; C.ui.toast((e && e.message) || 'Could not save.', 4000); }
  });
  sheet = C.ui.openSheet({
    title: 'Add text to read',
    body: h('div', { class: 'stack', style: { gap: '16px' } },
      title,
      h('div', { class: 'stack', style: { gap: '8px' } }, text, pasteBtn)),
    footer: [saveBtn]
  });
}

/* ===================== reading session ===================== */

function startReading() {
  if (!canListen()) return;
  const item = current();
  const tokens = utils.scriptTokens(item.text);
  if (!tokens.length) return;

  R = null;
  C.ui.session.enter({ pause: onPause, resume: onResume });
  S = {
    item: item, tokens: tokens,
    matcher: new Matcher(tokens, { acceptHomophones: C.settings.acceptHomophones }),
    sw: new utils.Stopwatch(), spoken: 0, transcript: [],
    paused: false, ended: false, lastActivity: performance.now(),
    rec: null, watch: null, doneTimer: null, spans: [], scroll: null, ui: null, lit: -1
  };
  renderActive();
  S.sw.start();
  S.rec = createRecognizer({
    lang: 'en-IN',
    releaseMs: 350,   // the last word of a phrase no longer waits for the engine's final result
    onWords: onWords,
    onStatus: setStatus,
    onError: function () { C.ui.session.pause(); C.ui.micDenied(function () { C.ui.session.resume(); }); },
    onGiveUp: function () { C.ui.session.pause(); }
  });
  S.rec.start();
  S.watch = setInterval(watchLastWord, 250);
  paintAll();
  scrollToActive(true);
}

function renderActive() {
  clear(root);
  const dot = h('span', { class: 'dot' });
  const pillText = h('span', {}, 'Listening');
  const pill = h('span', { class: 'status-pill', 'data-state': 'listening', role: 'status' }, dot, pillText);
  const pauseBtn = h('button', { class: 'btn', type: 'button', on: { click: onTogglePause } }, icon('pause', { size: 18 }), 'Pause');
  const text = buildText(S.tokens);
  const scroll = h('div', { class: 'read-scroll reading' }, text.p);
  scroll.style.setProperty('--read-size', C.settings.fontSize + 'px');
  // same dock as every other tab: Pause/Resume on the left, red Finish on the right
  const finishBtn = h('button', { class: 'btn btn-danger', type: 'button', on: { click: function () { endSession(true); } } }, icon('stop', { size: 18 }), 'Finish');

  root.appendChild(h('div', { class: 'read-screen' },
    h('div', { class: 'read-bar' }, pill),
    scroll,
    h('div', { class: 'dock read-dock' }, pauseBtn, finishBtn)));
  C.ui.setActions([plusBtn()]);
  S.spans = text.spans; S.scroll = scroll; S.ui = { pill: pill, pillText: pillText, pauseBtn: pauseBtn };
  // same rolling 2-line window, anchored to the word being read
  S.reveal = attachWordReveal(scroll, text.spans, function (top) {
    const a = S && S.spans[S.matcher.index];
    return a ? a.offsetTop - top : 0;
  });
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
  // never show "Paused" while the session is actually running (recognizer glitches) —
  // onPause() sets the paused label itself, so the pill and the button can't disagree
  if (state === 'paused' && !S.paused) state = 'listening';
  const label = { listening: 'Listening', reconnecting: 'Reconnecting', paused: 'Paused' }[state] || 'Listening';
  S.ui.pillText.textContent = label;
  S.ui.pill.setAttribute('data-state', state);
}

function paint(i) {
  const el = S.spans[i];
  if (!el) return;
  const m = S.matcher;
  const state = m.states[i];
  // classList (not className) so the reveal window's `lit` class survives
  el.classList.remove('green', 'red', 'active');
  if (state !== 'unread') el.classList.add(state);
  else if (i === m.index && !m.done) el.classList.add('active');
}

function paintAll() { for (let i = 0; i < S.spans.length; i++) paint(i); }

function refresh(changed) {
  changed.forEach(paint);
  if (S.lit >= 0) paint(S.lit);
  S.lit = S.matcher.done ? -1 : S.matcher.index;
  if (S.lit >= 0) paint(S.lit);
  if (S.reveal) S.reveal.update();
  scrollToActive(false);
}

function scrollToActive(instant) {
  const i = Math.min(S.matcher.index, S.spans.length - 1);
  const el = S.spans[i], sc = S.scroll;
  if (!el || !sc) return;
  const target = Math.max(0, el.offsetTop - sc.clientHeight * TIMING.scrollAnchor);
  if (!instant && Math.abs(sc.scrollTop - target) < 24) return;
  if (typeof sc.scrollTo === 'function') {
    try { sc.scrollTo({ top: target, behavior: instant ? 'auto' : 'smooth' }); return; } catch (e) { /* fall through */ }
  }
  sc.scrollTop = target;
}

function onWords(words) {
  if (!S || S.ended || S.paused) return;
  const wasLast = S.matcher.index >= S.tokens.length - 1;
  S.spoken += words.length;
  for (const w of words) S.transcript.push(w);
  const changed = S.matcher.feed(words);
  S.lastActivity = performance.now();
  refresh(changed);
  if (S.matcher.done && !S.doneTimer) {
    const st = S;
    S.doneTimer = setTimeout(function () { if (S === st && !st.ended) endSession(false); }, TIMING.doneDelayMs);
  } else if (!wasLast && S.matcher.index >= S.tokens.length - 1) {
    S.lastActivity = performance.now();   // reached the last word: the 3 s silence timer starts now
  }
}

function watchLastWord() {
  if (!S || S.ended || S.paused) return;
  const m = S.matcher;
  if (m.index === S.tokens.length - 1 && performance.now() - S.lastActivity > TIMING.lastWordMs) {
    m.flush();
    if (m.index === S.tokens.length - 1) { refresh(m.finishLast()); }
    else refresh([]);
    endSession(false);
  }
}

function onPause() {
  if (!S || S.ended) return;
  S.paused = true;
  S.sw.pause();
  if (S.rec) S.rec.pause();
  setPauseBtn(true);
  setStatus('paused');
}

function onResume() {
  if (!S || S.ended) return;
  S.paused = false;
  S.sw.start();
  S.lastActivity = performance.now();
  setPauseBtn(false);
  setStatus('listening');
  S.rec.start();
}

function clearTimers(st) {
  clearInterval(st.watch); st.watch = null;
  clearTimeout(st.doneTimer); st.doneTimer = null;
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

function endSession(early) {
  const st = S;
  if (!st || st.ended) return;
  st.ended = true;
  clearTimers(st);
  if (st.rec) st.rec.destroy();
  st.sw.pause();
  st.matcher.flush();
  C.ui.session.exit();
  S = null;

  const counts = st.matcher.counts();
  const seconds = st.sw.elapsedSec();
  renderIdle();
  if (counts.attempted === 0) { C.ui.toast(early ? 'Session stopped' : 'No words were heard.'); return; }
  R = {
    item: st.item,
    accuracy: Math.round(counts.green / counts.attempted * 100),
    wpm: seconds > 0 ? Math.round(st.spoken / (seconds / 60)) : 0,
    spoken: st.spoken,
    seconds: Math.round(seconds),
    missed: st.matcher.missedCounts(),
    green: st.matcher.greenWords(),
    transcript: st.transcript.join(' ').slice(0, 20000)
  };
  openResultSheet();
}

/* ===================== result sheet ===================== */

function openResultSheet() {
  const res = R;
  const stat = function (value, label) {
    return h('div', { class: 'stat' }, h('span', { class: 'stat-value' }, String(value)), h('span', { class: 'stat-label' }, label));
  };
  const chips = h('div', { class: 'chip-row' });
  res.missed.forEach(function (count, word) {
    const chip = h('button', {
      class: 'chip', type: 'button', 'aria-label': 'Hear the word ' + word,
      on: { click: function () { utils.flashChip(chip); speakAsync(word, { rate: 0.7, voiceName: voiceName }); } }
    }, count > 1 ? word + ' x' + count : word);
    chips.appendChild(chip);
  });
  const missedBlock = res.missed.size
    ? h('div', { class: 'stack', style: { gap: '8px' } }, h('span', { class: 'caps' }, 'Missed words'), chips)
    : h('p', { class: 'result-summary', style: { margin: '0' } }, 'No missed words.');

  const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Save Session');
  let sheet = null;
  let saved = false;
  saveBtn.addEventListener('click', async function () {
    saveBtn.disabled = true;
    try {
      await C.storage.saveSession({
        mode: 'teleprompter', sourceId: res.item.id, sourceTitle: res.item.title,
        localDate: utils.localDateStr(), createdAt: Date.now(),
        durationSec: res.seconds, wordCount: res.spoken, wpm: res.wpm, accuracyPct: res.accuracy,
        transcript: res.transcript, missedWords: Array.from(res.missed.keys()), note: ''
      }, { missed: Object.fromEntries(res.missed), green: res.green });
      saved = true;
      C.ui.toast('Session saved');
      sheet.close();
    } catch (e) {
      saveBtn.disabled = false;
      C.ui.toast((e && e.message) || 'Could not save. Tap Save Session to try again.', 4000);
    }
  });

  sheet = C.ui.openSheet({
    title: 'Review Missed Words',
    body: h('div', { class: 'stack', style: { gap: '16px' } },
      h('div', { class: 'stat-strip read-stats' }, stat(res.accuracy + '%', 'Word match'), stat(res.wpm, 'WPM'), stat(res.spoken, 'Words')),
      missedBlock,
      h('p', { class: 'footnote', style: { margin: '0' } }, 'Word Match is an estimate from speech-to-text, not a pronunciation grade.')),
    footer: [saveBtn],
    confirmClose: function () {
      return saved ? true : C.ui.confirm({
        title: 'Close without saving?',
        message: 'This session is not saved yet. If you close now, it will not appear in your Log.',
        confirmLabel: 'Close anyway', cancelLabel: 'Keep open', danger: true
      });
    },
    onClose: function () { cancelSpeech(); R = null; }
  });
}
