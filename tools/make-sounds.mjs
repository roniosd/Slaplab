/*
 * Generates the sounds in public/audio that are not recordings: the cloth-and-air
 * noise of the arm moving, and the victim's voice.
 *
 *   node tools/make-sounds.mjs
 *
 * The voices are formant synthesis, the same idea as a speech synthesiser: a
 * glottal pulse train with jitter and vibrato, run through a cascade of resonators
 * tuned to the vowel being shouted. Nothing here is sampled from a person, so the
 * files stay CC0 like the rest of public/audio.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const SR = 44100;
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "audio");

/* ---------- helpers ---------- */

// Deterministic noise, so re-running the script gives byte-identical files.
let seed = 0x2f6e2b1;
const rnd = () => {
  seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
  return ((seed >>> 0) / 0xffffffff) * 2 - 1;
};
const reseed = (value) => { seed = value >>> 0 || 1; };

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * clamp01(t);
/** Piecewise-linear curve through [position, value] pairs, position in 0..1. */
const curve = (points) => (t) => {
  for (let i = 1; i < points.length; i++) {
    if (t <= points[i][0]) {
      const [p0, v0] = points[i - 1], [p1, v1] = points[i];
      return lerp(v0, v1, (t - p0) / Math.max(1e-6, p1 - p0));
    }
  }
  return points[points.length - 1][1];
};

/**
 * Two-pole resonator, as used in formant synthesis. `tune` changes the frequency
 * without clearing the state, which is what lets a vowel glide into another one.
 */
function resonator(freq, bandwidth) {
  let a = 0, b = 0, c = 0, y1 = 0, y2 = 0;
  const run = (x) => {
    const y = a * x + b * y1 + c * y2;
    y2 = y1; y1 = y;
    return y;
  };
  run.tune = (f, bw) => {
    const r = Math.exp((-Math.PI * bw) / SR);
    b = 2 * r * Math.cos((2 * Math.PI * f) / SR);
    c = -r * r;
    a = 1 - b - c;
  };
  run.tune(freq, bandwidth);
  return run;
}

function onePoleLow(freq) {
  const a = Math.exp((-2 * Math.PI * freq) / SR);
  let y = 0;
  return (x) => (y = y * a + x * (1 - a));
}

function onePoleHigh(freq) {
  const low = onePoleLow(freq);
  return (x) => x - low(x);
}

/** Short ambience, so a dry synthetic sound sits in the same room as the slaps. */
function room(buffer, { mix = 0.14, time = 0.055, feedback = 0.3 } = {}) {
  const delay = Math.round(time * SR);
  const out = Float32Array.from(buffer);
  for (let i = delay; i < out.length; i++) out[i] += out[i - delay] * feedback;
  for (let i = 0; i < out.length; i++) out[i] = buffer[i] * (1 - mix) + out[i] * mix;
  return out;
}

function normalise(buffer, peak = 0.92) {
  let max = 0;
  for (const v of buffer) max = Math.max(max, Math.abs(v));
  if (!max) return buffer;
  const gain = peak / max;
  for (let i = 0; i < buffer.length; i++) buffer[i] *= gain;
  return buffer;
}

/** Fades the very start and end, so no file begins or ends on a click. */
function trim(buffer, ms = 4) {
  const n = Math.round((ms / 1000) * SR);
  for (let i = 0; i < n && i < buffer.length; i++) {
    buffer[i] *= i / n;
    buffer[buffer.length - 1 - i] *= i / n;
  }
  return buffer;
}

