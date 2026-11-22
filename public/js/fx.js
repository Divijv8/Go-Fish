// Animation toolkit. Everything moves with transform/opacity only (GPU-friendly).
import { makeCard } from './cards.js';

const layer = () => document.getElementById('fx');

// ---------- settings & timing ----------

export const settings = { speed: 'normal', vibrate: true };
const FACTORS = { normal: 1, fast: 0.55, off: 0 };
export const factor = () => FACTORS[settings.speed] ?? 1;
export const dur = (ms) => ms * factor();

const SUPPORTS_LINEAR = typeof CSS !== 'undefined' && CSS.supports('transition-timing-function', 'linear(0, 1)');
export const SPRING = SUPPORTS_LINEAR
  ? 'linear(0, 0.04 2%, 0.16 5%, 0.37 9%, 0.62 14%, 0.83 19%, 0.98 24%, 1.06 29%, 1.09 34%, 1.08 39%, 1.05 45%, 1.02 52%, 0.995 60%, 0.99 68%, 1 80%, 1)'
  : 'cubic-bezier(.34,1.45,.64,1)';
const GLIDE = 'cubic-bezier(.3,.6,.25,1)';

// ---------- skipping (tap to fast-forward) ----------

let skipping = false;
const sleepers = new Set();
export const isSkipping = () => skipping;

export function sleep(ms) {
  const d = dur(ms);
  if (skipping || d <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      sleepers.delete(done);
      resolve();
    };
    const timer = setTimeout(done, d);
    sleepers.add(done);
  });
}

export function skipAll() {
  skipping = true;
  for (const wake of [...sleepers]) wake();
  for (const a of layer().getAnimations({ subtree: true })) {
    try { a.finish(); } catch { /* infinite animations can't finish */ }
  }
}

export function resetSkip() {
  skipping = false;
}

function anim(el, keyframes, { duration = 500, delay = 0, easing = 'ease', fill = 'forwards' } = {}) {
  const a = el.animate(keyframes, { duration: dur(duration), delay: dur(delay), easing, fill });
  if (skipping) a.finish();
  return a;
}
const finished = (a) => a.finished.catch(() => {});

// ---------- geometry ----------

export const rectOf = (el) => el.getBoundingClientRect();
const centerOf = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
const tf = ({ x, y, r = 0, s = 1 }) => `translate(${x}px, ${y}px) rotate(${r}deg) scale(${s})`;

// ---------- flying cards ----------

/**
 * Fly a card along a curved path between two rects (DOMRect-like).
 * Returns { el, done } where done resolves when it lands.
 */
export function flyCard({
  card = null, from, to, startFace = 'down', endFace = startFace,
  duration = 620, delay = 0, scaleFrom = 1, scaleTo = 1, rotFrom = 0, rotTo = 0,
  lift, fade = false, keep = false, golden = false,
}) {
  const el = makeCard(card, { faceDown: startFace === 'down' });
  el.classList.add('flyer');
  if (golden) el.classList.add('golden');
  layer().append(el);
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const a = centerOf(from);
  const b = centerOf(to);
  const x0 = a.x - w / 2, y0 = a.y - h / 2, x1 = b.x - w / 2, y1 = b.y - h / 2;
  const L = lift ?? Math.min(150, Math.hypot(x1 - x0, y1 - y0) * 0.28);
  // Quadratic Bézier control point so the path peaks L px above the straight line.
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2 - 2 * L;
  const tilt = (x1 >= x0 ? 1 : -1) * 12;

  const frames = [];
  const N = 16;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const u = 1 - t;
    const bump = Math.sin(Math.PI * t);
    frames.push({
      transform: tf({
        x: u * u * x0 + 2 * u * t * cx + t * t * x1,
        y: u * u * y0 + 2 * u * t * cy + t * t * y1,
        r: rotFrom + (rotTo - rotFrom) * t + bump * tilt,
        s: scaleFrom + (scaleTo - scaleFrom) * t + bump * 0.14,
      }),
      opacity: fade && i === N ? 0 : 1,
    });
  }
  el.style.transform = frames[0].transform;
  const flight = anim(el, frames, { duration, delay, easing: GLIDE });

  if (startFace !== endFace) {
    const inner = el.firstElementChild;
    const up = 'rotateY(0deg)';
    const down = 'rotateY(180deg)';
    anim(inner, [{ transform: startFace === 'down' ? down : up }, { transform: endFace === 'down' ? down : up }], {
      duration: duration * 0.7, delay: delay + duration * 0.15, easing: 'cubic-bezier(.4,0,.2,1)',
    });
  }

  el._t = { x: x1, y: y1, r: rotTo, s: scaleTo };
  const done = finished(flight).then(() => {
    if (!keep) el.remove();
    return el;
  });
  return { el, done };
}

