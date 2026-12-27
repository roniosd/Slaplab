"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Dices, Download, Maximize2, Minimize2, RotateCcw, Upload, Volume2, VolumeX } from "lucide-react";
import { ACCEPTED_TYPES, detectAndCropFace, faceProportions, PhotoError, shapeDistance } from "@/lib/face";
import { CHARACTERS, randomCharacter, thumbUrl } from "@/lib/characters";
import { randomDialogue } from "@/lib/dilog";
import { buildPostcard } from "@/lib/postcard";
import { createSoundBank } from "@/lib/sounds";

const AvatarScene = dynamic(() => import("@/components/AvatarScene"), { ssr: false });

/** Drops focus after a mouse or touch press, so Space goes back to slapping. */
const release = (event) => { if (event.detail > 0) event.currentTarget.blur(); };

/**
 * Starts from the character the photo is already closest to, across every proportion
 * the fitter will go on to match. The less the mesh has to move, the more of the
 * person's own face survives the trip.
 *
 * Hair counts for as much here as the whole shape of the face, because it is the one
 * thing about someone that painting their photo onto a head cannot carry: whoever is
 * picked, that is the hair the avatar is stuck with. Hair past the jaw also settles
 * which of the two voices answers, there being nothing else in a still photo that
 * says so with any confidence.
 */
const closestCharacter = (photo, avatars) => {
  const target = faceProportions(photo.landmarks);
  const length = photo.hair?.bald ? 0 : photo.hair?.length ?? 0;
  const offered = CHARACTERS.filter((item) => item.auto !== false);
  const pool = length > 0.5 ? offered.filter((item) => item.voice === "high") : offered;
  return pool.reduce((best, item) => {
    const score = shapeDistance(target, faceProportions(avatars[item.id])) + Math.abs(length - item.hair) * 1.6;
    return score < best.score ? { item, score } : best;
  }, { item: pool[0], score: Infinity }).item;
};

// Where a line can land without covering the counter, the controls or the preview.
const SPOTS = [
  { x: 64, y: 24, tilt: -3 },
  { x: 33, y: 28, tilt: 4 },
  { x: 72, y: 42, tilt: 2 },
  { x: 28, y: 46, tilt: -4 },
  { x: 50, y: 17, tilt: 1 },
  { x: 68, y: 56, tilt: -2 }
];
const SHOUT_MS = 2600;
export const CREDIT = { name: "Roni Dev", site: "softbin.com.bd", url: "https://softbin.com.bd/our-team/roni-dev" };
let lastSpot = -1;
const nextSpot = () => {
  let i = Math.floor(Math.random() * (SPOTS.length - 1));
  if (i >= lastSpot && lastSpot !== -1) i += 1;
  lastSpot = i;
  return SPOTS[i];
};

function IconButton({ label, onClick, children, ...rest }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={(e) => { release(e); onClick(e); }} className="control grid size-12 shrink-0 place-items-center rounded-full" {...rest}>
      {children}
    </button>
  );
}