function writeWav(name, buffer) {
  const data = Buffer.alloc(buffer.length * 2);
  for (let i = 0; i < buffer.length; i++) {
    const v = Math.max(-1, Math.min(1, buffer[i]));
    data.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SR, 24);
  header.writeUInt32LE(SR * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(join(OUT, name), Buffer.concat([header, data]));
  console.log(`${name}  ${(buffer.length / SR).toFixed(2)}s`);
}

/* ---------- the arm moving ---------- */

/**
 * Sleeve and skin passing through air: band-passed noise that rises in pitch and
 * level as the arm speeds up, with a little crackle of fabric over it.
 */
function armSwing({ seconds = 0.26, centre = 520, bright = 1, rustle = 1, key = 7 }) {
  reseed(key);
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  const body = resonator(centre, centre * 0.9);
  const air = resonator(centre * 3.1, centre * 2.4);
  const sub = onePoleLow(140);
  const level = curve([[0, 0], [0.18, 0.35], [0.62, 1], [0.78, 0.8], [1, 0]]);
  let fabric = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const noise = rnd();
    // Fabric is not smooth noise: it is a scatter of tiny events.
    if (Math.abs(rnd()) > 0.993) fabric = rnd() * 0.9;
    fabric *= 0.86;
    const voiced = body(noise) * 1.5 + air(noise) * 0.5 * bright + sub(noise) * 0.8;
    out[i] = (voiced + fabric * 0.5 * rustle) * level(t) ** 1.6;
  }
  return trim(normalise(room(out, { mix: 0.08 }), 0.6));
}

/* ---------- the victim ---------- */

const VOWELS = {
  ah: [730, 1090, 2440, 3400],
  aw: [570, 840, 2410, 3300],
  uh: [640, 1190, 2390, 3300],
  aa: [660, 1720, 2410, 3300],
  oo: [440, 1020, 2240, 3300],
  ee: [300, 2100, 2900, 3600]
};
const BANDWIDTHS = [80, 100, 140, 220];

/**
 * One shout. `shape` lists [position, vowel] pairs so a cry can move through a
 * diphthong, `pitch` is the f0 contour in multiples of `f0`, and `breath` mixes in
 * the noise of a voice pushed hard.
 */
function voice({ seconds, f0, shape, pitch, level, breath = 0.1, formantScale = 1, rasp = 0, drive = 1.9, key = 1 }) {
  reseed(key);
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  const filters = BANDWIDTHS.map((bw, i) => resonator(VOWELS.ah[i] * formantScale, bw));
  const noiseShape = resonator(1600 * formantScale, 1100);
  const tilt = onePoleLow(3400);
  // A shout is not dominated by its fundamental the way quiet speech is, so take
  // the bottom octave down and let the formants carry the sound.
  const boom = onePoleHigh(f0 * 1.15);

  const vowelAt = (t) => {
    for (let i = 1; i < shape.length; i++) {
      if (t <= shape[i][0]) {
        const [p0, a] = shape[i - 1], [p1, b] = shape[i];
        const k = clamp01((t - p0) / Math.max(1e-6, p1 - p0));
        return VOWELS[a].map((f, j) => lerp(f, VOWELS[b][j], k));
      }
    }
    return VOWELS[shape[shape.length - 1][1]];
  };

  let phase = 0, period = SR / f0, jitter = 1;
  let last = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n;

    // Formants only need re-tuning every millisecond; a glide still sounds smooth.
    if (i % 44 === 0) {
      const target = vowelAt(t);
      for (let j = 0; j < filters.length; j++) filters[j].tune(target[j] * formantScale, BANDWIDTHS[j] * (1 + rasp));
    }

    // Vibrato, plus the small cycle-to-cycle wobble that keeps a voice from buzzing.
    const vibrato = 1 + Math.sin((2 * Math.PI * 5.4 * i) / SR) * 0.018;
    const hz = f0 * pitch(t) * vibrato * jitter;
    period = SR / Math.max(50, hz);
    phase += 1 / period;
    if (phase >= 1) {
      phase -= 1;
      jitter = 1 + rnd() * (0.012 + rasp * 0.05);
    }

    // Rosenberg glottal pulse, differentiated: the sharp closing edge is what
    // gives a voice its harmonics.
    const p = phase;
    let flow = 0;
    if (p < 0.6) flow = 0.5 * (1 - Math.cos((Math.PI * p) / 0.6));
    else if (p < 0.9) flow = Math.cos((Math.PI * (p - 0.6)) / 0.6);
    const source = (flow - last) * 12;
    last = flow;

    const air = noiseShape(rnd()) * breath * (0.4 + 0.6 * t);
    const excite = source + air;
    let sum = 0;
    for (let j = 0; j < filters.length; j++) sum += filters[j](excite) * [1, 0.78, 0.5, 0.28][j];
    out[i] = tilt(boom(sum));
  }

  // Drive, then the envelope: a voice at full volume is already compressing in the
  // throat, and that is most of what makes a shout sound like effort.
  normalise(out, 1);
  const ceiling = Math.tanh(drive);
  for (let i = 0; i < n; i++) out[i] = (Math.tanh(out[i] * drive) / ceiling) * level(i / n);
  return trim(normalise(room(out, { mix: 0.13, time: 0.047 }), 0.88));
}

