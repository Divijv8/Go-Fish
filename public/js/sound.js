// Sound effects, synthesized with WebAudio (no audio files to download).
// Browsers only allow audio after a tap, so the context is created on the first interaction.

export const soundSettings = { on: true };

let ctx = null;
let master = null;
let noiseBuf = null;
const lastPlayed = new Map();

function unlock() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.55;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp).connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
}
for (const ev of ['pointerdown', 'keydown', 'touchend']) addEventListener(ev, unlock, { capture: true, passive: true });

// ---------- building blocks ----------

function tone(freq, { at = 0, dur = 0.15, type = 'sine', vol = 0.3, to, attack = 0.005, detune = 0 } = {}) {
  const t = ctx.currentTime + at;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  o.detune.value = detune;
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.05);
}

function noise({ at = 0, dur = 0.08, vol = 0.25, freq = 2500, q = 0.8, type = 'bandpass', sweepTo } = {}) {
  const t = ctx.currentTime + at;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.setValueAtTime(freq, t);
  if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
  f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t, Math.random() * 0.3);
  src.stop(t + dur + 0.02);
}

const NOTE = (n) => 440 * 2 ** ((n - 69) / 12); // MIDI note number to Hz

// ---------- the sounds ----------

const SOUNDS = {
  click: () => tone(1250, { dur: 0.05, vol: 0.12, type: 'triangle', to: 900 }),
  select: () => {
    tone(NOTE(84), { dur: 0.09, vol: 0.14, type: 'triangle' });
    noise({ dur: 0.04, vol: 0.08, freq: 5000 });
  },
  deselect: () => tone(NOTE(76), { dur: 0.08, vol: 0.1, type: 'triangle' }),
  card: () => noise({ dur: 0.07, vol: 0.22, freq: 3200, q: 0.6, sweepTo: 1200 }),
  shuffle: () => {
    for (let i = 0; i < 14; i++) noise({ at: i * 0.045 + Math.random() * 0.015, dur: 0.05, vol: 0.12, freq: 2600 + Math.random() * 1500 });
  },
  ask: () => {
    tone(NOTE(72), { dur: 0.12, vol: 0.12, type: 'sine' });
    tone(NOTE(79), { at: 0.09, dur: 0.18, vol: 0.12, type: 'sine' });
  },
  asked: () => {
    // "Hey, you!": two bright pings.
    tone(NOTE(88), { dur: 0.18, vol: 0.16, type: 'sine' });
    tone(NOTE(91), { at: 0.13, dur: 0.3, vol: 0.16, type: 'sine' });
  },
  give: () => {
    noise({ dur: 0.22, vol: 0.14, freq: 900, q: 0.5, sweepTo: 3500 });
    tone(NOTE(67), { at: 0.05, dur: 0.16, vol: 0.1, type: 'triangle' });
  },
  gofish: () => {
    // Bloop, then bubbles.
    tone(700, { dur: 0.28, vol: 0.32, to: 140 });
    noise({ dur: 0.35, vol: 0.12, freq: 700, type: 'lowpass', sweepTo: 200 });
    for (let i = 0; i < 4; i++) tone(500 + Math.random() * 500, { at: 0.18 + i * 0.07, dur: 0.07, vol: 0.12, to: 1200 + Math.random() * 600 });
  },
  lucky: () => [79, 84, 88].forEach((n, i) => tone(NOTE(n), { at: i * 0.07, dur: 0.3, vol: 0.14, type: 'triangle' })),
  book: () => {
    // A rising chime for a set of four.
    [72, 76, 79, 84, 88].forEach((n, i) => {
      tone(NOTE(n), { at: i * 0.075, dur: 0.6, vol: 0.13, type: 'triangle' });
      tone(NOTE(n + 12), { at: i * 0.075, dur: 0.4, vol: 0.04, type: 'sine' });
    });
    noise({ at: 0.35, dur: 0.6, vol: 0.05, freq: 8000, type: 'highpass' });
  },
  turn: () => {
    tone(NOTE(81), { dur: 0.35, vol: 0.13, type: 'sine' });
    tone(NOTE(88), { at: 0.1, dur: 0.45, vol: 0.11, type: 'sine' });
  },
  skip: () => tone(NOTE(55), { dur: 0.18, vol: 0.12, type: 'triangle', to: NOTE(50) }),
  nope: () => {
    // Playful "uh-uh" for trying to fib.
    tone(NOTE(62), { dur: 0.14, vol: 0.18, type: 'square', detune: -8 });
    tone(NOTE(58), { at: 0.16, dur: 0.22, vol: 0.18, type: 'square', detune: -8 });
  },
  react: () => {
    tone(NOTE(86), { dur: 0.08, vol: 0.12, type: 'sine', to: NOTE(93) });
    noise({ dur: 0.05, vol: 0.06, freq: 6000 });
  },
  win: () => {
    const tune = [[72, 0], [76, 0.12], [79, 0.24], [84, 0.38], [79, 0.52], [84, 0.62]];
    for (const [n, at] of tune) {
      tone(NOTE(n), { at, dur: 0.32, vol: 0.13, type: 'triangle' });
      tone(NOTE(n - 12), { at, dur: 0.3, vol: 0.06, type: 'sine' });
    }
    [84, 88, 91, 96].forEach((n) => tone(NOTE(n), { at: 0.62, dur: 1.1, vol: 0.06, type: 'sine' }));
  },
  end: () => [76, 72, 74, 67].forEach((n, i) => tone(NOTE(n), { at: i * 0.16, dur: 0.35, vol: 0.11, type: 'triangle' })),
};

/** Play a named sound. Rapid repeats of the same sound are thinned out. */
export function play(name, { gap = 35 } = {}) {
  if (!soundSettings.on || !ctx || ctx.state !== 'running' || document.hidden) return;
  const now = performance.now();
  if (now - (lastPlayed.get(name) ?? -1e9) < gap) return;
  lastPlayed.set(name, now);
  try {
    SOUNDS[name]?.();
  } catch {
    /* audio is a nicety; never let it break the game */
  }
}
