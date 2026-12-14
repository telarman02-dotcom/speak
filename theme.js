/* Diction - theme.js : theme state (system / light / dark).
   Runs before first paint (classic script in <head>). Non-module on purpose. */
(function () {
  var KEY = 'diction:v1:theme';
  var listeners = [];

  function read() {
    try { return localStorage.getItem(KEY) || 'system'; } catch (e) { return 'system'; }
  }
  function systemTheme() {
    return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }
  function resolve(mode) { return mode === 'system' ? systemTheme() : mode; }

  function apply(mode) {
    var t = resolve(mode);
    document.documentElement.setAttribute('data-theme', t);
    document.documentElement.style.colorScheme = t;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#0C0C0E' : '#FFFFFF');
    listeners.forEach(function (fn) { try { fn(mode, t); } catch (e) { /* ignore */ } });
    // keep every theme pill (login + settings) in sync
    document.querySelectorAll('.theme-opt').forEach(function (el) {
      const on = el.getAttribute('data-set') === mode;
      el.classList.toggle('is-active', on);
      if (el.hasAttribute('aria-pressed')) el.setAttribute('aria-pressed', String(on));
    });
  }

  // initial paint
  apply(read());

  // follow OS changes while mode = system
  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onSys = function () { if (read() === 'system') apply('system'); };
    if (mq.addEventListener) mq.addEventListener('change', onSys);
    else if (mq.addListener) mq.addListener(onSys);
  }

  window.DictionTheme = {
    get: read,
    resolve: resolve,
    set: function (mode) {
      try { localStorage.setItem(KEY, mode); } catch (e) { /* ignore */ }
      apply(mode);
    },
    onChange: function (fn) { listeners.push(fn); return function () { var i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; }
  };
})();
