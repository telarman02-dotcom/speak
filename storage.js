/* Diction - storage.js
 * The ONLY file allowed to touch localStorage. Everything is async so a Firebase
 * implementation (Phase 2) can replace this file without changing any caller.
 *
 * Public API
 *   getParagraphs(type?)            -> paragraphs (newest first), type: 'teleprompter' | 'shadowing' | 'words'
 *   saveParagraph({title,text,type,sentences?}) -> saved paragraph (id/createdAt added)
 *   saveParagraphs([{...}, ...])    -> saved paragraphs; ALL or NOTHING (used for long texts saved in parts)
 *   renameParagraph(id, title) / deleteParagraph(id)
 *   saveSession(session, extra?)    -> { session, stats }
 *        extra (optional, teleprompter only):
 *          { missed: { word: count } | ['word','word'], green: ['word', ...] }   or a plain array of missed words
 *   getSessions() / deleteSession(id)
 *   getWeakWords({ includeMastered }) -> sorted list; setMastered(word, bool)
 *   getStats() -> stats + activeStreak + weakWordCount;  saveSettings({fontSize, acceptHomophones})
 *   exportBackup() -> JSON string;  importBackup(file) / importBackupText(text) -> counts
 *   isPersistent() -> false if the browser blocks localStorage (data then lives in memory only)
 */

import { uid, localDateStr, shiftDate, sanitizeWordKey, splitSentences, cleanWordList } from './utils.js';

const KEYS = {
  paragraphs: 'diction:v1:paragraphs',
  sessions: 'diction:v1:sessions',
  weakWords: 'diction:v1:weakWords',
  stats: 'diction:v1:stats'
};
const MODES = ['shadow', 'teleprompter', 'slice'];
const TYPES = ['teleprompter', 'shadowing', 'words'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

/* ---- per-user limits ----
 * Sized for the Firebase free tier (1 GiB total, 1 MiB per document). The same numbers go into the
 * Firestore security rules later, because limits that live only in the app can be bypassed. */
export const MAX_SESSIONS = 300;           // newest kept, older removed automatically (streak and totals live in stats)
export const MAX_TRANSCRIPT_CHARS = 600;   // saved transcript per session
export const MAX_MISSED_PER_SESSION = 100; // missed words listed per session (the weak-words bank still gets all of them)
export const MAX_LIBRARY_ITEMS = 150;      // saved items; a long paste is saved as several ~100-150 word parts and each part counts
export const MAX_TEXT_CHARS = 10000;       // one pasted text
export const MAX_WEAK_WORDS = 300;

export class StorageError extends Error {
  constructor(message) { super(message); this.name = 'StorageError'; }
}

const ls = (function () {
  try {
    const k = 'diction:probe';
    localStorage.setItem(k, '1');
    localStorage.removeItem(k);
    return localStorage;
  } catch (e) { return null; }
})();

const DEFAULT_STATS = {
  schemaVersion: 1, currentStreak: 0, longestStreak: 0, lastPracticeDate: '',
  totalSessions: 0, fontSize: 20, acceptHomophones: true, voiceName: ''
};

let mem = null;

function clone(x) { return JSON.parse(JSON.stringify(x)); }

function readKey(key, fallback) {
  if (!ls) return fallback;
  try {
    const raw = ls.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw);
  } catch (e) { return fallback; }
}

function load() {
  if (mem) return mem;
  const paragraphs = readKey(KEYS.paragraphs, []);
  const sessions = readKey(KEYS.sessions, []);
  const weak = readKey(KEYS.weakWords, {});
  const stats = readKey(KEYS.stats, {});
  mem = {
    paragraphs: Array.isArray(paragraphs) ? paragraphs : [],
    sessions: Array.isArray(sessions) ? sessions : [],
    weakWords: new Map(weak && typeof weak === 'object' && !Array.isArray(weak) ? Object.entries(weak) : []),
    stats: Object.assign({}, DEFAULT_STATS, stats && typeof stats === 'object' ? stats : {})
  };
  enforceLimits(mem);
  return mem;
}

/** Weak words: keep NOT-mastered first, then the most recently missed. Anything beyond MAX_WEAK_WORDS drops off the end. */
function pruneWeak(db) {
  if (db.weakWords.size <= MAX_WEAK_WORDS) return;
  const list = Array.from(db.weakWords.entries());
  list.sort(function (a, b) {
    const x = a[1] || {}, y = b[1] || {};
    if (!!x.mastered !== !!y.mastered) return x.mastered ? 1 : -1;
    return (y.lastMissedAt || 0) - (x.lastMissedAt || 0) || (y.missCount || 0) - (x.missCount || 0);
  });
  db.weakWords = new Map(list.slice(0, MAX_WEAK_WORDS));
}

