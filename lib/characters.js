// Two base faces, one male and one female, chosen as the most average of the set:
// every other proportion is reached by reshaping, not by swapping model. Each shares
// one skeleton and the same 52 ARKit blend shapes, so a new one only needs a GLB, a
// thumbnail and an entry in face-landmarks.json. `voice` picks its reaction sounds.
export const CHARACTERS = [
  { id: "sohel", name: "Male", voice: "low" },
  { id: "farhana", name: "Female", voice: "high" }
];

export const modelUrl = (id) => `/models/${id}.glb`;
export const thumbUrl = (id) => `/thumbs/${id}.webp`;

export function randomCharacter(exceptId) {
  const pool = CHARACTERS.filter((c) => c.id !== exceptId);
  return pool[Math.floor(Math.random() * pool.length)];
}
