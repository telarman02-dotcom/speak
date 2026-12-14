/* Diction - log.js : Tab 4, Log.
 * Your practice history and progress:
 *   - stats strip: streak, total sessions, weak words
 *   - sessions list (newest first) grouped by day, tap for detail + delete
 *   - weak words list: miss counts, master / un-master, hear the word
 * Data comes from storage.js (getStats, getSessions, getWeakWords, setMastered, deleteSession).
 */

let C = null, root = null, utils = null;
let h, icon, clear, append;
let view = 'sessions';        // 'sessions' | 'words'
let sessions = [];
let weak = [];
let stats = null;

const MODE_LABEL = { shadow: 'Shadow', teleprompter: 'Read', slice: 'Slice' };
const MODE_ICON = { shadow: 'headphones', teleprompter: 'book', slice: 'zap' };

/* ===================== lifecycle ===================== */

export async function mount(container, ctx) {
  C = ctx; root = container; utils = ctx.utils;
  h = utils.h; icon = utils.icon; clear = utils.clear; append = utils.append;
  await load();
  render();
}

export function unmount() {
  if (C) C.ui.setActions([]);
  root = null; C = null;
}

async function load() {
  try { stats = await C.storage.getStats(); }
  catch (e) { stats = null; C.ui.toast('Could not load stats.'); }
  try { sessions = await C.storage.getSessions(); }
  catch (e) { sessions = []; C.ui.toast('Could not load sessions.'); }
  try { weak = await C.storage.getWeakWords({ includeMastered: true }); }
  catch (e) { weak = []; }
}

/* ===================== screen ===================== */

function render() {
  if (!root) return;
  clear(root);
  C.ui.setTitle('Log');
  C.ui.setActions([]);

  const seg = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Log view' },
    segBtn('sessions', 'Sessions'),
    segBtn('words', 'Weak words'));

  const body = h('div', { class: 'log-body' });
  if (view === 'sessions') renderSessions(body);
  else renderWords(body);

  root.appendChild(h('div', { class: 'log-screen' },
    h('div', { class: 'log-top' }, seg),
    statsStrip(),
    body));
}

function segBtn(id, label) {
  return h('button', {
    class: 'seg-btn', type: 'button', role: 'tab',
    'aria-selected': String(view === id),
    on: { click: function () { view = id; render(); } }
  }, label);
}

function statsStrip() {
  if (!stats) return h('div');
  const st = h('div', { class: 'stat-strip log-stats' });
  const items = [
    { v: String(stats.activeStreak || 0), l: 'Day streak' },
    { v: String(stats.totalSessions || 0), l: 'Sessions' },
    { v: String(stats.weakWordCount || 0), l: 'Weak words' },
    { v: String(stats.longestStreak || 0), l: 'Best streak' }
  ];
  items.forEach(function (it) {
    st.appendChild(h('div', { class: 'stat' },
      h('span', { class: 'stat-value' }, it.v),
      h('span', { class: 'stat-label' }, it.l)));
  });
  return st;
}

function stat(v, l) { return h('div', { class: 'stat' }, h('span', { class: 'stat-value' }, v), h('span', { class: 'stat-label' }, l)); }

/* ===================== sessions ===================== */

function dayLabel(dateStr) {
  const today = utils.localDateStr();
  if (dateStr === today) return 'Today';
  if (dateStr === utils.shiftDate(today, -1)) return 'Yesterday';
  const p = String(dateStr).split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return Number(p[2]) + ' ' + months[Number(p[1]) - 1] + ' ' + p[0];
}

function sessionMeta(s) {
  const bits = [];
  if (s.durationSec > 0) bits.push(utils.formatClock(s.durationSec));
  if (s.accuracyPct !== null && s.accuracyPct !== undefined) bits.push(s.accuracyPct + '%');
  if (s.wpm) bits.push(s.wpm + ' wpm');
  if (s.wordCount) bits.push(s.wordCount + ' words');
  return bits.join('  ·  ');
}