/** Newest MAX_SESSIONS sessions only. */
function pruneSessions(db) {
  if (db.sessions.length <= MAX_SESSIONS) return;
  db.sessions = db.sessions.slice().sort(function (a, b) { return ((a && a.createdAt) || 0) - ((b && b.createdAt) || 0); }).slice(-MAX_SESSIONS);
}

/** Applied in memory when data is loaded (older data from before the limits). It reaches storage with the next save. */
function enforceLimits(db) {
  // weak words saved before "addedAt" existed: use the last time they were missed
  db.weakWords.forEach(function (e) { if (e && typeof e === 'object' && !e.addedAt) e.addedAt = e.lastMissedAt || 0; });
  pruneSessions(db);
  db.sessions.forEach(function (x) {
    if (!x || typeof x !== 'object') return;
    if (typeof x.transcript === 'string' && x.transcript.length > MAX_TRANSCRIPT_CHARS) x.transcript = x.transcript.slice(0, MAX_TRANSCRIPT_CHARS);
    if (Array.isArray(x.missedWords) && x.missedWords.length > MAX_MISSED_PER_SESSION) x.missedWords = x.missedWords.slice(0, MAX_MISSED_PER_SESSION);
  });
  pruneWeak(db);
}

function serialize(name) {
  const db = load();
  if (name === 'weakWords') return JSON.stringify(Object.fromEntries(db.weakWords));
  return JSON.stringify(db[name]);
}

function persist(name) {
  if (!ls) return;
  try { ls.setItem(KEYS[name], serialize(name)); }
  catch (e) { throw new StorageError('Could not save: the browser storage is full or blocked.'); }
}

function snapshot(names) {
  const snap = {};
  names.forEach(function (n) { snap[n] = serialize(n); });
  return snap;
}

function restore(snap) {
  const db = load();
  Object.keys(snap).forEach(function (n) {
    const v = JSON.parse(snap[n]);
    if (n === 'weakWords') db.weakWords = new Map(Object.entries(v));
    else if (n === 'stats') db.stats = Object.assign({}, DEFAULT_STATS, v);
    else db[n] = v;
    try { if (ls) ls.setItem(KEYS[n], snap[n]); } catch (e) { /* best effort */ }
  });
}

/** Run a mutation; on any failure put memory (and storage) back exactly as it was. */
function transact(names, fn) {
  const snap = snapshot(names);
  try {
    const result = fn(load());
    names.forEach(persist);
    return result;
  } catch (e) {
    restore(snap);
    throw e;
  }
}

export function isPersistent() { return !!ls; }

/* ---------- validators (used by save and by backup import) ---------- */

function str(v, max, def) { return typeof v === 'string' ? v.slice(0, max) : (def === undefined ? '' : def); }
function num(v, min, max, def) {
  if (typeof v === 'number' && isFinite(v)) return Math.min(max, Math.max(min, v));
  return def;
}
function strList(v, maxItems, maxLen) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v) {
    if (typeof x === 'string') out.push(x.slice(0, maxLen));
    if (out.length >= maxItems) break;
  }
  return out;
}

function cleanParagraph(p) {
  if (!p || typeof p !== 'object') return null;
  const text = str(p.text, MAX_TEXT_CHARS).trim();
  const title = str(p.title, 120).trim();
  if (!text || !title) return null;
  const type = TYPES.indexOf(p.type) >= 0 ? p.type : 'teleprompter';
  let sentences = strList(p.sentences, 400, 600);
  if (type === 'shadowing' && sentences.length === 0) sentences = splitSentences(text).slice(0, 400);
  if (type === 'words') {                    // a word list for the Slice game: one clean word per line
    const list = cleanWordList(text).words;
    if (!list.length) return null;
    return {
      schemaVersion: 1, id: str(p.id, 64) || uid('p'), title: title, text: list.join('\n'), sentences: [],
      type: 'words', createdAt: num(p.createdAt, 0, 8.64e15, Date.now())
    };
  }
  return {
    schemaVersion: 1,
    id: str(p.id, 64) || uid('p'),
    title: title,
    text: text,
    sentences: sentences,
    type: type,
    createdAt: num(p.createdAt, 0, 8.64e15, Date.now())
  };
}

