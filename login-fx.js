/* Diction - login background effect.
   Same idea as the reference sign-in animation: concentric rings, a lit arc that orbits each ring at its own slow speed,
   soft pulse waves, a glowing centre, a spin-in entrance and a gentle parallax - but sized for a phone: every ring is
   fully inside the screen (sizes follow the screen width), so nothing is cut at the edges.
   Plain SVG + CSS, no library, no external file. Colours come only from the app's theme variables
   (--text, --muted, --line, --line-strong in login.css), so light and dark themes both stay on-brand. */

const NS = 'http://www.w3.org/2000/svg';
const VIEW = 400;                            // svg units; 1 unit = (screen width / 360) px, set in login.css
const RADII = [50, 81, 112, 144, 167];       // ring radii in units (the last one stays inside a 360 px screen)
const ARC_LEN = [9, 14, 19, 11, 16];         // how much of each ring is lit (percent)
const TURN_SECONDS = [34, 46, 58, 70, 82];   // time for one turn; every ring has its own slow speed

function svgEl(tag, attrs, cls) {
  const n = document.createElementNS(NS, tag);
  Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
  if (cls) n.setAttribute('class', cls);
  return n;
}

/**
 * host    - the empty .login-fx element
 * heroEl  - the headline block (the effect is centred on it)
 * loginEl - the whole login screen (finger / pointer, hidden/shown state)
 * returns { refresh() } - call it right after the login screen is shown
 */
export function initLoginFx(host, heroEl, loginEl) {
  if (!host || !heroEl || !loginEl) return { refresh: function () {} };

  const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  const glow = document.createElement('div');
  glow.className = 'fx-glow';
  const stage = document.createElement('div');
  stage.className = 'fx-stage';

  const c = VIEW / 2;
  const svg = svgEl('svg', { viewBox: '0 0 ' + VIEW + ' ' + VIEW, 'aria-hidden': 'true', focusable: 'false' }, 'fx-rings');

  /* the arcs fade from the text colour to the muted colour, like the reference's cyan-to-blue gradient */
  const defs = svgEl('defs');
  const grad = svgEl('linearGradient', { id: 'fx-grad', gradientUnits: 'userSpaceOnUse', x1: '60', y1: '60', x2: '340', y2: '340' });
  [['0', 'fx-stop-a'], ['0.55', 'fx-stop-b'], ['1', 'fx-stop-c']].forEach(function (s) {
    grad.appendChild(svgEl('stop', { offset: s[0] }, s[1]));
  });
  defs.appendChild(grad);
  svg.appendChild(defs);

  /* two pulse waves: they start at the first ring and spread out, fading before they reach the screen edge */
  svg.appendChild(svgEl('circle', { cx: c, cy: c, r: RADII[0] }, 'fx-wave'));
  svg.appendChild(svgEl('circle', { cx: c, cy: c, r: RADII[0] }, 'fx-wave fx-wave-b'));

  RADII.forEach(function (r, i) {
    const ring = svgEl('g', {}, 'fx-ring ' + (i % 2 ? 'in-b' : 'in-a'));
    ring.style.animationDelay = (i * 0.09).toFixed(2) + 's';
    ring.appendChild(svgEl('circle', { cx: c, cy: c, r: r }, 'fx-base'));

    const orbit = svgEl('g', {}, 'fx-orbit' + (i % 2 ? ' is-reverse' : ''));
    orbit.style.animationDuration = TURN_SECONDS[i] + 's';
    orbit.style.animationDelay = (-i * 7.3).toFixed(1) + 's';   // each ring starts at a different angle
    const len = ARC_LEN[i];
    const dash = { cx: c, cy: c, r: r, pathLength: '100', 'stroke-dasharray': len + ' ' + (100 - len) };
    orbit.appendChild(svgEl('circle', dash, 'fx-arc-glow'));    // soft wide halo under the lit arc
    const arc = svgEl('circle', dash, 'fx-arc');
    arc.setAttribute('stroke', 'url(#fx-grad)');
    orbit.appendChild(arc);
    ring.appendChild(orbit);
    svg.appendChild(ring);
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

  /* ---- the glow lifts a little while a button is pressed (like the reference's button hover) ---- */
  const form = loginEl.querySelector('.login-form');
  if (form) {
    form.addEventListener('pointerdown', function () { host.classList.add('is-hot'); }, { passive: true });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (name) {
      form.addEventListener(name, function () { host.classList.remove('is-hot'); }, { passive: true });
    });
  }

  /* ---- gentle parallax (skipped for people who asked for less motion) ----
     kept small (8 px) so even the outer ring never touches the screen edge */
  let tx = 0, ty = 0, px = 0, py = 0, raf = 0;
  function frame() {
    px += (tx - px) * 0.06;
    py += (ty - py) * 0.06;
    host.style.setProperty('--tx', (px * -8).toFixed(2) + 'px');
    host.style.setProperty('--ty', (py * -6).toFixed(2) + 'px');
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
