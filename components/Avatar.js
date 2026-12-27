"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from "react";
import { useFrame, useLoader, useThree } from "@react-three/fiber";
import { useGLTF } from "@react-three/drei";
import * as THREE from "three";
import gsap from "gsap";
import SlapHand from "@/components/SlapHand";
import { modelUrl } from "@/lib/characters";
import { createRig } from "@/lib/avatarRig";
import { impactWeights, randomReaction } from "@/lib/reactions";

const CONTACT = 0.11; // seconds from click to contact
const MAX_QUEUE = 2;

const Avatar = forwardRef(function Avatar({ id, photo, onSwing, onContact, onVoice, onPhotoError, onReady, shake, focus }, ref) {
  const { scene } = useGLTF(modelUrl(id), false);
  const faceData = useLoader(THREE.FileLoader, "/models/face-landmarks.json");
  const gl = useThree((s) => s.gl);
  const size = useThree((s) => s.size);

  // One rig per loaded model, kept with it so returning to a character is instant.
  const rig = useMemo(() => {
    if (!scene.userData.rig) {
      const face = JSON.parse(faceData);
      scene.userData.rig = createRig(scene, face.avatars[id], face.triangles);
    }
    return scene.userData.rig;
  }, [scene, id, faceData]);

  // While another model loads, React hides this one and then removes it still hidden.
  // The object is cached, so make sure it is visible when it comes back.
  useLayoutEffect(() => { scene.visible = true; }, [scene]);

  const hand = useRef(null);
  const motion = useRef({ yaw: 0, pitch: 0, roll: 0, sway: 0, twist: 0, shrug: 0 });
  const eyes = useRef({ blink: 0, gazeX: 0, gazeY: 0 }); // separate, so a slap never cancels a blink halfway
  const slapState = useRef({ swinging: false, queue: [], next: 1, hits: 0, lastSide: 1 });
  const clock = useRef({ blinkAt: 1.5, time: 0 });
  const voiceCall = useRef(null);
  const callbacks = useRef({});
  useEffect(() => { callbacks.current = { onSwing, onContact, onVoice, onPhotoError, onReady }; });

  const react = useCallback((side) => {
    const m = motion.current, x = rig.expression;
    // Kill and restart from wherever the head is now, so fast slaps never jump or drift.
    // The marks are killed one cheek at a time, so a hit on one side doesn't freeze
    // the mark fading on the other.
    const cheek = side > 0 ? "x" : "y";
    slapState.current.hits += 1;
    slapState.current.lastSide = side;
    gsap.killTweensOf([m, x]);
    [rig.redness, rig.print, rig.soften, rig.impact].forEach((v) => gsap.killTweensOf(v, cheek));
    const jitter = 0.88 + Math.random() * 0.24;
    gsap.timeline()
      .to(m, { yaw: -0.72 * side * jitter, roll: 0.17 * side * jitter, pitch: 0.06, sway: -side, twist: -0.13 * side, shrug: 1, duration: 0.075, ease: "power3.out" })
      .to(m, { yaw: -0.5 * side, roll: 0.11 * side, pitch: 0.13, duration: 0.16, ease: "sine.inOut" })
      .to(m, { yaw: 0.05 * side, roll: -0.02 * side, pitch: 0.015, duration: 0.42, ease: "power2.inOut" })
      .to(m, { yaw: 0, roll: 0, pitch: 0, duration: 0.5, ease: "sine.out" })
      .to(m, { sway: 0, twist: 0, duration: 0.85, ease: "elastic.out(1, 0.6)" }, 0.16)
      .to(m, { shrug: 0, duration: 0.7, ease: "power2.inOut" }, 0.2);

    const zero = Object.fromEntries(Object.keys(x).map((k) => [k, 0]));
    const reaction = randomReaction();
    gsap.timeline()
      .to(x, { ...zero, ...impactWeights(side), duration: 0.045, ease: "power2.out" })
      .to(x, { ...zero, ...reaction.weights, duration: 0.26, ease: "power2.inOut" }, 0.14)
      .to(x, { ...zero, duration: 0.55, ease: "power1.inOut" }, 0.4 + reaction.hold);

    // The mark: the hand print is there at once and stays sharp, the flush takes a
    // moment to come up, and both then spread out and fade over the next few seconds.
    rig.soften[cheek] = 0;
    gsap.timeline()
      .to(rig.impact, { [cheek]: 1, duration: 0.02, ease: "power2.out" }, 0)
      .to(rig.impact, { [cheek]: 0, duration: 0.24, ease: "power2.out" }, 0.05)
      .to(rig.print, { [cheek]: Math.min(1, rig.print[cheek] + 0.8), duration: 0.04, ease: "power2.out" }, 0)
      .to(rig.redness, { [cheek]: Math.min(0.88, rig.redness[cheek] + 0.44), duration: 0.34, ease: "power2.out" }, 0.02)
      .add(fadeMark(rig, cheek), 0);

    // The victim's voice, on the same clock as everything else: people make the
    // sound a moment after they are hit, not at the instant of contact.
    voiceCall.current?.kill();
    voiceCall.current = gsap.delayedCall(0.07 + Math.random() * 0.05, () => callbacks.current.onVoice?.());
    shake.current = 1;
  }, [rig, shake]);

  const start = useCallback(function run(side) {
    const state = slapState.current;
    state.swinging = true;
    callbacks.current.onSwing?.();
    hand.current.swing(side, CONTACT, () => {
      react(side);
      callbacks.current.onContact?.();
      state.swinging = false;
      if (state.queue.length) run(state.queue.shift());
    });
  }, [react]);

  useImperativeHandle(ref, () => ({
    /** side: 1 = right of screen, -1 = left, 0 = alternate. */
    slap(side = 0) {
      const state = slapState.current;
      const chosen = side || state.next;
      state.next = -chosen;
      if (!state.swinging) start(chosen);
      else if (state.queue.length < MAX_QUEUE) state.queue.push(chosen);
    },
    /**
     * Holds a just-been-slapped face for a picture: eyes screwed up, head turned
     * away, and the hand still printed on the cheek. Resolves once it is on screen.
     */
    async pose() {
      const state = slapState.current;
      const side = state.lastSide;
      const cheek = side > 0 ? "x" : "y";
      const m = motion.current, x = rig.expression;
      const reaction = randomReaction();
      gsap.killTweensOf([m, x]);
      [rig.redness, rig.print, rig.soften, rig.impact].forEach((v) => gsap.killTweensOf(v, cheek));

      const zero = Object.fromEntries(Object.keys(x).map((k) => [k, 0]));
      const impact = impactWeights(side);
      // Half the moment of contact and half the reaction after it: the first alone
      // is a blur, the second alone looks like nothing happened.
      const held = Object.fromEntries(Object.keys(x).map((k) => [k, Math.max((impact[k] ?? 0) * 0.55, reaction.weights[k] ?? 0)]));
      const settle = gsap.timeline()
        .to(m, { yaw: -0.34 * side, roll: 0.09 * side, pitch: 0.05, sway: -side * 0.5, twist: -0.06 * side, shrug: 0.5, duration: 0.22, ease: "power2.out" }, 0)
        .to(x, { ...zero, ...held, duration: 0.22, ease: "power2.out" }, 0);
      // Only mark the cheek if this face has actually been hit.
      if (state.hits > 0) {
        rig.soften[cheek] = Math.min(rig.soften[cheek], 0.25);
        settle.to(rig.print, { [cheek]: Math.max(rig.print[cheek], 0.85), duration: 0.22 }, 0)
          .to(rig.redness, { [cheek]: Math.max(rig.redness[cheek], 0.6), duration: 0.22 }, 0);
      }
      await settle.then();
      await nextFrame();
    },

    /** Lets the pose go, and the mark carry on fading as it would have. */
    relax() {
      const cheek = slapState.current.lastSide > 0 ? "x" : "y";
      gsap.to(motion.current, { yaw: 0, pitch: 0, roll: 0, sway: 0, twist: 0, shrug: 0, duration: 0.55, ease: "power2.inOut" });
      gsap.to(rig.expression, { ...Object.fromEntries(Object.keys(rig.expression).map((k) => [k, 0])), duration: 0.5, ease: "power1.inOut" });
      if (slapState.current.hits > 0) fadeMark(rig, cheek);
    },

    reset() {
      slapState.current.queue.length = 0;
      slapState.current.hits = 0;
      voiceCall.current?.kill();
      gsap.killTweensOf([motion.current, rig.expression, rig.redness, rig.print, rig.soften, rig.impact]);
      gsap.to(motion.current, { yaw: 0, pitch: 0, roll: 0, sway: 0, twist: 0, shrug: 0, duration: 0.3 });
      gsap.to(rig.expression, { ...Object.fromEntries(Object.keys(rig.expression).map((k) => [k, 0])), duration: 0.3 });
      gsap.to([rig.redness, rig.print, rig.impact], { x: 0, y: 0, duration: 0.3 });
    }
  }), [rig, start]);

  useEffect(() => {
    const m = motion.current;
    focus.current = rig.headHeight;
    callbacks.current.onReady?.();
    return () => {
      voiceCall.current?.kill();
      gsap.killTweensOf([m, rig.expression, rig.redness, rig.print, rig.soften, rig.impact]);
      Object.keys(rig.expression).forEach((k) => { rig.expression[k] = 0; });
      rig.redness.set(0, 0);
      rig.print.set(0, 0);
      rig.soften.set(0, 0);
      rig.impact.set(0, 0);
      rig.dispose();
    };
  }, [rig, focus]);

  useEffect(() => {
    if (!photo) {
      rig.clearPhoto();
      hand.current?.setTone(rig.tone());
      return;
    }
    try {
      rig.applyPhoto(photo, gl, Math.min(size.width, size.height) < 600 ? 1024 : 2048);
      // The hand belongs to the same picture, so it takes the same skin tone.
      hand.current?.setTone(rig.tone());
    } catch (error) {
      callbacks.current.onPhotoError?.(error);
    }
    // Texture size is chosen when the photo arrives; resizing shouldn't rebake it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo, rig, gl]);

  useFrame(({ pointer }, delta) => {
    const m = motion.current, look = eyes.current, c = clock.current;
    const dt = Math.min(delta, 0.05);
    c.time += dt;
    const t = c.time;
    if (t > c.blinkAt) {
      c.blinkAt = t + 2 + Math.random() * 3.5;
      gsap.timeline().to(look, { blink: 1, duration: 0.07, ease: "power1.in" }).to(look, { blink: 0, duration: 0.13, ease: "power1.out" });
    }
    const ease = 1 - Math.exp(-dt * 6);
    look.gazeX += (pointer.x - look.gazeX) * ease;
    look.gazeY += (pointer.y - look.gazeY) * ease;

    const breath = Math.sin(t * 1.5);
    const driftX = Math.sin(t * 0.37) * 0.5 + Math.sin(t * 0.83 + 1) * 0.5;
    const driftY = Math.sin(t * 0.29 + 2) * 0.5 + Math.sin(t * 0.71) * 0.5;
    const yaw = m.yaw + driftX * 0.025 + look.gazeX * 0.05;
    const pitch = m.pitch + driftY * 0.014 - look.gazeY * 0.03;

    rig.rotate("spine", breath * 0.003, m.twist * 0.4, m.sway * 0.035);
    rig.rotate("chest", breath * 0.005, m.twist * 0.6, m.sway * 0.03);
    rig.rotate("neck", pitch * 0.4, yaw * 0.42, m.roll * 0.45);
    rig.rotate("head", pitch * 0.6, yaw * 0.58, m.roll * 0.55);
    const lift = m.shrug * 0.1 + breath * 0.006;
    rig.rotate("clavL", 0, 0, lift);
    rig.rotate("clavR", 0, 0, -lift);
    rig.rotate("armL", 0, 0, -0.42 - lift);
    rig.rotate("armR", 0, 0, 0.42 + lift);

    const x = rig.expression;
    const steady = Math.max(0, 1 - Math.abs(m.yaw) * 3);
    const gx = look.gazeX * 0.4 * steady, gy = look.gazeY * 0.3 * steady;
    const w = gazeWeights;
    Object.assign(w, x);
    // Pointer right of screen is the avatar's left.
    w.eyeLookOutLeft = Math.max(0, gx); w.eyeLookInRight = Math.max(x.eyeLookInRight, gx);
    w.eyeLookInLeft = Math.max(x.eyeLookInLeft, -gx); w.eyeLookOutRight = Math.max(0, -gx);
    w.eyeLookUpLeft = w.eyeLookUpRight = Math.max(0, gy);
    w.eyeLookDownLeft = w.eyeLookDownRight = Math.max(0, -gy);
    rig.setExpression(w, look.blink);
  });

  return (
    <>
      <primitive object={scene} />
      <SlapHand ref={hand} cheek={rig.cheek} />
    </>
  );
});

const gazeWeights = {};

/** How a mark settles and goes away. The same whether it was just made or posed for. */
function fadeMark(rig, cheek) {
  return gsap.timeline()
    .to(rig.soften, { [cheek]: 1, duration: 7.5, ease: "power1.in" }, 1.2)
    .to(rig.print, { [cheek]: 0, duration: 6.5, ease: "power1.in" }, 1.4)
    .to(rig.redness, { [cheek]: 0, duration: 9, ease: "power1.in" }, 2.2);
}

/** Waits for the renderer to put the pose on screen before anything reads the frame. */
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

export default Avatar;
