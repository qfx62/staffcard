// StaffCard sound effects. Every sound is synthesised here with the Web Audio API (no files, no keys).
// Rules: a sound only confirms something that actually happened (a press, a panel opening, an upload finishing),
// sounds are short and quiet, clicks are rate-limited, and there is always a visible mute button.
// Default: on, except for people who ask their system for reduced motion. The choice is remembered per device.
//
// Use: import './sfx.mjs' once per page. Other code can trigger a sound with play('success') from here,
// or without importing anything: document.dispatchEvent(new CustomEvent('sc:sfx', { detail: 'success' })).

const KEY = 'sc_sfx';
let ctx = null, master = null;

const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const isOn = () => (stored() ? stored() === 'on' : !reduced());
export function setOn(on) { try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch {} syncButton(); }

function audio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.55;
    // A touch of warmth: gentle low-pass on everything so nothing sounds harsh.
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 7000;
    master.connect(lp).connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

/* ---------- building blocks ---------- */
function tone(t, { freq, to, type = 'sine', dur = 0.08, gain = 0.2, attack = 0.004 }) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t); o.stop(t + dur + 0.02);
}
let noiseBuf = null;
function noise(t, { dur = 0.03, gain = 0.15, freq = 2400, q = 1.2 }) {
  if (!noiseBuf) {
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.25, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = noiseBuf;
  f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t); src.stop(t + dur + 0.02);
}

/* ---------- the palette ---------- */
const SOUNDS = {
  // Press / select: dry tactile click.
  tap(t) { noise(t, { dur: 0.022, gain: 0.16, freq: 3200, q: 1.6 }); tone(t, { freq: 1500, to: 1100, dur: 0.035, gain: 0.05 }); },
  // Small selection change (filter chips, toggles).
  tick(t) { tone(t, { freq: 2300, to: 1900, dur: 0.03, gain: 0.06, type: 'triangle' }); noise(t, { dur: 0.012, gain: 0.08, freq: 5200, q: 2 }); },
  // Panel opens: soft magnetic catch, rising.
  open(t) { tone(t, { freq: 320, to: 640, dur: 0.12, gain: 0.11, attack: 0.01 }); tone(t + 0.05, { freq: 960, dur: 0.07, gain: 0.04, type: 'triangle' }); noise(t, { dur: 0.05, gain: 0.05, freq: 1800 }); },
  // Panel closes: the same, falling.
  close(t) { tone(t, { freq: 620, to: 300, dur: 0.11, gain: 0.09, attack: 0.008 }); noise(t, { dur: 0.04, gain: 0.04, freq: 1400 }); },
  // Completion: small upward confirmation (two notes, restrained).
  success(t) {
    tone(t, { freq: 659.3, dur: 0.16, gain: 0.1, type: 'triangle', attack: 0.008 });
    tone(t + 0.085, { freq: 987.8, dur: 0.24, gain: 0.09, type: 'triangle', attack: 0.008 });
    tone(t + 0.085, { freq: 1975.5, dur: 0.18, gain: 0.015 });
  },
  // Something went wrong: muted, non-alarming low pulse.
  error(t) { tone(t, { freq: 196, to: 150, dur: 0.16, gain: 0.14, type: 'sine', attack: 0.01 }); tone(t + 0.11, { freq: 170, to: 130, dur: 0.16, gain: 0.1 }); },
  // Like: a bright, soft double pluck.
  like(t) {
    tone(t, { freq: 880, to: 1320, dur: 0.09, gain: 0.08, type: 'triangle', attack: 0.004 });
    tone(t + 0.06, { freq: 1760, dur: 0.14, gain: 0.05, type: 'sine', attack: 0.004 });
    noise(t, { dur: 0.02, gain: 0.06, freq: 4200, q: 2 });
  },
  // Account deleted: a falling, airy sweep.
  erase(t) {
    noise(t, { dur: 0.35, gain: 0.07, freq: 1200, q: 0.6 });
    tone(t, { freq: 520, to: 130, dur: 0.38, gain: 0.1, attack: 0.01 });
  },
  // Upload starts: short airy lift.
  lift(t) { noise(t, { dur: 0.14, gain: 0.05, freq: 900, q: 0.7 }); tone(t, { freq: 420, to: 760, dur: 0.14, gain: 0.05, attack: 0.03 }); },
};

const last = {};
export function play(name) {
  if (!isOn() || !SOUNDS[name]) return;
  const now = performance.now();
  if (now - (last[name] || 0) < 70) return; // rate limit: one sound per gesture
  last[name] = now;
  const c = audio();
  if (!c) return;
  try { SOUNDS[name](c.currentTime + 0.005); } catch {}
}

/* ---------- automatic wiring ---------- */
document.addEventListener('sc:sfx', (e) => play(e.detail));

document.addEventListener('click', (e) => {
  const el = e.target.closest('button, a[href], [role="button"], label[for], summary, input[type="checkbox"], input[type="radio"]');
  if (!el || el.disabled || el.closest('[data-sfx="off"]')) return;
  if (el.closest('.sfx-toggle')) return;
  const explicit = el.closest('[data-sfx]')?.dataset.sfx;
  if (explicit) return play(explicit);
  if (el.matches('[data-open]')) return play('open');
  if (el.matches('[data-close], .xd-close')) return play('close');
  if (el.matches('.xd-chip, input[type="checkbox"], input[type="radio"], .chip, .tag button')) return play('tick');
  play('tap');
}, true);

// Any dialog closing (Escape key, backdrop click) gets the close sound.
document.addEventListener('close', (e) => { if (e.target instanceof HTMLDialogElement) play('close'); }, true);

/* ---------- mute button ---------- */
let btn = null;
const ICON_ON = '<path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>';
const ICON_OFF = '<path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="m16 9 6 6M22 9l-6 6"/>';
function syncButton() {
  if (!btn) return;
  const on = isOn();
  btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${on ? ICON_ON : ICON_OFF}</svg>`;
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', on ? 'Sound effects on. Turn off' : 'Sound effects off. Turn on');
  btn.title = on ? 'Sound on' : 'Sound off';
  btn.classList.toggle('off', !on);
}
function mountButton() {
  if (btn || document.querySelector('.sfx-toggle')) return;
  btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'sfx-toggle';
  btn.addEventListener('click', () => { const on = !isOn(); setOn(on); if (on) play('success'); });
  document.body.append(btn);
  syncButton();
}
if (document.body) mountButton(); else addEventListener('DOMContentLoaded', mountButton);
