// Weights are ARKit blend shape names on the model. `both` expands Left/Right pairs.
const both = (pairs) =>
  Object.fromEntries(Object.entries(pairs).flatMap(([k, v]) => [[`${k}Left`, v], [`${k}Right`, v]]));

export const REACTIONS = [
  { name: "surprised", hold: 0.75, weights: { ...both({ eyeWide: 1, browOuterUp: 0.9 }), browInnerUp: 1, jawOpen: 0.34, mouthFunnel: 0.35 } },
  { name: "annoyed", hold: 0.95, weights: { ...both({ browDown: 1, eyeSquint: 0.7, mouthPress: 0.7, noseSneer: 0.45, mouthFrown: 0.45 }) } },
  { name: "hurt", hold: 0.8, weights: { ...both({ eyeBlink: 0.55, eyeSquint: 0.8, cheekSquint: 0.7, mouthStretch: 0.6, mouthLowerDown: 0.35, noseSneer: 0.5 }), browInnerUp: 0.8, jawOpen: 0.1 } },
  { name: "offended", hold: 0.9, weights: { ...both({ eyeWide: 0.5, mouthFrown: 0.8 }), browOuterUpLeft: 1, browDownRight: 0.8, jawOpen: 0.16, mouthLeft: 0.4 } },
  { name: "pout", hold: 0.9, weights: { ...both({ browDown: 0.35, mouthFrown: 0.7 }), browInnerUp: 0.9, mouthPucker: 0.6, mouthShrugLower: 0.8 } },
  { name: "dazed", hold: 1.0, weights: { ...both({ eyeBlink: 0.42, eyeLookIn: 0.9 }), browInnerUp: 0.6, jawOpen: 0.22, mouthLeft: 0.35 } },
  { name: "smirk", hold: 0.9, weights: { mouthSmileLeft: 0.75, mouthDimpleLeft: 0.6, browOuterUpRight: 0.8, browDownLeft: 0.4, eyeSquintLeft: 0.6, eyeSquintRight: 0.3 } },
  { name: "puffed", hold: 0.85, weights: { ...both({ browDown: 0.8, eyeWide: 0.3 }), cheekPuff: 1, mouthPucker: 0.35 } }
];

/** What the face does at the instant of contact, before the reaction. side: 1 = avatar's left cheek. */
export function impactWeights(side) {
  const near = side > 0 ? "Left" : "Right";
  const far = side > 0 ? "Right" : "Left";
  return {
    eyeBlinkLeft: 1, eyeBlinkRight: 1, eyeSquintLeft: 0.6, eyeSquintRight: 0.6,
    [`cheekSquint${near}`]: 1, [`noseSneer${near}`]: 0.5,
    [`mouth${far}`]: 1, [`jaw${far}`]: 1, jawOpen: 0.16, mouthPucker: 0.25, browDownLeft: 0.5, browDownRight: 0.5
  };
}

export const EXPRESSION_KEYS = [
  ...new Set([...REACTIONS.flatMap((r) => Object.keys(r.weights)), ...Object.keys(impactWeights(1)), ...Object.keys(impactWeights(-1))])
];

let last = -1;
export function randomReaction() {
  let next = Math.floor(Math.random() * REACTIONS.length);
  if (next === last) next = (next + 1) % REACTIONS.length;
  last = next;
  return REACTIONS[next];
}
