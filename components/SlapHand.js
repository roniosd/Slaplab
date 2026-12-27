"use client";

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from "react";
import { useGLTF } from "@react-three/drei";
import * as THREE from "three";
import gsap from "gsap";
import { createHandRig } from "@/lib/handRig";
import { medianColor, textureRGB } from "@/lib/faceBake";

const HAND_URL = "/models/hand.glb";
useGLTF.preload(HAND_URL, false);

// Hand model axes: +Y along the fingers, -Z out of the palm, -X toward the thumb.
const pose = (fingers, back) => {
  const y = new THREE.Vector3(...fingers).normalize();
  const x = new THREE.Vector3().crossVectors(y, new THREE.Vector3(...back)).normalize();
  const z = new THREE.Vector3().crossVectors(x, y);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
};
const START = pose([0.25, 0.5, -0.8], [0.9, 0, 0.45]);
const CONTACT = pose([-0.12, 0.62, -0.78], [1, 0.05, -0.05]);
const END = pose([-0.75, 0.45, -0.5], [0.55, 0, -0.8]);

// Where the hand is in its own joints at each stage of the swing. The wrist is held
// back on the way in and whips through afterwards, which is what a slap looks like.
const COCKED = { wrist: -0.62, knuckle: -0.26, tip: -0.2, thumb: 0.18, spread: 0.25, press: 0 };
const LANDED = { wrist: 0.08, knuckle: -0.12, tip: -0.06, thumb: 0.22, spread: 0.85, press: 1 };
const FOLLOWED = { wrist: 0.52, knuckle: 0.6, tip: 0.72, thumb: 0.55, spread: 0.1, press: 0 };

// The hand texture is one patch of a whole-body atlas; this is the part of it that
// is hand, sampled on a grid so the median ignores nails, creases and shadow.
const TONE_SAMPLES = [];
for (let u = 0.06; u < 0.25; u += 0.045) for (let v = 0.55; v < 0.95; v += 0.055) TONE_SAMPLES.push([u, v]);

const NEUTRAL = new THREE.Color(1, 1, 1);

/** Swings a right hand at the avatar's left cheek, or its mirror image at the right one. */
const SlapHand = forwardRef(function SlapHand({ cheek }, ref) {
  const { scene } = useGLTF(HAND_URL, false);
  const group = useRef(null);
  const timeline = useRef(null);

  useLayoutEffect(() => { scene.visible = true; }, [scene]); // cached object, see Avatar.js

  const rig = useMemo(() => createHandRig(scene), [scene]);

  const materials = useMemo(() => {
    const list = [];
    scene.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.frustumCulled = false;
      o.material.transparent = true;
      o.material.envMapIntensity = 1;
      if (o.material.map) o.material.map.anisotropy = 8;
      list.push(o.material);
    });
    return list;
  }, [scene]);

  // The hand's own skin tone, so it can be shifted toward the person being slapped.
  // Read once and kept with the model, which outlives this component.
  const ownTone = useMemo(() => {
    if (scene.userData.handTone !== undefined) return scene.userData.handTone;
    const map = materials.find((m) => m.map)?.map;
    let tone = null;
    try {
      if (map?.image) tone = medianColor(textureRGB(map.image), TONE_SAMPLES);
    } catch {
      tone = null; // a texture that can't be read just means no tone matching
    }
    scene.userData.handTone = tone;
    return tone;
  }, [materials, scene]);

  useEffect(() => () => { timeline.current?.kill(); rig.rest(); }, [rig]);

  useImperativeHandle(ref, () => ({
    /** Tints the hand toward a skin tone, so it belongs to the same picture. */
    setTone(tone) {
      for (const material of materials) {
        if (!tone || !ownTone) material.color.setScalar(1);
        else {
          material.color.setRGB(
            THREE.MathUtils.clamp(tone.r / Math.max(ownTone.r, 1e-3), 0.45, 2.1),
            THREE.MathUtils.clamp(tone.g / Math.max(ownTone.g, 1e-3), 0.45, 2.1),
            THREE.MathUtils.clamp(tone.b / Math.max(ownTone.b, 1e-3), 0.45, 2.1)
          ).lerp(NEUTRAL, 0.25); // keep some of the hand's own colour
        }
      }
    },

    swing(side, contactAt, onContact) {
      const g = group.current;
      if (!g) return onContact();
      timeline.current?.kill();
      const s = { t: 0, fade: 0, ...COCKED };
      const contact = new THREE.Vector3(cheek.x + 0.022, cheek.y - 0.005, cheek.z + 0.005);
      const start = contact.clone().add(new THREE.Vector3(0.42, -0.1, 0.24));
      const end = contact.clone().add(new THREE.Vector3(-0.42, -0.12, 0.3));
      const mid = new THREE.Vector3();
      g.parent.scale.x = side;
      g.visible = true;
      const place = () => {
        if (s.t <= 1) {
          mid.copy(start).lerp(contact, s.t);
          mid.z += Math.sin(s.t * Math.PI) * 0.05;
          mid.y += Math.sin(s.t * Math.PI) * 0.02; // the arm swings through an arc, not a line
          g.quaternion.slerpQuaternions(START, CONTACT, s.t);
        } else {
          mid.copy(contact).lerp(end, s.t - 1);
          mid.z += Math.sin((s.t - 1) * Math.PI) * 0.09; // clear the nose on the way past
          g.quaternion.slerpQuaternions(CONTACT, END, s.t - 1);
        }
        g.position.copy(mid);
        rig.pose(s);
        materials.forEach((m) => { m.opacity = s.fade; });
      };
      place();
      timeline.current = gsap.timeline({ onUpdate: place, onComplete: () => { g.visible = false; rig.rest(); } })
        .to(s, { fade: 1, duration: contactAt * 0.4, ease: "none" }, 0)
        .to(s, { t: 1, duration: contactAt, ease: "power2.in" }, 0)
        // The wrist stays back almost to the end, then snaps: the fingers arrive last.
        .to(s, { wrist: LANDED.wrist, knuckle: LANDED.knuckle, tip: LANDED.tip, thumb: LANDED.thumb, duration: contactAt * 0.75, ease: "power3.in" }, contactAt * 0.25)
        .to(s, { spread: LANDED.spread, press: LANDED.press, duration: 0.035, ease: "power2.out" }, contactAt)
        .call(onContact, undefined, contactAt)
        .to(s, { t: 2, duration: 0.2, ease: "power1.out" }, contactAt + 0.015)
        .to(s, { press: 0, spread: FOLLOWED.spread, duration: 0.14, ease: "power1.inOut" }, contactAt + 0.04)
        .to(s, { wrist: FOLLOWED.wrist, knuckle: FOLLOWED.knuckle, tip: FOLLOWED.tip, thumb: FOLLOWED.thumb, duration: 0.18, ease: "power2.out" }, contactAt + 0.02)
        .to(s, { fade: 0, duration: 0.09, ease: "none" }, contactAt + 0.12);
    }
  }), [cheek, materials, ownTone, rig]);

  return <group><group ref={group} visible={false}><primitive object={scene} /></group></group>;
});

export default SlapHand;
