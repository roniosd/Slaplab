// Every model here shares one skeleton and the same 52 ARKit blend shapes, so the
// slap, the reactions and the photo fitting work the same on all of them. What they
// differ in is the thing a photo cannot supply: hair geometry, facial hair, build and
// the proportions of the face underneath. A photo reshapes whichever of them is on
// screen, and `closestCharacter` starts from the one whose face is already nearest,
// so the mesh has the least distance to travel and more of the person survives it.
//
// `voice` picks the reaction sounds and the pitch the dialogue is read out in.
// Adding another needs only a GLB, a thumbnail and an entry in face-landmarks.json.
// `hair` is how far this model's hair comes down the sides of the head, on the same
// scale a photo is measured on: 0 is cropped to the skull, 1 is past the jaw on both
// sides. `auto` is false for a model nobody should be given without asking - a cap is
// not something a photo can take off again.
export const CHARACTERS = [
  { id: "tanvir", name: "Faded sides", voice: "low", hair: 0.06 },
  { id: "rafi", name: "Short crop", voice: "low", hair: 0.12 },
  { id: "imran", name: "Side part", voice: "low", hair: 0.24 },
  { id: "sohel", name: "Cap and beard", voice: "low", hair: 0.4, auto: false },
  { id: "sadia", name: "Tied back", voice: "high", hair: 0.2 },
  { id: "mim", name: "Pinned up", voice: "high", hair: 0.32 },
  { id: "farhana", name: "Bob", voice: "high", hair: 0.6 },
  { id: "nusrat", name: "Long hair", voice: "high", hair: 0.95 }
];

export const modelUrl = (id) => `/models/${id}.glb`;
export const thumbUrl = (id) => `/thumbs/${id}.webp`;

/** Another model that still suits whoever is on screen: same voice, nearest hair. */
export function randomCharacter(exceptId) {
  const current = CHARACTERS.find((c) => c.id === exceptId);
  let pool = CHARACTERS.filter((c) => c.id !== exceptId && (!current || c.voice === current.voice));
  const near = pool.filter((c) => !current || Math.abs(c.hair - current.hair) < 0.4);
  if (near.length) pool = near;
  if (!pool.length) pool = CHARACTERS.filter((c) => c.id !== exceptId);
  return pool[Math.floor(Math.random() * pool.length)];
}
