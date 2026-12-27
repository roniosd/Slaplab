// Local face detection. The WASM runtime and the model are served from /public,
// so a photo is never sent anywhere and no third-party host is contacted.
export const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const MAX_BYTES = 12 * 1024 * 1024;
const CROP = 1024;

export class PhotoError extends Error {}

let landmarkerPromise;

async function createLandmarker(delegate) {
  const { FaceLandmarker } = await import("@mediapipe/tasks-vision");
  // The runtime keeps the console.error it finds while loading, so filtering here is enough.
  return withoutInfoLogs(() => FaceLandmarker.createFromOptions(
    { wasmLoaderPath: "/mediapipe/vision_wasm_internal.js", wasmBinaryPath: "/mediapipe/vision_wasm_internal.wasm" },
    { baseOptions: { modelAssetPath: "/mediapipe/face_landmarker.task", delegate }, runningMode: "IMAGE", numFaces: 2 }
  ));
}

function getLandmarker() {
  if (!landmarkerPromise) {
    // CPU is quick enough for one still photo and behaves the same on every device.
    landmarkerPromise = createLandmarker("CPU").catch((error) => {
      landmarkerPromise = undefined; // allow a retry after a network failure
      throw error;
    });
  }
  return landmarkerPromise;
}

/**
 * The proportions that make one face look different from another, each as a fraction
 * of the width across the cheekbones. Being ratios of distances in the picture plane,
 * they read the same off an avatar in metres and off a photo in pixels.
 */
export function faceProportions(landmarks) {
  const span = (i, j) => Math.hypot(landmarks[i * 3] - landmarks[j * 3], landmarks[i * 3 + 1] - landmarks[j * 3 + 1]);
  const width = span(234, 454) || 1;
  return {
    length: span(10, 152) / width,    // hairline to chin: long face or round one
    jaw: span(172, 397) / width,      // across the jaw: square or tapered
    cheek: span(123, 352) / width,    // across the cheeks
    forehead: span(10, 168) / width,  // hairline to the bridge of the nose
    chin: span(152, 13) / width,      // chin below the mouth
    eyes: span(133, 362) / width,     // how far apart the eyes are set
    nose: span(168, 2) / width,       // length of the nose
    mouth: span(61, 291) / width,     // width of the mouth
    brow: span(107, 336) / width      // gap between the brows
  };
}

// Weighted by how much each one decides whether a face looks like the right person.
const SHAPE_WEIGHTS = { length: 1, jaw: 0.9, cheek: 0.7, forehead: 0.6, chin: 0.6, eyes: 0.5, nose: 0.5, mouth: 0.4, brow: 0.3 };

/** How unlike each other two sets of proportions are. Smaller is closer. */
export function shapeDistance(a, b) {
  let sum = 0;
  for (const [key, weight] of Object.entries(SHAPE_WEIGHTS)) sum += Math.abs(a[key] - b[key]) * weight;
  return sum;
}

/**
 * What the hair around a head is doing, which is the one thing about someone's
 * appearance that a photo painted onto a face cannot carry: `length` runs from 0 for
 * hair cropped to the skull to 1 for hair well past the jaw on both sides, and `bald`
 * says the top of the head is bare.
 *
 * The hairline is found first, by walking up the forehead until the skin ends, and the
 * hair is then identified by its own colour taken from just above that - not by any
 * fixed threshold, which is what lets black hair against a dark doorway and fair hair
 * against a bright wall both read correctly. A reading that still matches the cheeks,
 * or that matches the corners of the picture, is thrown away rather than acted on:
 * getting this wrong shows far more than not answering does.
 */