function renderSessions(body) {
  if (!sessions.length) {
    body.appendChild(h('div', { class: 'placeholder' },
      h('h2', {}, 'No sessions yet'),
      h('p', {}, 'Finish a Shadow, Read or Slice session and save it — it will show up here.')));
    return;
  }

  let lastDay = null;
  const list = h('div', { class: 'log-list' });
  sessions.forEach(function (s) {
    if (s.localDate !== lastDay) {
      lastDay = s.localDate;
      list.appendChild(h('div', { class: 'log-day caps' }, dayLabel(s.localDate)));
    }
    const row = h('button', { class: 'log-row', type: 'button', on: { click: function () { openSession(s); } } },
      h('span', { class: 'log-row-icon', 'data-mode': s.mode }, icon(MODE_ICON[s.mode] || 'list', { size: 17 })),
      h('span', { class: 'log-row-main' },
        h('span', { class: 'log-row-title' }, s.sourceTitle || MODE_LABEL[s.mode] || 'Session'),
        h('span', { class: 'log-row-meta' }, (MODE_LABEL[s.mode] || s.mode) + (sessionMeta(s) ? '  ·  ' + sessionMeta(s) : ''))),
      icon('chevronDown', { size: 16 }));
    // rotate chevron to point left-ish (detail affordance)
    row.lastChild.style.transform = 'rotate(-90deg)';
    row.lastChild.style.opacity = '0.5';

    const del = h('button', { class: 'icon-btn log-del', type: 'button', 'aria-label': 'Delete session' }, icon('trash', { size: 16 }));
    del.addEventListener('click', async function (e) {
      e.stopPropagation();
      const ok = await C.ui.confirm({
        title: 'Delete this session?',
        message: 'Streak and totals stay the same; only this entry is removed.',
        confirmLabel: 'Delete', danger: true
      });
      if (!ok) return;
      try {
        await C.storage.deleteSession(s.id);
        C.ui.toast('Session deleted');
        await load();
        render();
      } catch (err) { C.ui.toast('Could not delete.'); }
    });

    list.appendChild(h('div', { class: 'log-item' }, row, del));
  });
  body.appendChild(list);
}

function hearVoice() { return (stats && stats.voiceName) || ''; }

function openSession(s) {
  const statRow = h('div', { class: 'stat-strip read-stats' },
    stat(s.durationSec ? utils.formatClock(s.durationSec) : '—', 'Duration'),
    stat(s.accuracyPct !== null && s.accuracyPct !== undefined ? s.accuracyPct + '%' : '—', 'Accuracy'),
    stat(s.wpm ? String(s.wpm) : '—', 'WPM'));

  const parts = [statRow];

  parts.push(h('div', { class: 'stack', style: { gap: '6px' } },
    h('span', { class: 'caps' }, 'Source'),
    h('p', { style: { margin: '0', fontSize: '14px' } }, (s.sourceTitle || 'Untitled') + '  ·  ' + (MODE_LABEL[s.mode] || s.mode))));

  if (s.note) {
    parts.push(h('div', { class: 'stack', style: { gap: '6px' } },
      h('span', { class: 'caps' }, 'Self-review'),
      h('p', { style: { margin: '0', fontSize: '14px' } }, s.note)));
  }

  if (s.missedWords && s.missedWords.length) {
    const chips = h('div', { class: 'chip-row' });
    s.missedWords.slice(0, 40).forEach(function (w) {
      chips.appendChild(h('button', {
        class: 'chip', type: 'button', 'aria-label': 'Hear the word ' + w,
        on: { click: function () {
          import('./speech.js').then(function (sp) {
            sp.speakAsync(w, { rate: 0.7, voiceName: hearVoice() });
          });
        } }
      }, w));
    });
    parts.push(h('div', { class: 'stack', style: { gap: '8px' } },
      h('span', { class: 'caps' }, 'Missed words'),
      chips,
      h('p', { class: 'footnote', style: { margin: '0' } }, 'Tap a word to hear it slowly.')));
  }

  if (s.transcript) {
    parts.push(h('div', { class: 'stack', style: { gap: '6px' } },
      h('span', { class: 'caps' }, 'Transcript'),
      h('p', { class: 'log-transcript' }, s.transcript.slice(0, 1200) + (s.transcript.length > 1200 ? '…' : ''))));
  }

  parts.push(h('p', { class: 'footnote', style: { margin: '0' } }, 'Saved ' + dayLabel(s.localDate) + ' at ' + timeLabel(s.createdAt)));

  const deleteBtn = h('button', { class: 'btn btn-danger btn-block', type: 'button' }, icon('trash', { size: 16 }), 'Delete session');
  deleteBtn.addEventListener('click', async function () {
    const ok = await C.ui.confirm({
      title: 'Delete this session?',
      message: 'Streak and totals stay the same; only this entry is removed.',
      confirmLabel: 'Delete', danger: true
    });
    if (!ok) return;
    try {
      await C.storage.deleteSession(s.id);
      C.ui.toast('Session deleted');
      await load();
      sheet.close();
      render();
    } catch (e) { C.ui.toast('Could not delete.'); }
  });

  const sheet = C.ui.openSheet({
    title: MODE_LABEL[s.mode] || 'Session',
    body: h('div', { class: 'stack', style: { gap: '16px' } }, parts),
    footer: [deleteBtn]
  });
}