function cleanSession(x) {
  if (!x || typeof x !== 'object' || MODES.indexOf(x.mode) < 0) return null;
  return {
    schemaVersion: 1,
    id: str(x.id, 64) || uid('s'),
    mode: x.mode,
    sourceId: str(x.sourceId, 64),
    sourceTitle: str(x.sourceTitle, 120),
    localDate: DATE_RE.test(x.localDate) ? x.localDate : localDateStr(),
    createdAt: num(x.createdAt, 0, 8.64e15, Date.now()),
    durationSec: num(x.durationSec, 0, 86400, 0),
    wordCount: num(x.wordCount, 0, 100000, 0),
    wpm: num(x.wpm, 0, 1000, null),
    accuracyPct: num(x.accuracyPct, 0, 100, null),
    transcript: str(x.transcript, MAX_TRANSCRIPT_CHARS),
    missedWords: strList(x.missedWords, MAX_MISSED_PER_SESSION, 40),
    note: str(x.note, 300)
  };
}

function cleanWeak(w) {
  if (!w || typeof w !== 'object') return null;
  const word = str(w.word, 40).toLowerCase().trim();
  const key = sanitizeWordKey(word);
  if (!key) return null;
  return {
    key: key,
    value: {
      schemaVersion: 1,
      word: word,
      missCount: num(w.missCount, 0, 1e6, 0),
      greenStreak: num(w.greenStreak, 0, 1000, 0),
      lastMissedAt: num(w.lastMissedAt, 0, 8.64e15, null),
      addedAt: num(w.addedAt, 0, 8.64e15, num(w.lastMissedAt, 0, 8.64e15, 0)),   // when the word first became a weak word
      mastered: w.mastered === true
    }
  };
}

function cleanStats(s) {
  const o = s && typeof s === 'object' ? s : {};
  return {
    schemaVersion: 1,
    currentStreak: num(o.currentStreak, 0, 100000, 0),
    longestStreak: num(o.longestStreak, 0, 100000, 0),
    lastPracticeDate: DATE_RE.test(o.lastPracticeDate) ? o.lastPracticeDate : '',
    totalSessions: num(o.totalSessions, 0, 1e7, 0),
    fontSize: num(o.fontSize, 16, 40, DEFAULT_STATS.fontSize),
    acceptHomophones: o.acceptHomophones !== false,
    voiceName: str(o.voiceName, 120)
  };
}

/* ---------- library ---------- */

export async function getParagraphs(type) {
  const list = load().paragraphs.filter(function (p) { return !type || p.type === type; });
  return clone(list.slice().sort(function (a, b) { return b.createdAt - a.createdAt; }));
}

function ensureRoom(db, extra) {
  if (db.paragraphs.length + extra > MAX_LIBRARY_ITEMS) {
    throw new StorageError('Your library is full (' + MAX_LIBRARY_ITEMS + ' saved items). Delete some texts in Log > Library first.');
  }
}

export async function saveParagraph(input) {
  const rec = cleanParagraph(Object.assign({}, input, { id: input && input.id ? input.id : uid('p') }));
  if (!rec) throw new StorageError('A title and some text are required.');
  transact(['paragraphs'], function (db) {
    const i = db.paragraphs.findIndex(function (p) { return p.id === rec.id; });
    if (i >= 0) db.paragraphs[i] = rec;
    else { ensureRoom(db, 1); db.paragraphs.push(rec); }
  });
  return clone(rec);
}

/** Save several items as ONE step: either every item is saved or none (a long text is saved in parts). */
export async function saveParagraphs(inputs) {
  const list = Array.isArray(inputs) ? inputs : [];
  if (!list.length) return [];
  const recs = list.map(function (inp) {
    const rec = cleanParagraph(Object.assign({}, inp, { id: inp && inp.id ? inp.id : uid('p') }));
    if (!rec) throw new StorageError('A title and some text are required.');
    return rec;
  });
  transact(['paragraphs'], function (db) {
    const fresh = recs.filter(function (r) { return !db.paragraphs.some(function (p) { return p.id === r.id; }); });
    ensureRoom(db, fresh.length);
    recs.forEach(function (rec) {
      const i = db.paragraphs.findIndex(function (p) { return p.id === rec.id; });
      if (i >= 0) db.paragraphs[i] = rec; else db.paragraphs.push(rec);
    });
  });
  return clone(recs);
}

export async function renameParagraph(id, title) {
  const t = str(title, 120).trim();
  if (!t) throw new StorageError('Title cannot be empty.');
  transact(['paragraphs'], function (db) {
    const p = db.paragraphs.find(function (x) { return x.id === id; });
    if (!p) throw new StorageError('That item no longer exists.');
    p.title = t;
  });
}

