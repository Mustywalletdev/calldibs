// Tiny synthesized sound effects (no audio files). Browsers only allow sound after a tap,
// so the AudioContext starts on the first user gesture.

let ctx = null;
let muted = false;
try {
  muted = localStorage.getItem("dibs:muted") === "1";
} catch {}

function ac() {
  if (muted) return null;
  if (!ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    ctx = new C();
  }
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}

for (const ev of ["pointerdown", "keydown"]) window.addEventListener(ev, () => ac(), { once: true, capture: true });

export function isMuted() {
  return muted;
}

export function setMuted(v) {
  muted = v;
  try {
    localStorage.setItem("dibs:muted", v ? "1" : "0");
  } catch {}
}

function tone(freq, start, dur, { type = "sine", gain = 0.18, slideTo } = {}) {
  const c = ac();
  if (!c) return;
  const t = c.currentTime + start;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

function noise(start, dur, { from = 3000, to = 800, gain = 0.25, q = 1.2, type = "bandpass" } = {}) {
  const c = ac();
  if (!c) return;
  const t = c.currentTime + start;
  const len = Math.ceil(c.sampleRate * dur);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = c.createBufferSource();
  src.buffer = buf;
  const f = c.createBiquadFilter();
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(from, t);
  f.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(c.destination);
  src.start(t);
}

export const sfx = {
  catch() {
    tone(520, 0, 0.09, { type: "triangle" });
    tone(780, 0.07, 0.14, { type: "triangle" });
  },
  rip() {
    noise(0, 0.16, { from: 4500, to: 1200, gain: 0.35, q: 0.8 });
    noise(0.05, 0.12, { from: 2500, to: 600, gain: 0.2, q: 1.5 });
  },
  yeet() {
    noise(0, 0.38, { from: 400, to: 4000, gain: 0.22, q: 2.5 });
    tone(300, 0, 0.3, { type: "sine", gain: 0.08, slideTo: 900 });
  },
  tick(urgent) {
    tone(urgent ? 1500 : 1100, 0, 0.04, { type: "square", gain: 0.06 });
  },
  drop() {
    tone(392, 0, 0.22, { type: "sawtooth", gain: 0.08 });
    tone(370, 0.22, 0.22, { type: "sawtooth", gain: 0.08 });
    tone(349, 0.44, 0.22, { type: "sawtooth", gain: 0.08 });
    tone(330, 0.66, 0.5, { type: "sawtooth", gain: 0.08, slideTo: 290 });
  },
  win(big) {
    const notes = big ? [523, 659, 784, 1047, 784, 1047] : [659, 784, 1047];
    notes.forEach((n, i) => tone(n, i * 0.11, big && i === notes.length - 1 ? 0.6 : 0.16, { type: "triangle", gain: big ? 0.2 : 0.1 }));
  },
  spawn() {
    tone(880, 0, 0.08, { type: "sine", gain: 0.06 });
    tone(1320, 0.08, 0.12, { type: "sine", gain: 0.06 });
  },
};