function timeLabel(ts) {
  const d = new Date(ts || 0);
  let hh = d.getHours();
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ap = hh >= 12 ? 'PM' : 'AM';
  hh = hh % 12 || 12;
  return hh + ':' + mm + ' ' + ap;
}

/* ===================== weak words ===================== */

function renderWords(body) {
  const active = weak.filter(function (w) { return !w.mastered; });
  const done = weak.filter(function (w) { return w.mastered; });

  if (!weak.length) {
    body.appendChild(h('div', { class: 'placeholder' },
      h('h2', {}, 'No weak words'),
      h('p', {}, 'Words you miss in Read or Slice land here automatically. Miss one three times in a row to master it.')));
    return;
  }

  const list = h('div', { class: 'log-list' });

  if (active.length) list.appendChild(h('div', { class: 'log-day caps' }, 'To practice (' + active.length + ')'));
  active.forEach(function (w) { list.appendChild(wordRow(w)); });

  if (done.length) list.appendChild(h('div', { class: 'log-day caps' }, 'Mastered (' + done.length + ')'));
  done.forEach(function (w) { list.appendChild(wordRow(w)); });

  body.appendChild(list);
}

function wordRow(w) {
  const hear = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Hear ' + w.word,
    on: { click: function (e) {
      e.stopPropagation();
      import('./speech.js').then(function (sp) { sp.speakAsync(w.word, { rate: 0.7, voiceName: hearVoice() }); });
    } } }, icon('volume', { size: 18 }));

  const masterBtn = h('button', {
    class: 'log-master' + (w.mastered ? ' is-done' : ''),
    type: 'button',
    'aria-pressed': String(!!w.mastered),
    'aria-label': w.mastered ? 'Mark ' + w.word + ' as not mastered' : 'Mark ' + w.word + ' as mastered',
    on: { click: async function (e) {
      e.stopPropagation();
      try {
        await C.storage.setMastered(w.word, !w.mastered);
        await load();
        render();
        C.ui.toast(w.mastered ? 'Moved back to practice' : 'Mastered: ' + w.word);
      } catch (err) { C.ui.toast('Could not update.'); }
    } }
  }, w.mastered ? icon('check', { size: 15 }) : icon('plus', { size: 15 }));

  return h('div', { class: 'log-row log-word-row' + (w.mastered ? ' is-mastered' : '') },
    h('span', { class: 'log-row-main' },
      h('span', { class: 'log-row-title' }, w.word),
      h('span', { class: 'log-row-meta' }, 'missed ' + w.missCount + (w.missCount === 1 ? ' time' : ' times'))),
    hear,
    masterBtn);
}