export async function deleteParagraph(id) {
  transact(['paragraphs'], function (db) {
    db.paragraphs = db.paragraphs.filter(function (p) { return p.id !== id; });
  });
}

/* ---------- sessions, weak words, stats ---------- */

function normalizeExtra(extra) {
  const missed = new Map();
  let green = [];
  let source = null;
  if (Array.isArray(extra)) source = extra;
  else if (extra && typeof extra === 'object') {
    if (extra.missed !== undefined || extra.green !== undefined) {
      source = extra.missed;
      if (Array.isArray(extra.green)) green = extra.green;
    } else source = extra;
  }
  if (Array.isArray(source)) {
    for (const w of source) {
      const k = sanitizeWordKey(w);
      if (k) missed.set(k, { word: String(w).toLowerCase().slice(0, 40), count: (missed.has(k) ? missed.get(k).count : 0) + 1 });
    }
  } else if (source && typeof source === 'object') {
    for (const w of Object.keys(source)) {
      const c = Number(source[w]);
      const k = sanitizeWordKey(w);
      if (k && isFinite(c) && c > 0) missed.set(k, { word: w.toLowerCase().slice(0, 40), count: Math.floor(c) });
    }
  }
  return { missed: missed, green: green };
}

export async function saveSession(session, extra) {
  const parsed = normalizeExtra(extra);
  const rec = cleanSession(Object.assign({}, session, {
    id: session && session.id ? session.id : uid('s'),
    createdAt: session && session.createdAt ? session.createdAt : Date.now(),
    localDate: session && session.localDate ? session.localDate : localDateStr(),
    missedWords: session && session.missedWords ? session.missedWords : Array.from(parsed.missed.values()).map(function (m) { return m.word; })
  }));
  if (!rec) throw new StorageError('This session could not be saved (unknown mode).');

  transact(['sessions', 'weakWords', 'stats'], function (db) {
    db.sessions.push(rec);

    const now = Date.now();
    parsed.missed.forEach(function (m, key) {
      const e = db.weakWords.get(key) || { schemaVersion: 1, word: m.word, missCount: 0, greenStreak: 0, lastMissedAt: null, addedAt: now, mastered: false };
      if (e.mastered) e.addedAt = now;   // a word that was mastered and is missed again counts as a NEW weak word
      e.missCount += m.count;
      e.greenStreak = 0;
      e.mastered = false;
      e.lastMissedAt = now;
      db.weakWords.set(key, e);
    });
    const seenGreen = new Set();
    for (const w of parsed.green) {
      const key = sanitizeWordKey(w);
      if (!key || seenGreen.has(key) || parsed.missed.has(key)) continue;
      seenGreen.add(key);
      const e = db.weakWords.get(key);
      if (!e || e.mastered) continue;
      e.greenStreak += 1;
      if (e.greenStreak >= 5) e.mastered = true;   // five consecutive correct sessions → mastered
    }

    const st = db.stats;
    const today = rec.localDate;
    if (st.lastPracticeDate === today) {
      if (st.currentStreak < 1) st.currentStreak = 1;
    } else if (st.lastPracticeDate && st.lastPracticeDate === shiftDate(today, -1)) {
      st.currentStreak += 1;
    } else {
      st.currentStreak = 1;
    }
    st.lastPracticeDate = today;
    st.longestStreak = Math.max(st.longestStreak, st.currentStreak);
    st.totalSessions += 1;

    pruneSessions(db);   // keep the newest MAX_SESSIONS
    pruneWeak(db);       // keep MAX_WEAK_WORDS (not-mastered, recently missed first)
  });
  return { session: clone(rec), stats: await getStats() };
}

export async function getSessions() {
  return clone(load().sessions.slice().sort(function (a, b) { return b.createdAt - a.createdAt; }));
}

/** Deletes only that session. Streak, totals and weak words are NOT recalculated (by design). */
export async function deleteSession(id) {
  transact(['sessions'], function (db) {
    db.sessions = db.sessions.filter(function (s) { return s.id !== id; });
  });
}

export async function getWeakWords(opts) {
  const includeMastered = !!(opts && opts.includeMastered);
  const list = Array.from(load().weakWords.values()).filter(function (w) { return includeMastered || !w.mastered; });
  list.sort(function (a, b) {
    if (a.mastered !== b.mastered) return a.mastered ? 1 : -1;
    return b.missCount - a.missCount || (b.lastMissedAt || 0) - (a.lastMissedAt || 0);
  });
  return clone(list);
}