/** Move an already-flying ghost card to a new place. */
export function moveGhost(el, to, { duration = 420, delay = 0, easing = SPRING, opacity } = {}) {
  const from = el._t;
  const next = { ...from, ...to };
  const kf = [{ transform: tf(from) }, { transform: tf(next) }];
  if (opacity !== undefined) {
    kf[0].opacity = 1;
    kf[1].opacity = opacity;
  }
  el._t = next;
  return finished(anim(el, kf, { duration, delay, easing }));
}

// ---------- speech bubbles, splashes, particles ----------

export async function bubble(anchor, text, { tone = '', hold = 1000 } = {}) {
  if (!anchor) return;
  const r = rectOf(anchor);
  const b = document.createElement('div');
  b.className = `bubble ${tone}`;
  b.textContent = text;
  layer().append(b);
  const bw = b.offsetWidth;
  const bh = b.offsetHeight;
  const below = r.top < bh + 60;
  const x = Math.min(Math.max(r.left + r.width / 2, bw / 2 + 8), innerWidth - bw / 2 - 8);
  b.style.left = `${x}px`;
  b.style.top = `${below ? r.bottom + 10 : r.top - 10}px`;
  b.classList.toggle('below', below);
  anim(b, [{ transform: 'scale(.3)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 460, easing: SPRING });
  await sleep(hold);
  finished(anim(b, [{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(.85) translateY(-6px)', opacity: 0 }], { duration: 240 }))
    .then(() => b.remove());
}

export function ripple(rect, { rings = 3, color } = {}) {
  const c = centerOf(rect);
  for (let i = 0; i < rings; i++) {
    const ring = document.createElement('div');
    ring.className = 'ring';
    if (color) ring.style.borderColor = color;
    ring.style.left = `${c.x}px`;
    ring.style.top = `${c.y}px`;
    layer().append(ring);
    finished(anim(ring, [
      { transform: 'scale(.2)', opacity: 0.9 },
      { transform: 'scale(2.8)', opacity: 0 },
    ], { duration: 1100, delay: i * 170, easing: 'cubic-bezier(.2,.6,.3,1)' })).then(() => ring.remove());
  }
}

export function swimFish(rect) {
  const fish = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  fish.classList.add('swimmer');
  fish.innerHTML = '<use href="#fish"/>';
  layer().append(fish);
  const c = centerOf(rect);
  const x0 = rect.left - 50;
  const x1 = rect.right + 10;
  const frames = [];
  const N = 20;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const y = c.y + Math.sin(t * Math.PI * 3) * 12 - 10;
    const slope = Math.cos(t * Math.PI * 3) * 14;
    // Fish faces left in the symbol; flip it to swim right.
    frames.push({
      transform: `translate(${x0 + (x1 - x0) * t}px, ${y}px) rotate(${-slope}deg) scaleX(-1)`,
      opacity: i === 0 || i === N ? 0 : 1,
    });
  }
  finished(anim(fish, frames, { duration: 1500, easing: 'linear' })).then(() => fish.remove());
}

export async function goFish(pondEl, targetEl) {
  const r = rectOf(pondEl);
  ripple(r);
  swimFish(r);
  await bubble(targetEl, 'Go Fish!', { tone: 'fish', hold: 950 });
}

export function sparkle(rect, { count = 14, spread = 70 } = {}) {
  const c = centerOf(rect);
  for (let i = 0; i < count; i++) {
    const s = document.createElement('div');
    s.className = 'spark';
    s.style.left = `${c.x}px`;
    s.style.top = `${c.y}px`;
    layer().append(s);
    const angle = (i / count) * Math.PI * 2 + Math.random() * 0.5;
    const d = spread * (0.5 + Math.random() * 0.6);
    finished(anim(s, [
      { transform: 'translate(0,0) scale(.4)', opacity: 1 },
      { transform: `translate(${Math.cos(angle) * d}px, ${Math.sin(angle) * d}px) scale(1.1)`, opacity: 1, offset: 0.6 },
      { transform: `translate(${Math.cos(angle) * d * 1.2}px, ${Math.sin(angle) * d * 1.2 + 12}px) scale(0)`, opacity: 0 },
    ], { duration: 800, easing: 'cubic-bezier(.2,.7,.3,1)' })).then(() => s.remove());
  }
}

export function floatLabel(rect, text, cls = '') {
  const c = centerOf(rect);
  const l = document.createElement('div');
  l.className = `float-label ${cls}`;
  l.textContent = text;
  l.style.left = `${c.x}px`;
  l.style.top = `${c.y}px`;
  layer().append(l);
  return finished(anim(l, [
    { transform: 'translateY(10px) scale(.5)', opacity: 0 },
    { transform: 'translateY(0) scale(1.08)', opacity: 1, offset: 0.25 },
    { transform: 'translateY(-6px) scale(1)', opacity: 1, offset: 0.75 },
    { transform: 'translateY(-26px) scale(.96)', opacity: 0 },
  ], { duration: 1500, easing: 'ease-out' })).then(() => l.remove());
}

/** Four ghost cards snap into a book: gather, glow, shimmer, burst. */
export async function bookCeremony(ghosts, rect, label) {
  const c = centerOf(rect);
  await Promise.all(ghosts.map((g, i) => moveGhost(g, {
    x: c.x - g.offsetWidth / 2 + (i - 1.5) * 4,
    y: c.y - g.offsetHeight / 2 - i * 3,
    r: (i - 1.5) * 3,
    s: 1.12,
  }, { duration: 420, delay: i * 40 })));
  ghosts.forEach((g) => g.classList.add('golden'));
  ghosts[ghosts.length - 1].classList.add('shimmer');
  ripple(rect, { rings: 2, color: 'rgba(240,198,107,.8)' });
  sparkle(rect, { count: 18, spread: 90 });
  floatLabel({ left: c.x, top: c.y - 95, width: 0, height: 0 }, label, 'gold');
  await sleep(900);
}

export function confetti(count = 140) {
  const colors = ['#f0c66b', '#ff7a7a', '#7ad7f0', '#9be37b', '#ffffff', '#c89bff', '#ffb347'];
  for (let i = 0; i < count; i++) {
    const p = document.createElement('div');
    p.className = 'confetti';
    p.style.left = `${Math.random() * innerWidth}px`;
    p.style.background = colors[i % colors.length];
    if (i % 3 === 0) p.style.borderRadius = '50%';
    p.style.width = `${6 + Math.random() * 6}px`;
    p.style.height = `${8 + Math.random() * 10}px`;
    layer().append(p);
    const drift = (Math.random() - 0.5) * 220;
    const spin = (Math.random() - 0.5) * 1440;
    // Confetti ignores the speed setting so celebrations stay celebratory.
    p.animate([
      { transform: 'translate(0, 0) rotate(0deg)', opacity: 1 },
      { transform: `translate(${drift}px, ${innerHeight + 60}px) rotate(${spin}deg)`, opacity: 0.9 },
    ], { duration: 2400 + Math.random() * 2200, delay: Math.random() * 700, easing: 'cubic-bezier(.25,.4,.5,1)', fill: 'forwards' })
      .finished.catch(() => {}).then(() => p.remove());
  }
}

export function shake(el) {
  el?.animate(
    [{ translate: '0 0' }, { translate: '-7px 0' }, { translate: '7px 0' }, { translate: '-4px 0' }, { translate: '4px 0' }, { translate: '0 0' }],
    { duration: 380, easing: 'ease-out' },
  );
}

/** Pond cards riffle back and forth like a shuffle. */
export async function shuffle(cards) {
  const list = [...cards];
  const runs = list.map((c, i) => {
    const dir = i % 2 ? 1 : -1;
    return finished(anim(c, [
      { translate: '0 0' },
      { translate: `${dir * 42}px -4px`, offset: 0.25 },
      { translate: `${-dir * 6}px 0`, offset: 0.5 },
      { translate: `${dir * 36}px -3px`, offset: 0.7 },
      { translate: '0 0' },
    ], { duration: 950, delay: i * 14, easing: 'ease-in-out', fill: 'none' }));
  });
  await Promise.all(runs);
}

export function pop(el) {
  el?.animate([{ scale: '1' }, { scale: '1.18' }, { scale: '1' }], { duration: dur(420) || 1, easing: SPRING });
}

export function vibrate(pattern) {
  if (!settings.vibrate || factor() === 0) return;
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return; // browsers block it before a tap
  try { navigator.vibrate?.(pattern); } catch { /* unsupported */ }
}

// ---------- emoji reactions ----------
// They live in their own layer so tap-to-skip never cuts them short, and they ignore the
// animation-speed setting: a reaction is a message, not decoration.

const clouds = new Map(); // one cloud per player; a new reaction replaces the old one

export function reaction(anchor, emoji, key) {
  if (!anchor) return;
  const layerEl = document.getElementById('fx-react');
  clouds.get(key)?.remove();
  const r = rectOf(anchor);
  const c = document.createElement('div');
  c.className = 'cloud';
  c.innerHTML = '<span class="cloud-emoji"></span><i class="puff p1"></i><i class="puff p2"></i>';
  c.querySelector('.cloud-emoji').textContent = emoji;
  layerEl.append(c);
  clouds.set(key, c);

  const cw = c.offsetWidth;
  const ch = c.offsetHeight;
  const below = r.top < ch + 30; // no room above (top seats): float below the avatar instead
  const x = Math.min(Math.max(r.left + r.width / 2 + 14, cw / 2 + 6), innerWidth - cw / 2 - 6);
  c.style.left = `${x}px`;
  c.style.top = `${below ? r.bottom + 24 : r.top - 24}px`;
  c.classList.toggle('below', below);
  c.style.setProperty('--tail', `${r.left + r.width / 2 - x}px`); // puffs trail back to the avatar

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const grow = c.animate(
    reduced
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [{ transform: 'scale(.2) rotate(-12deg)', opacity: 0 }, { transform: 'scale(1) rotate(0)', opacity: 1 }],
    { duration: reduced ? 150 : 520, easing: SPRING, fill: 'both' },
  );
  if (!reduced) {
    c.querySelector('.cloud-emoji').animate(
      [{ transform: 'scale(.4) rotate(-25deg)' }, { transform: 'scale(1.25) rotate(10deg)', offset: 0.55 }, { transform: 'scale(1) rotate(0)' }],
      { duration: 650, delay: 120, easing: 'ease-out', fill: 'both' },
    );
  }
  grow.finished.catch(() => {}).then(() => {
    c.classList.add('bob');
    setTimeout(() => {
      if (clouds.get(key) !== c) return;
      c.classList.remove('bob');
      c.animate(
        [{ transform: 'translateY(0) scale(1)', opacity: 1 }, { transform: `translateY(${below ? 10 : -22}px) scale(.9)`, opacity: 0 }],
        { duration: 450, easing: 'ease-in', fill: 'forwards' },
      ).finished.catch(() => {}).then(() => {
        c.remove();
        if (clouds.get(key) === c) clouds.delete(key);
      });
    }, 2300);
  });
}

export function clearReactions() {
  for (const c of clouds.values()) c.remove();
  clouds.clear();
}