export default function Game() {
  const [character, setCharacter] = useState(CHARACTERS[0]);
  const [slaps, setSlaps] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.8);
  const [photo, setPhoto] = useState(null); // { canvas, landmarks, preview }
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null); // { text, error }
  const [ready, setReady] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [keyDown, setKeyDown] = useState(false);
  const [shouts, setShouts] = useState([]); // lines the victim is saying right now
  const [showDisclaimer, setShowDisclaimer] = useState(false);

  const root = useRef(null);
  const scene = useRef(null);
  const file = useRef(null);
  const sounds = useRef(null);
  const upload = useRef(0);
  const picked = useRef(false); // whether the player has chosen a character themselves
  const total = useRef(0); // the count, readable without re-binding the key handler
  const shout = useRef({ id: 0, timers: new Set() });

  useEffect(() => {
    sounds.current = createSoundBank();
    return () => sounds.current.dispose();
  }, []);
  useEffect(() => {
    setShowDisclaimer(window.localStorage.getItem("slaplab-disclaimer-v3-seen") !== "true");
  }, []);
  useEffect(() => { sounds.current.setVolume(muted ? 0 : volume); }, [muted, volume]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(null), message.error ? 9000 : 4500);
    return () => clearTimeout(timer);
  }, [message]);

  const slap = useCallback((side = 0) => scene.current?.slap(side), []);
  const onSwing = useCallback(() => sounds.current?.swing(), []);
  const onContact = useCallback(() => {
    sounds.current?.slap();
    setSlaps((n) => { total.current = n + 1; return total.current; });
  }, []);
  const onReady = useCallback(() => setReady(true), []);

  // The voice follows whoever is on screen, so it keeps up with a character change.
  const voicePitch = useRef(character.voice);
  useEffect(() => { voicePitch.current = character.voice; }, [character]);

  /** The sound the victim makes, and the line that goes with it, together. */
  const onVoice = useCallback(() => {
    sounds.current?.voice(voicePitch.current);
    const text = randomDialogue();
    sounds.current?.say(text, voicePitch.current); // spoken too, where the browser has a Bengali voice
    const id = (shout.current.id += 1);
    setShouts((list) => [...list.slice(-2), { id, text, spot: nextSpot() }]);
    const timer = setTimeout(() => {
      shout.current.timers.delete(timer);
      setShouts((list) => list.filter((item) => item.id !== id));
    }, SHOUT_MS);
    shout.current.timers.add(timer);
  }, []);

  useEffect(() => {
    const timers = shout.current.timers;
    return () => { timers.forEach(clearTimeout); timers.clear(); };
  }, []);

  const clearPhoto = useCallback(() => {
    upload.current += 1; // ignore any detection still running
    setBusy(false);
    setPhoto((old) => {
      if (old) {
        old.canvas.width = old.canvas.height = 0; // drop the pixels now, not at garbage collection
        if (old.preview) URL.revokeObjectURL(old.preview);
      }
      return null;
    });
  }, []);
  const onPhotoError = useCallback((error) => {
    clearPhoto();
    if (!(error instanceof PhotoError)) console.error(error);
    setMessage({ error: true, text: error instanceof PhotoError ? error.message : "ছবিটি avatar-এ বসানো যায়নি। অন্য একটি ছবি চেষ্টা করুন।" });
  }, [clearPhoto]);

  /**
   * Strikes a slapped pose, grabs the frame, and lays the count and one of the
   * victim's lines over it before handing the file over.
   */
  const save = useCallback(async () => {
    const stage = scene.current;
    if (!stage) return;
    let blob;
    try {
      await stage.pose();
      const frame = await stage.capture();
      if (!frame) return;
      blob = await buildPostcard({ frame, slaps: total.current, line: randomDialogue(), credit: CREDIT });
    } catch (error) {
      console.error("Unable to build the picture", error);
      setMessage({ error: true, text: "ছবিটি সংরক্ষণ করা যায়নি। আবার চেষ্টা করুন।" });
      return;
    } finally {
      stage.relax();
    }
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.download = "slaplab-reaction.png";
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage({ text: "ছবিটি ডাউনলোড হয়েছে।" });
  }, []);

  useEffect(() => {
    const interactive = () => {
      const el = document.activeElement;
      return el && (["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(el.tagName) || el.isContentEditable);
    };
    const down = (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.code === "KeyS" && !event.repeat && document.activeElement?.type !== "file") { save(); return; }
      if (event.code !== "Space" || interactive()) return;
      event.preventDefault();
      if (event.repeat) return;
      setKeyDown(true);
      slap();
    };
    const up = (event) => { if (event.code === "Space") setKeyDown(false); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [slap, save]);

  useEffect(() => {
    const change = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (root.current.requestFullscreen) root.current.requestFullscreen().catch(() => {});
    else setMessage({ text: "এই ব্রাউজারে গেমের fullscreen সুবিধা নেই।" });
  };

  const onUpload = async (event) => {
    const chosen = event.target.files?.[0];
    event.target.value = "";
    if (!chosen) return;
    const ticket = ++upload.current;
    setBusy(true);
    setMessage(null);
    try {
      const result = await detectAndCropFace(chosen);
      if (ticket !== upload.current) return;
      try {
        const response = await fetch("/models/face-landmarks.json");
        const data = await response.json();
        // Only until the player says which they want: after that the photo reshapes
        // whoever is on screen, so asking for a woman doesn't get a man's voice back.
        if (!picked.current) {
          const matched = closestCharacter(result, data.avatars);
          setReady(false);
          setCharacter(matched);
        }
      } catch (error) {
        console.error("Unable to match avatar shape", error);
      }
      setPhoto((old) => {
        if (old) {
          old.canvas.width = old.canvas.height = 0;
          if (old.preview) URL.revokeObjectURL(old.preview);
        }
        return { ...result, preview: URL.createObjectURL(chosen) };
      });
      setMessage({ text: "আরও মজার ও সুন্দর মিলের জন্য মডেল বদলে বদলে দেখুন—যেটা আপনার ছবির সঙ্গে বেশি সিমিলার লাগে, সেটাই ব্যবহার করুন!" });
    } catch (error) {
      if (ticket !== upload.current) return;
      if (!(error instanceof PhotoError)) console.error(error);
      setMessage({ error: true, text: error instanceof PhotoError ? error.message : "ছবিটি পড়া যায়নি। অন্য একটি ছবি চেষ্টা করুন।" });
    } finally {
      if (ticket === upload.current) setBusy(false);
    }
  };

  const choose = (next) => {
    picked.current = true;
    if (next.id === character.id) return;
    setReady(false);
    setCharacter(next);
  };

  const resetAvatar = () => {
    if (photo) setMessage({ text: "ছবিটি এই পেজ থেকে সরানো হয়েছে।" });
    clearPhoto();
    setShouts([]);
    scene.current?.reset();
  };

  const onStagePointerDown = (event) => {
    if (event.button !== 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    slap(event.clientX - box.left >= box.width / 2 ? 1 : -1);
  };

  const dismissDisclaimer = () => {
    window.localStorage.setItem("slaplab-disclaimer-v3-seen", "true");
    setShowDisclaimer(false);
  };

  return (
    <div ref={root} className="fixed inset-0 h-dvh select-none overflow-hidden bg-studio">
      {showDisclaimer && <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-pine/85 p-3 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="disclaimer-title">
        <div className="relative my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-md rotate-[-1deg] overflow-hidden rounded-[2rem] border-4 border-pine bg-paper text-pine shadow-[10px_12px_0_#d93a34,0_24px_60px_rgb(0_0_0_/.45)] lg:max-h-none lg:max-w-2xl lg:overflow-visible">
          <div className="absolute -right-10 -top-10 size-28 rounded-full bg-[#ffd166]" />
          <div className="absolute -bottom-14 -left-8 size-32 rounded-full bg-[#06d6a0]" />
          <div className="relative p-4 sm:p-6 lg:p-8">
            <div className="mb-3 flex items-center justify-between gap-3 sm:mb-5">
              <span className="rounded-full bg-pine px-3 py-1 text-xs font-extrabold uppercase tracking-[.12em] text-paper">SlapLab by Roni Dev</span>
              <span className="rotate-6 text-3xl" aria-hidden="true">🤪</span>
            </div>
            <p className="mb-2 inline-block rotate-[-3deg] rounded-lg bg-[#ffd166] px-3 py-1 text-sm font-extrabold text-pine">⚠️ ফান অ্যালার্ট!</p>
            <h2 id="disclaimer-title" className="text-2xl font-black leading-tight tracking-tight sm:text-3xl lg:text-4xl">গালে না, শুধু স্ক্রিনে চাপ!</h2>
            <div className="mt-3 space-y-2 text-sm font-medium leading-snug text-pine/80 sm:mt-4 sm:space-y-3 sm:text-base sm:leading-relaxed">
              <p>বউ, এক্স-বউ, বয়ফ্রেন্ড বা গার্লফ্রেন্ড—যার ওপর যত রাগ জমে আছে, সবাইকে এখানে ভার্চুয়ালি জবাব দিয়ে মনটা হালকা করে নিন! 😄</p>
              <p>এটা একদম <span className="font-extrabold text-[#d93a34]">মজার জন্য বানানো</span> ভার্চুয়াল slap game—বাস্তবে কাউকে চড় দেওয়ার লাইসেন্স না কিন্তু! 😄 আপনার বসকেও আগে জিজ্ঞেস করে নেবেন, তবে এখানে ভার্চুয়ালি একটু মজা করা যাবে।</p>
              <p>চরিত্র বেছে নিয়ে <span className="font-extrabold text-[#d93a34]">Slap</span> চাপুন, অথবা Spacebar টিপুন। বন্ধুর ওপর মজা করে ভার্চুয়ালি রাগ ঝাড়ুন, কিংবা বসের ওপর জমে থাকা অভিমানটা এখানে এসে হালকা করে নিন—সবই কিন্তু স্ক্রিনে, বাস্তবে নয়! 😜</p>
              <p className="rounded-2xl border-2 border-dashed border-pine/25 bg-white/50 px-3 py-2 sm:px-4 sm:py-3">🔒 আপনার ছবি শুধু এই ডিভাইসেই থাকে—কোথাও স্টোর বা আপলোড হয় না।</p>
            </div>
            <button type="button" autoFocus onClick={dismissDisclaimer} className="slap-button mt-4 h-12 w-full rounded-2xl text-base font-extrabold text-white sm:mt-6 sm:h-14 sm:text-lg">বুঝেছি, এখন চড়াই! 👋</button>
          </div>
        </div>
      </div>}
      <div className="absolute inset-0 cursor-pointer touch-manipulation" onPointerDown={onStagePointerDown} data-ready={ready}>
        <AvatarScene ref={scene} characterId={character.id} photo={photo} onSwing={onSwing} onContact={onContact} onVoice={onVoice} onPhotoError={onPhotoError} onReady={onReady} />
      </div>
      <header className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-4 p-4 pt-[max(1rem,env(safe-area-inset-top))] sm:p-6">
        <div>
          <h1 className="text-lg font-bold tracking-tight sm:text-xl">SlapLab</h1>
          <div className="mt-1 flex items-center gap-3">
          <p className="leading-none" aria-live="off">
            <span key={slaps} className={`inline-block text-7xl font-extrabold tracking-tighter tabular-nums sm:text-8xl ${slaps ? "knock" : ""}`} data-testid="count">{slaps}</span>
            <span className="ml-2 text-lg font-medium">{slaps === 1 ? "slap" : "slaps"}</span>
          </p>
          <div className="pointer-events-auto">
            <IconButton label="Reset slap counter" onClick={() => { total.current = 0; setSlaps(0); }}><RotateCcw size={18} /></IconButton>
          </div>
          </div>
        </div>
        <div className="pointer-events-auto flex flex-col items-end gap-2 sm:flex-row sm:items-center">
          <div className="control flex h-12 items-center rounded-full">
            <input aria-label="Volume" className="range ml-5 hidden w-24 sm:block" type="range" min="0" max="1" step="0.05" value={muted ? 0 : volume}
              onChange={(e) => { setVolume(Number(e.target.value)); setMuted(Number(e.target.value) === 0); }} onPointerUp={(e) => e.currentTarget.blur()} />
            <button type="button" aria-label={muted ? "Turn sound on" : "Mute sound"} title={muted ? "Turn sound on" : "Mute sound"} className="grid size-12 place-items-center rounded-full"
              onClick={(e) => { release(e); if (muted && volume === 0) setVolume(0.8); setMuted((v) => !v); }}>
              {muted ? <VolumeX size={20} /> : <Volume2 size={20} />}
            </button>
          </div>
          <IconButton label="Download picture (S)" onClick={save}><Download size={20} /></IconButton>
          <IconButton label={isFullscreen ? "Exit fullscreen" : "Fullscreen"} onClick={toggleFullscreen}>{isFullscreen ? <Minimize2 size={20} /> : <Maximize2 size={20} />}</IconButton>
        </div>
      </header>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center gap-4 bg-linear-to-t from-pine/85 via-pine/45 to-transparent px-4 pt-20 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6 lg:grid lg:grid-cols-[1fr_auto_1fr] lg:items-end lg:pb-7">
        <div className="pointer-events-auto order-1 flex max-w-full items-center gap-2 lg:justify-self-start">
          <div role="group" aria-label="Choose a character" className="strip flex gap-2 overflow-x-auto p-1 lg:grid lg:grid-cols-4 lg:overflow-visible">
            {CHARACTERS.map((item) => (
              <button key={item.id} type="button" aria-label={item.name} title={item.name} aria-pressed={item.id === character.id} onClick={(e) => { release(e); choose(item); }}
                className={`size-14 shrink-0 overflow-hidden rounded-2xl bg-studio transition ${item.id === character.id ? "ring-3 ring-paper" : "hover:brightness-115"}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={thumbUrl(item.id)} alt="" width="56" height="56" draggable="false" className="size-full object-cover" />
              </button>
            ))}
          </div>
          <IconButton label="Random character" onClick={() => choose(randomCharacter(character.id))}><Dices size={20} /></IconButton>
        </div>

        <div className="pointer-events-auto order-3 lg:order-2">
          <button type="button" data-down={keyDown} disabled={!ready} aria-label="Slap"
            onPointerDown={(e) => { if (e.button === 0) slap(); }} onClick={(e) => { if (e.detail === 0) slap(); else e.currentTarget.blur(); }}
            className="slap-button mb-2 h-20 w-64 rounded-[2rem] text-4xl font-extrabold tracking-tight text-white sm:h-24 sm:w-72 sm:text-5xl">
            Slap
          </button>
          <p className="hidden text-center text-sm lg:block">Press Space, or click either cheek</p>
        </div>

        <div className="pointer-events-auto order-2 flex flex-col items-center gap-2 lg:order-3 lg:items-end lg:justify-self-end">
          <div className="flex items-center gap-2">
            <input ref={file} type="file" accept={ACCEPTED_TYPES.join(",")} onChange={onUpload} className="hidden" aria-hidden="true" tabIndex={-1} />
            <button type="button" disabled={busy} onClick={(e) => { release(e); file.current.click(); }} className="control flex h-12 items-center gap-2.5 rounded-full px-5 font-semibold">
              <Upload size={18} />{busy ? "মুখ খোঁজা হচ্ছে…" : photo ? "ছবি বদলান" : "ছবি যোগ করুন"}
            </button>
            <button type="button" onClick={(e) => { release(e); resetAvatar(); }} className="control flex h-12 items-center gap-2.5 rounded-full px-5 font-semibold">
              <RotateCcw size={18} />Reset
            </button>
          </div>
          <p className="hidden max-w-72 text-right text-sm leading-snug text-pretty lg:block">ছবি এই ডিভাইসের বাইরে যায় না। নিজের বা মজায় রাজি থাকা বন্ধুর ছবি ব্যবহার করুন।</p>
        </div>

        <footer className="pointer-events-auto order-4 text-center text-xs text-paper/60 lg:col-span-3 lg:mt-3">
          Built by{" "}
          <a href={CREDIT.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-paper/85 underline underline-offset-2 transition hover:text-paper">
            {CREDIT.name}
          </a>{" "}
          · {CREDIT.site}
        </footer>
      </div>

      <div aria-live="polite" className="pointer-events-none absolute inset-0 overflow-hidden">
        {shouts.map(({ id, text, spot }) => (
          <p key={id} style={{ left: `${spot.x}%`, top: `${spot.y}%`, "--tilt": `${spot.tilt}deg` }}
            className="shout absolute max-w-[min(20rem,70vw)] rounded-[1.35rem] bg-paper px-4 py-2.5 text-center text-base font-semibold leading-snug text-pine text-pretty shadow-2xl sm:px-5 sm:py-3 sm:text-lg">
            {text}
          </p>
        ))}
      </div>

      <div role="status" className="pointer-events-none absolute inset-x-4 top-32 flex justify-center sm:top-24">
        {message && <p data-error={message.error ? "" : undefined} className={`max-w-md rounded-2xl px-5 py-3 text-center font-medium text-pretty ${message.error ? "bg-paper text-flush-deep" : "bg-pine text-paper"}`}>{message.text}</p>}
      </div>
      {photo?.preview && <aside className="pointer-events-none absolute left-4 top-1/2 hidden -translate-y-1/2 sm:block lg:left-6" aria-label="Uploaded photo preview">
        <div className="overflow-hidden rounded-2xl border-2 border-paper/70 bg-pine/80 p-1 shadow-2xl">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo.preview} alt="Uploaded photo" className="size-24 rounded-xl object-cover lg:size-32" />
        </div>
      </aside>}
    </div>
  );
}
