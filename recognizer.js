/* Diction - recognizer.js : live speech recognition (Android Chrome safe).
 * - Only NEW words are passed on (Deduper): works for normal results and for the Android habit of
 *   re-sending the whole sentence again and again.
 * - The last word of an unfinished result is held back until it is final (it may still change).
 * - Restarts itself: 150 ms, then 1 s, then 2 s after errors, then gives up (caller shows "Tap to Resume").
 * Never run this together with MediaRecorder: one microphone user at a time.
 */

import { normalizeSpoken } from './utils.js';

export function recognitionSupported() {
  return typeof window !== 'undefined' && !!(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export class Deduper {
  constructor() { this.reset(); }
  reset() { this.perIdx = new Map(); this.all = []; this.held = new Map(); }

  /** tokens of result `index`; returns the words that are new */
  push(index, tokens, isFinal) {
    const toks = isFinal ? tokens : tokens.slice(0, -1);
    if (isFinal) this.held.delete(index); else this.held.set(index, tokens);
    let fresh;
    const prev = this.perIdx.get(index);
    if (prev) {
      fresh = toks.slice(prev.length);                       // same result grew: only the tail is new
    } else if (this.all.length && toks.length >= this.all.length && this.all.every(function (w, i) { return toks[i] === w; })) {
      fresh = toks.slice(this.all.length);                   // whole text re-sent as a new result
    } else {
      fresh = toks;
    }
    if (!prev || toks.length > prev.length) this.perIdx.set(index, toks.slice());
    for (const w of fresh) this.all.push(w);
    return fresh;
  }

  /** The held last word of result `index` stayed the same for a short while: let it through now. */
  release(index) {
    const tokens = this.held.get(index);
    if (!tokens) return [];
    const prev = this.perIdx.get(index) || [];
    const rest = tokens.slice(prev.length);
    if (!rest.length) return [];
    for (const w of rest) this.all.push(w);
    this.perIdx.set(index, tokens.slice());
    return rest;
  }

  /** words still held back at the end of a run */
  flush() {
    const out = [];
    this.held.forEach((tokens, index) => {
      const prev = this.perIdx.get(index) || [];
      const rest = tokens.slice(prev.length);
      for (const w of rest) { out.push(w); this.all.push(w); }
      this.perIdx.set(index, tokens.slice());
    });
    this.held.clear();
    return out;
  }
}

/**
 * opts: { lang, revise (true = pass words on at once and again if they change), releaseMs (Read: let the last, still-unfinished word through
 *         after it stayed unchanged this long, instead of waiting for the engine's final result), alternatives (Slice: also look at the
 *         engine's 2nd and 3rd best guesses), onWords(words), onStatus('listening'|'reconnecting'|'paused'), onError(name), onGiveUp() }
 * returns { start(), pause(), destroy() }
 */
export function createRecognizer(opts) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const dd = new Deduper();
  const lastToks = new Map();
  const releaseTimers = new Map();   // result index -> timer for the held last word
  const altSeen = new Map();         // result index -> words already taken from the 2nd/3rd guesses
  const alts = Math.max(1, Math.min(5, opts.alternatives || 1));
  let rec = null, active = false, timer = null, consec = 0;

  function status(s) { if (opts.onStatus) opts.onStatus(s); }
  function emit(words) { if (words.length && opts.onWords) opts.onWords(words); }

  function clearReleaseTimers() {
    releaseTimers.forEach(function (t) { clearTimeout(t); });
    releaseTimers.clear();
  }

  function detach() {
    clearReleaseTimers();
    if (!rec) return;
    rec.onstart = rec.onresult = rec.onerror = rec.onend = null;
    try { rec.abort(); } catch (e) { /* ignore */ }
    rec = null;
  }

  function build() {
    detach();
    rec = new SR();
    rec.lang = opts.lang || 'en-IN';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = alts;
    rec.onstart = function () { dd.reset(); lastToks.clear(); altSeen.clear(); clearReleaseTimers(); status('listening'); };
    rec.onresult = function (e) {
      consec = 0;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const toks = normalizeSpoken((r[0] && r[0].transcript) || '');
        if (opts.revise) {
          // Single-word use: pass on every word immediately, again if the engine changes its mind.
          const prev = lastToks.get(i) || [];
          lastToks.set(i, toks);
          emit(toks.filter(function (t, j) { return prev[j] !== t; }));
          if (alts > 1 && r.length > 1) {
            // the engine's 2nd / 3rd best guesses: the right word is often there. Sent as a separate batch,
            // so words from different guesses are never glued together.
            const seen = altSeen.get(i) || new Set();
            altSeen.set(i, seen);
            const extra = [];
            for (let j = 1; j < Math.min(r.length, alts); j++) {
              normalizeSpoken((r[j] && r[j].transcript) || '').forEach(function (t) {
                if (toks.indexOf(t) < 0 && !seen.has(t)) { seen.add(t); extra.push(t); }
              });
            }
            emit(extra);
          }
        } else {
          emit(dd.push(i, toks, !!r.isFinal));
          if (opts.releaseMs) {
            const old = releaseTimers.get(i);
            if (old) { clearTimeout(old); releaseTimers.delete(i); }
            if (!r.isFinal && toks.length) {
              releaseTimers.set(i, setTimeout(function () {
                releaseTimers.delete(i);
                emit(dd.release(i));
              }, opts.releaseMs));
            }
          }
        }
      }
    };
    rec.onerror = function (e) {
      const name = e && e.error;
      if (name === 'aborted') return;
      if (name === 'not-allowed' || name === 'service-not-allowed') {
        active = false;
        status('paused');
        if (opts.onError) opts.onError(name);
        return;
      }
      if (name === 'no-speech' || name === 'network' || name === 'audio-capture') consec++;
    };
    rec.onend = function () {
      clearReleaseTimers();
      emit(dd.flush());
      if (!active) return;
      if (consec >= 3) {
        active = false;
        status('paused');
        if (opts.onGiveUp) opts.onGiveUp();
        return;
      }
      const delay = consec === 0 ? 150 : (consec === 1 ? 1000 : 2000);   // short gap: words spoken meanwhile are lost
      status('reconnecting');
      timer = setTimeout(function () {
        if (!active) return;
        build();
        try { rec.start(); } catch (err) { /* will retry on next end */ }
      }, delay);
    };
  }

  return {
    start: function () {
      active = true; consec = 0;
      build();
      try { rec.start(); } catch (e) { status('reconnecting'); }
    },
    pause: function () {
      active = false;
      clearTimeout(timer);
      detach();
    },
    destroy: function () { this.pause(); }
  };
}