/* ---------- the set ---------- */

const rise = (peak) => curve([[0, 1.18], [0.08, 1.3], [0.3, 1], [1, peak]]);

const VOICES = [
  // Male-sounding: lower f0, formants as measured for an adult male vocal tract.
  { file: "voice-low-1", seconds: 0.52, f0: 132, formantScale: 1, breath: 0.09, rasp: 0.12, key: 11,
    shape: [[0, "ah"], [0.35, "ah"], [1, "oo"]], pitch: rise(0.74), level: curve([[0, 0], [0.04, 1], [0.45, 0.9], [1, 0]]) },
  { file: "voice-low-2", seconds: 0.44, f0: 118, formantScale: 1, breath: 0.16, rasp: 0.2, key: 23,
    shape: [[0, "uh"], [1, "uh"]], pitch: curve([[0, 1.1], [0.12, 1.14], [1, 0.66]]), level: curve([[0, 0], [0.03, 1], [0.3, 0.75], [1, 0]]) },
  { file: "voice-low-3", seconds: 0.62, f0: 146, formantScale: 1.02, breath: 0.12, rasp: 0.08, key: 37,
    shape: [[0, "aa"], [0.45, "ah"], [1, "uh"]], pitch: curve([[0, 1.25], [0.1, 1.34], [0.5, 1.02], [1, 0.7]]), level: curve([[0, 0], [0.05, 1], [0.55, 0.82], [1, 0]]) },
  { file: "voice-low-4", seconds: 0.38, f0: 124, formantScale: 0.98, breath: 0.22, rasp: 0.26, key: 53,
    shape: [[0, "aw"], [1, "aw"]], pitch: curve([[0, 1.05], [0.15, 1], [1, 0.6]]), level: curve([[0, 0], [0.04, 1], [0.35, 0.6], [1, 0]]) },
  // Female-sounding: higher f0 and a shorter vocal tract, so every formant moves up.
  { file: "voice-high-1", seconds: 0.5, f0: 232, formantScale: 1.17, breath: 0.1, rasp: 0.06, key: 71,
    shape: [[0, "ah"], [0.4, "ah"], [1, "oo"]], pitch: rise(0.78), level: curve([[0, 0], [0.04, 1], [0.45, 0.88], [1, 0]]) },
  { file: "voice-high-2", seconds: 0.42, f0: 248, formantScale: 1.2, breath: 0.14, rasp: 0.05, key: 89,
    shape: [[0, "aa"], [1, "ee"]], pitch: curve([[0, 1.2], [0.1, 1.38], [1, 0.9]]), level: curve([[0, 0], [0.03, 1], [0.3, 0.8], [1, 0]]) },
  { file: "voice-high-3", seconds: 0.58, f0: 214, formantScale: 1.15, breath: 0.12, rasp: 0.1, key: 101,
    shape: [[0, "uh"], [0.5, "ah"], [1, "uh"]], pitch: curve([[0, 1.1], [0.12, 1.22], [0.55, 1], [1, 0.72]]), level: curve([[0, 0], [0.05, 1], [0.5, 0.85], [1, 0]]) },
  { file: "voice-high-4", seconds: 0.36, f0: 262, formantScale: 1.22, breath: 0.2, rasp: 0.14, key: 127,
    shape: [[0, "aw"], [1, "ah"]], pitch: curve([[0, 1.15], [0.14, 1.08], [1, 0.74]]), level: curve([[0, 0], [0.03, 1], [0.32, 0.62], [1, 0]]) }
];

writeWav("swing-1.wav", armSwing({ seconds: 0.26, centre: 520, bright: 1, rustle: 1, key: 7 }));
writeWav("swing-2.wav", armSwing({ seconds: 0.22, centre: 610, bright: 0.8, rustle: 1.3, key: 19 }));
writeWav("swing-3.wav", armSwing({ seconds: 0.3, centre: 450, bright: 1.2, rustle: 0.8, key: 31 }));
for (const { file, ...options } of VOICES) writeWav(`${file}.wav`, voice(options));
