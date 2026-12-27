import { Howl } from "howler";

const SLAPS = [1, 2, 3, 4, 5].map((n) => `/audio/slap-${n}.wav`);
const SWINGS = [1, 2, 3].map((n) => `/audio/swing-${n}.wav`);
// Victim voices, grouped by the pitch that suits the character.
const VOICES = {
  low: [1, 2, 3, 4].map((n) => `/audio/voice-low-${n}.wav`),
  high: [1, 2, 3, 4].map((n) => `/audio/voice-high-${n}.wav`)
};

const load = (src, pool = 4) => new Howl({ src: [src], preload: true, pool });

/**
 * The browser's own speech, used only when it has a voice for the language the
 * dialogue is written in. Reading Bengali out in an English voice would be worse
 * than not reading it at all, so with no match the line is left on screen alone.
 */
function createNarrator(language) {
  const speech = typeof window !== "undefined" ? window.speechSynthesis : null;
  if (!speech) return null;
  let voice;
  const pick = () => {
    const voices = speech.getVoices();
    if (!voices.length) return undefined; // the list arrives late in some browsers
    return voices.find((v) => v.lang?.toLowerCase().startsWith(language)) ?? null;
  };
  voice = pick();
  const refresh = () => { voice = pick(); };
  speech.addEventListener?.("voiceschanged", refresh);
  return {
    get available() {
      if (voice === undefined) voice = pick();
      return Boolean(voice);
    },
    say(text, volume) {
      if (voice === undefined) voice = pick();
      if (!voice || !text || volume <= 0) return false;
      speech.cancel(); // one line at a time, however fast the slaps come
      const line = new SpeechSynthesisUtterance(text);
      line.voice = voice;
      line.lang = voice.lang;
      line.volume = volume;
      line.rate = 1.06;
      try { speech.speak(line); } catch { return false; }
      return true;
    },
    dispose() {
      speech.removeEventListener?.("voiceschanged", refresh);
      speech.cancel();
    }
  };
}

/** Picks a different item each time, so nothing is heard twice in a row. */
function shuffler(length) {
  let last = -1;
  return () => {
    if (length < 2) return 0;
    let next = Math.floor(Math.random() * (length - 1));
    if (next >= last && last !== -1) next += 1;
    last = next;
    return next;
  };
}

/** Preloads every effect and never plays the same variant twice in a row. */
export function createSoundBank() {
  const slaps = SLAPS.map((src) => load(src));
  const swings = SWINGS.map((src) => load(src, 3));
  const whoosh = load("/audio/whoosh.wav");
  const voices = Object.fromEntries(Object.entries(VOICES).map(([key, list]) => [key, list.map((src) => load(src, 2))]));
  const all = [...slaps, ...swings, whoosh, ...Object.values(voices).flat()];
  const nextSlap = shuffler(slaps.length);
  const nextSwing = shuffler(swings.length);
  const nextVoice = Object.fromEntries(Object.keys(voices).map((key) => [key, shuffler(voices[key].length)]));
  const narrator = createNarrator("bn");
  let speaking = null; // one voice at a time, however fast the slaps come
  let level = 1;

  const play = (sound, { rate = 1, volume = 1 } = {}) => {
    const id = sound.play();
    sound.rate(rate, id);
    if (volume !== 1) sound.volume(sound.volume() * volume, id);
    return id;
  };

  return {
    setVolume(volume) {
      level = volume;
      all.forEach((sound) => sound.volume(volume));
    },
    /** Whether the dialogue can be spoken as well as shown. */
    get canSpeak() {
      return Boolean(narrator?.available);
    },
    /** Reads a line of dialogue out. Returns false when there is no voice for it. */
    say(text) {
      return Boolean(narrator?.say(text, level));
    },
    /** The arm on its way: air over the hand, and the sleeve and skin moving with it. */
    swing() {
      play(whoosh, { rate: 0.95 + Math.random() * 0.14 });
      play(swings[nextSwing()], { rate: 0.92 + Math.random() * 0.2, volume: 0.75 });
    },
    slap() {
      play(slaps[nextSlap()], { rate: 0.94 + Math.random() * 0.12 });
    },
    /** What the victim says about it. `pitch` is "low" or "high". */
    voice(pitch) {
      const key = voices[pitch] ? pitch : "low";
      if (speaking) speaking.sound.stop(speaking.id);
      const sound = voices[key][nextVoice[key]()];
      speaking = { sound, id: play(sound, { rate: 0.93 + Math.random() * 0.16, volume: 0.9 }) };
    },
    dispose() {
      narrator?.dispose();
      all.forEach((sound) => sound.unload());
    }
  };
}
