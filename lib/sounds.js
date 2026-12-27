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
 * Names that give a system voice's gender away. Most devices carry a single Bengali
 * voice with nothing in its name to go on, so these only decide anything where there
 * are several - Edge's online Bengali voices, mainly - and the pitch below covers the
 * rest. "female" contains "male", so the female test always has to run first.
 */
const FEMALE_VOICE = /female|woman|girl|nabanita|tanishaa/i;
const MALE_VOICE = /male|man|boy|pradeep|bashkar/i;

/**
 * The browser's own speech, used only when it has a voice for the language the
 * dialogue is written in. Reading Bengali out in an English voice would be worse
 * than not reading it at all, so with no match the line is left on screen alone.
 *
 * A man and a woman have to sound like two different people. Where the device has a
 * voice of each, each is used as it is; where it has only one, the same voice is
 * pitched up or down far enough that nobody mistakes one for the other.
 */
function createNarrator(language) {
  const speech = typeof window !== "undefined" ? window.speechSynthesis : null;
  if (!speech) return null;
  let cast; // undefined until the voice list has arrived, null when there is no voice
  const pick = () => {
    const voices = speech.getVoices();
    if (!voices.length) return undefined; // the list arrives late in some browsers
    const spoken = voices.filter((v) => v.lang?.toLowerCase().startsWith(language));
    if (!spoken.length) return null;
    const any = spoken.find((v) => v.default) ?? spoken[0];
    const female = spoken.find((v) => FEMALE_VOICE.test(v.name));
    const male = spoken.find((v) => !FEMALE_VOICE.test(v.name) && MALE_VOICE.test(v.name));
    return { high: female ?? any, low: male ?? any, separate: Boolean(female && male) };
  };
  cast = pick();
  const refresh = () => { cast = pick(); };
  speech.addEventListener?.("voiceschanged", refresh);
  return {
    get available() {
      if (cast === undefined) cast = pick();
      return Boolean(cast);
    },
    say(text, volume, pitch) {
      if (cast === undefined) cast = pick();
      if (!cast || !text || volume <= 0) return false;
      speech.cancel(); // one line at a time, however fast the slaps come
      const high = pitch === "high";
      const voice = cast[high ? "high" : "low"];
      const line = new SpeechSynthesisUtterance(text);
      line.voice = voice;
      line.lang = voice.lang;
      line.volume = volume;
      // Two voices already differ, and shifting them hard on top of that only makes
      // both sound like cartoons. One voice doing both has nothing else to tell them
      // apart, so there the shift has to be wide enough to hear at once.
      line.pitch = cast.separate ? (high ? 1.15 : 0.9) : (high ? 1.6 : 0.6);
      line.rate = high ? 1.1 : 1;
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
    /**
     * Reads a line of dialogue out in the victim's own voice. `pitch` is "low" or
     * "high", the same as the character's. Returns false when there is no voice for it.
     */
    say(text, pitch) {
      return Boolean(narrator?.say(text, level, pitch));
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
