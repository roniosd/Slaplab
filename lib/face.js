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
  source.width = source.height = 0;

  const k = CROP / side;
  const landmarks = new Float32Array(face.length * 3);
  face.forEach((p, i) => {
    landmarks[i * 3] = (p.x * width - left) * k;
    landmarks[i * 3 + 1] = (p.y * height - top) * k;
    landmarks[i * 3 + 2] = p.z * width * k;
  });
  return { canvas, landmarks };
}