export async function setMastered(word, flag) {
  const key = sanitizeWordKey(word);
  transact(['weakWords'], function (db) {
    const e = db.weakWords.get(key);
    if (!e) return;
    e.mastered = !!flag;
    if (!flag) e.greenStreak = 0;
  });
}

export async function getStats() {
  const db = load();
  const st = clone(db.stats);
  const today = localDateStr();
  const alive = st.lastPracticeDate === today || st.lastPracticeDate === shiftDate(today, -1);
  st.activeStreak = alive ? st.currentStreak : 0;
  st.weakWordCount = Array.from(db.weakWords.values()).filter(function (w) { return !w.mastered; }).length;
  return st;
}

export async function saveSettings(patch) {
  transact(['stats'], function (db) {
    if (patch && typeof patch.fontSize === 'number' && isFinite(patch.fontSize)) {
      db.stats.fontSize = Math.min(40, Math.max(16, Math.round(patch.fontSize)));
    }
    if (patch && typeof patch.acceptHomophones === 'boolean') db.stats.acceptHomophones = patch.acceptHomophones;
    if (patch && typeof patch.voiceName === 'string') db.stats.voiceName = patch.voiceName.slice(0, 120);
  });
}

/* ---------- backup ---------- */

export async function exportBackup() {
  const db = load();
  return JSON.stringify({
    app: 'diction',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    paragraphs: db.paragraphs,
    sessions: db.sessions,
    weakWords: Object.fromEntries(db.weakWords),
    stats: db.stats
  }, null, 2);
}

function parseBackup(text) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) throw new StorageError('Backup file is larger than 2 MB.');
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new StorageError('This file is not valid JSON.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new StorageError('This is not a Diction backup.');
  if (data.app !== undefined && data.app !== 'diction') throw new StorageError('This backup belongs to a different app.');

  const has = function (k) { return Object.prototype.hasOwnProperty.call(data, k); };
  if (!has('paragraphs') && !has('sessions') && !has('weakWords') && !has('stats')) throw new StorageError('This is not a Diction backup.');

  const out = {};
  let trimmed = false;
  if (has('paragraphs')) {
    if (!Array.isArray(data.paragraphs)) throw new StorageError('Backup is damaged (paragraphs).');
    const all = data.paragraphs.slice(0, 5000).map(cleanParagraph).filter(Boolean);
    if (all.length > MAX_LIBRARY_ITEMS) trimmed = true;
    out.paragraphs = all.slice(0, MAX_LIBRARY_ITEMS);
  }
  if (has('sessions')) {
    if (!Array.isArray(data.sessions)) throw new StorageError('Backup is damaged (sessions).');
    const all = data.sessions.slice(0, 5000).map(cleanSession).filter(Boolean);
    if (all.length > MAX_SESSIONS) trimmed = true;
    out.sessions = all.sort(function (a, b) { return a.createdAt - b.createdAt; }).slice(-MAX_SESSIONS);
  }
  if (has('weakWords')) {
    const src = data.weakWords;
    const entries = Array.isArray(src) ? src : (src && typeof src === 'object' ? Object.values(src) : null);
    if (!entries) throw new StorageError('Backup is damaged (weak words).');
    const map = new Map();
    for (const raw of entries.slice(0, 5000)) {
      const c = cleanWeak(raw);
      if (c) map.set(c.key, c.value);
    }
    if (map.size > MAX_WEAK_WORDS) trimmed = true;
    const tmp = { weakWords: map };
    pruneWeak(tmp);
    out.weakWords = tmp.weakWords;
  }
  if (has('stats')) out.stats = cleanStats(data.stats);
  return { data: out, trimmed: trimmed };
}

export async function importBackupText(text) {
  const parsed = parseBackup(text);
  const clean = parsed.data;
  const names = Object.keys(clean);
  transact(names, function (db) {
    names.forEach(function (n) {
      if (n === 'stats') db.stats = Object.assign({}, DEFAULT_STATS, clean.stats);
      else db[n] = clean[n];
    });
  });
  return {
    paragraphs: clean.paragraphs ? clean.paragraphs.length : 0,
    sessions: clean.sessions ? clean.sessions.length : 0,
    weakWords: clean.weakWords ? clean.weakWords.size : 0,
    trimmed: parsed.trimmed
  };
}

export async function importBackup(file) {
  if (!file) throw new StorageError('No file selected.');
  if (file.size > MAX_IMPORT_BYTES) throw new StorageError('Backup file is larger than 2 MB.');
  const text = await file.text();
  return importBackupText(text);
}