function hairProfile(source, face) {
  const size = 512;
  const scale = Math.min(1, size / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale)), h = Math.max(1, Math.round(source.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  canvas.width = canvas.height = 0;

  const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h;
  const at = (x, y) => {
    const i = (Math.round(Math.min(h - 1, Math.max(0, y))) * w + Math.round(Math.min(w - 1, Math.max(0, x)))) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const median = (list) => [0, 1, 2].map((c) => list.map((v) => v[c]).sort((a, b) => a - b)[list.length >> 1]);
  const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const point = (i) => [face[i].x * w, face[i].y * h];

  const [cx, cy] = point(10), [chx, chy] = point(152);
  const [lx, ly] = point(234), [rx, ry] = point(454);
  const span = Math.hypot(lx - rx, ly - ry) || 1;
  // "Up" is away from the chin, so a tilted head is still read from the top down.
  let ux = cx - chx, uy = cy - chy;
  const n = Math.hypot(ux, uy) || 1;
  ux /= n; uy /= n;
  const ax = -uy, ay = ux; // across the face, at right angles to up

  const skinTone = median([151, 9, 108, 337, 50, 280, 101, 330].map((i) => at(...point(i))));
  const behind = median([[2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3]].map(([x, y]) => at(x, y)));
  const columns = [-0.22, 0, 0.22];
  const above = (k, t) => [cx + ux * span * k + ax * span * t, cy + uy * span * k + ay * span * t];

  // Walk up the forehead until the skin runs out. Where it runs out is the hairline -
  // the landmark at the top of the face is not it, and on a tall forehead it sits well
  // below the hair, which is what made a photo's own forehead read as its hair.
  const edges = [];
  let bare = 0, measured = 0;
  for (const t of columns) {
    let edge = null, whole = true;
    for (let k = 0.03; k <= 0.44; k += 0.025) {
      const [x, y] = above(k, t);
      if (!inside(x, y)) { whole = false; break; }
      if (apart(at(x, y), skinTone) > 44) { edge = k; break; }
    }
    if (!whole) continue; // the top of the head is outside the picture: nothing to go on
    measured += 1;
    if (edge === null) bare += 1;
    else edges.push(edge);
  }
  // Skin the whole way over the top of the head, on every line looked along: no hair.
  // Skin the whole way to the end of what was looked at: the head carries on past it.
  if (measured >= 2 && bare === measured) return { length: 0, bald: true };
  if (!edges.length) return { length: 0, bald: false };

  const edge = edges.sort((a, b) => a - b)[edges.length >> 1];
  const crown = [];
  for (const k of [0.05, 0.1, 0.16]) for (const t of columns) {
    const [x, y] = above(edge + k, t);
    if (inside(x, y)) crown.push(at(x, y));
  }
  if (crown.length < 5) return { length: 0, bald: false };
  const tone = median(crown);
  const roomBeyond = apart(tone, behind) < 45;
  // A bare head is skin carried on well past where any hairline would be, with nothing
  // but the room beyond it. Neither sign is enough alone: a tall forehead still ends in
  // hair, and hair the colour of the wall behind it is still hair.
  if (edge > 0.28 && roomBeyond) return { length: 0, bald: true };
  // Still the cheeks, or already the wall: either way this is not a reading of hair.
  if (roomBeyond || apart(tone, skinTone) < 32) return { length: 0, bald: false };

  // Down both sides of the head, from the ear to a little below the jaw. Going further
  // than that only samples the shoulders, and made long hair read as half as long.
  const mx = (lx + rx) / 2, my = (ly + ry) / 2;
  let hits = 0, total = 0;
  for (const side of [1, -1]) {
    for (let d = 0; d <= 0.95; d += 0.095) {
      const x = mx + ax * span * 0.62 * side - ux * span * d;
      const y = my + ay * span * 0.62 * side - uy * span * d;
      if (!inside(x, y)) continue;
      total += 1;
      if (apart(at(x, y), tone) < 46) hits += 1;
    }
  }
  return { length: total >= 6 ? hits / total : 0, bald: false };
}

export function validatePhoto(file) {
  if (!ACCEPTED_TYPES.includes(file.type)) throw new PhotoError("That file type isn't supported. Choose a JPG, PNG or WebP photo.");
  if (file.size > MAX_BYTES) throw new PhotoError("That photo is over 12 MB. Choose a smaller one.");
}

const faceWidth = (points, width) => {
  const xs = points.map((p) => p.x * width);
  return Math.max(...xs) - Math.min(...xs);
};

/** MediaPipe reports routine start-up info through console.error, which Next.js then flags as a problem. */
async function withoutInfoLogs(run) {
  const original = console.error;
  console.error = (...args) => { if (!String(args[0]).startsWith("INFO:")) original(...args); };
  try { return await run(); } finally { console.error = original; }
}

/**
 * Finds the face and crops a square around it.
 * Returns { canvas, landmarks } with landmarks as flat [x, y, z] in crop pixels.
 */
export async function detectAndCropFace(file) {
  validatePhoto(file);
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new PhotoError("That photo couldn't be opened. It may be damaged. Try another one.");
  }
  const source = document.createElement("canvas");
  try {
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    source.width = Math.round(bitmap.width * scale);
    source.height = Math.round(bitmap.height * scale);
    source.getContext("2d").drawImage(bitmap, 0, 0, source.width, source.height);
  } finally {
    bitmap.close();
  }

  let landmarker;
  try {
    landmarker = await getLandmarker();
  } catch {
    throw new PhotoError("The face detector didn't load. Check your connection and try again.");
  }

  const { width, height } = source;
  let faces = landmarker.detect(source).faceLandmarks ?? [];
  if (!faces.length) throw new PhotoError("No face found. Use a clear, well-lit photo of someone facing the camera.");
  // Several people in shot: use the largest face.
  faces = [...faces].sort((a, b) => faceWidth(b, width) - faceWidth(a, width));
  const face = faces[0];
  if (faceWidth(face, width) < 70) throw new PhotoError("The face is too small in that photo. Use a closer shot.");

  const xs = face.map((p) => p.x * width);
  const ys = face.map((p) => p.y * height);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const side = Math.max(maxX - minX, maxY - minY) * 1.5;
  const left = (minX + maxX) / 2 - side / 2;
  const top = (minY + maxY) / 2 - side / 2;

  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = CROP;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, left, top, side, side, 0, 0, CROP, CROP);
  // Read off the whole picture, not the crop: hair past the jaw is outside the crop.
  let hair = { length: 0, bald: false };
  try {
    hair = hairProfile(source, face);
  } catch (error) {
    console.error("Unable to read the hair", error); // a photo without it is still usable
  }
  source.width = source.height = 0;

  const k = CROP / side;
  const landmarks = new Float32Array(face.length * 3);
  face.forEach((p, i) => {
    landmarks[i * 3] = (p.x * width - left) * k;
    landmarks[i * 3 + 1] = (p.y * height - top) * k;
    landmarks[i * 3 + 2] = p.z * width * k;
  });
  return { canvas, landmarks, hair };
}
