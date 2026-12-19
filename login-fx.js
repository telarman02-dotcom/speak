/* Diction - login background effect.
   Concentric rings, slowly orbiting arcs, two soft pulse waves and a gentle parallax that follows the finger / pointer.
   Plain SVG + CSS: no library, no external file. It is coloured only with the app's own theme variables
   (--line and --text in login.css), so the light and dark themes both stay exactly on-brand. */

const NS = 'http://www.w3.org/2000/svg';
const SIZE = 1300;                              // svg box in px (1 unit = 1 px)
const RADII = [200, 275, 355, 445, 545, 640];   // ring radii around the middle of the headline

function svgEl(tag, attrs, cls) {
  const n = document.createElementNS(NS, tag);
  Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
  if (cls) n.setAttribute('class', cls);
  return n;
}

/**
 * host    - the empty .login-fx element
 * heroEl  - the headline block (the effect is centred on it)
 * loginEl - the whole login screen (listens for the finger / pointer, hidden/shown state)
 * returns { refresh() } - call it right after the login screen is shown
 */
export function initLoginFx(host, heroEl, loginEl) {
  if (!host || !heroEl || !loginEl) return { refresh: function () {} };

  const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  const glow = document.createElement('div');
  glow.className = 'fx-glow';
  const stage = document.createElement('div');
  stage.className = 'fx-stage';

  const c = SIZE / 2;
  const svg = svgEl('svg', { viewBox: '0 0 ' + SIZE + ' ' + SIZE, 'aria-hidden': 'true', focusable: 'false' }, 'fx-rings');
  svg.appendChild(svgEl('circle', { cx: c, cy: c, r: RADII[0] }, 'fx-wave'));
  svg.appendChild(svgEl('circle', { cx: c, cy: c, r: RADII[0] }, 'fx-wave fx-wave-b'));
  RADII.forEach(function (r, i) {
    svg.appendChild(svgEl('circle', { cx: c, cy: c, r: r }, 'fx-base'));
    const len = 9 + (i % 3) * 5;            // arc length: 9, 14, 19 percent of the ring
    const arc = svgEl('circle', {
      cx: c, cy: c, r: r, pathLength: '100', 'stroke-dasharray': len + ' ' + (100 - len)
    }, 'fx-arc' + (i % 2 ? ' is-reverse' : ''));
    arc.style.animationDuration = (30 + i * 10) + 's';   // each ring turns at its own slow speed
    arc.style.animationDelay = (-i * 7.3) + 's';         // and starts at a different angle
    svg.appendChild(arc);
  });
  stage.appendChild(svg);
  host.appendChild(glow);
  host.appendChild(stage);

  /* ---- keep the effect centred on the headline ---- */
  function measure() {
    if (loginEl.hidden) return;
    const r = heroEl.getBoundingClientRect();
    if (!r.height) return;
    host.style.setProperty('--fx-y', Math.round(r.top + r.height / 2) + 'px');
  }
  if (typeof ResizeObserver === 'function') new ResizeObserver(measure).observe(heroEl);
  window.addEventListener('resize', measure);
  window.addEventListener('orientationchange', measure);
  loginEl.addEventListener('scroll', measure, { passive: true });
  heroEl.addEventListener('animationend', measure);      // after the headline finished sliding in
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);

  /* ---- gentle parallax (skipped for people who asked for less motion) ---- */
  let tx = 0, ty = 0, px = 0, py = 0, raf = 0;
  function frame() {
    px += (tx - px) * 0.06;
    py += (ty - py) * 0.06;
    host.style.setProperty('--tx', (px * -14).toFixed(2) + 'px');
    host.style.setProperty('--ty', (py * -10).toFixed(2) + 'px');
    raf = (Math.abs(tx - px) > 0.002 || Math.abs(ty - py) > 0.002) ? requestAnimationFrame(frame) : 0;
  }
  function kick() { if (!raf && !loginEl.hidden) raf = requestAnimationFrame(frame); }
  if (!reduceMotion) {
    loginEl.addEventListener('pointermove', function (e) {
      tx = (e.clientX / window.innerWidth) * 2 - 1;
      ty = (e.clientY / window.innerHeight) * 2 - 1;
      kick();
    }, { passive: true });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (name) {
      loginEl.addEventListener(name, function () { tx = 0; ty = 0; kick(); }, { passive: true });
    });
  }

  return { refresh: measure };
}
