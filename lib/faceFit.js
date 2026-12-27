import * as THREE from "three";
import { PhotoError } from "@/lib/face";

export const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
export const EYES = [
  [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7],
  [263, 466, 388, 387, 386, 385, 384, 398, 362, 382, 381, 380, 374, 373, 390, 249]
];
const LIPS = [0, 11, 12, 13, 14, 15, 16, 17, 37, 38, 39, 40, 41, 42, 72, 73, 74, 80, 81, 82, 84, 85, 86, 87, 88, 89, 90, 91, 95, 96, 146, 178, 179, 180, 181, 183, 184, 185, 191, 267, 268, 269, 270, 271, 272, 302, 303, 304, 310, 311, 312, 314, 315, 316, 317, 318, 319, 320, 321, 324, 325, 375, 402, 403, 404, 405, 407, 408, 409, 415];
// Bony points that barely move with expression.
const STABLE = [10, 151, 9, 8, 168, 6, 197, 195, 5, 4, 33, 133, 263, 362, 127, 356, 234, 454, 93, 323, 116, 345, 21, 251, 54, 284, 103, 332, 67, 297, 48, 278];
const COUNT = 468;
const MAX_YAW = 0.6;
// How much of the photo's depth to believe. The detector reads depth from one
// still image, so it is right about the shape and only roughly right about the size.
const DEPTH = 0.78;

const at = (a, i) => new THREE.Vector3(a[i * 3], a[i * 3 + 1], a[i * 3 + 2]);

/** Best rotation + uniform scale + shift taking `from` onto `to` (Horn's quaternion method). */
function similarity(from, to) {
  const cf = new THREE.Vector3(), ct = new THREE.Vector3();
  from.forEach((p) => cf.add(p)); cf.divideScalar(from.length);
  to.forEach((p) => ct.add(p)); ct.divideScalar(to.length);
  const S = Array.from({ length: 3 }, () => [0, 0, 0]);
  let nf = 0, nt = 0;
  from.forEach((p, i) => {
    const a = p.clone().sub(cf).toArray(), b = to[i].clone().sub(ct).toArray();
    for (let r = 0; r < 3; r++) { nf += a[r] ** 2; nt += b[r] ** 2; for (let c = 0; c < 3; c++) S[r][c] += a[r] * b[c]; }
  });
  const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = S;
  const N = [
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, -xx - yy + zz]
  ];
  // Shifted power iteration: the wanted quaternion is the top eigenvector.
  const shift = Math.sqrt(N.flat().reduce((s, v) => s + v * v, 0));
  let q = [1, 0.01, 0.01, 0.01];
  for (let k = 0; k < 200; k++) {
    const n = N.map((row, r) => row.reduce((s, v, c) => s + v * q[c], shift * q[r]));
    const l = Math.hypot(...n);
    q = n.map((v) => v / l);
  }
  const rotation = new THREE.Quaternion(q[1], q[2], q[3], q[0]);
  const scale = Math.sqrt(nt / nf);
  return { rotation, apply: (p) => p.clone().sub(cf).applyQuaternion(rotation).multiplyScalar(scale).add(ct) };
}

/**
 * Works out how the avatar's face has to move to take on the photo's proportions.
 * Turning the photo's landmarks to face forward first means a slight head turn
 * in the picture isn't mistaken for a lopsided face.
 *
 * The displacement is carried by two fields rather than one. A broad field, built
 * from averaged clusters of landmarks, carries proportion: face length, jaw and
 * cheek width, forehead height, how far the chin sits forward. It is wide enough
 * that it is never damped, so a long face comes out long and a round one round.
 * A fine field then adds what is left over - the set of the eyes, the shape of the
 * nose, the width of the mouth - and fades out where there are no landmarks to
 * read it from. One field alone cannot do both: wide enough for proportion is too
 * wide for features, and narrow enough for features loses most of the proportion.
 */
export function fitFace(avatarLandmarks, photoLandmarks) {
  const avatar = [], photo = [];
  for (let i = 0; i < COUNT; i++) {
    avatar.push(at(avatarLandmarks, i));
    const p = at(photoLandmarks, i);
    photo.push(new THREE.Vector3(p.x, -p.y, -p.z));
  }
  const { rotation, apply } = similarity(STABLE.map((i) => photo[i]), STABLE.map((i) => avatar[i]));
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(rotation);
  if (Math.abs(Math.atan2(forward.x, forward.z)) > MAX_YAW) {
    throw new PhotoError("The face is turned too far to the side. Use a photo where they look at the camera.");
  }
  const fitted = photo.map(apply);

  // Everything below is measured against the width of this avatar's face, so the
  // same numbers hold whichever character is on screen.
  const width = avatar[234].distanceTo(avatar[454]);
  const limit = width * 0.42;

  const lips = new Set(LIPS);
  // An open mouth lowers the chin. Take that part out so the resting face stays closed.
  const gap = Math.max(0, fitted[13].y - fitted[14].y - (avatar[13].y - avatar[14].y));
  const anchors = [];
  for (let i = 0; i < COUNT; i++) {
    if (lips.has(i)) continue; // lips follow the corners, so a smile doesn't tear the closed mouth
    let dx = fitted[i].x - avatar[i].x;
    let dy = fitted[i].y - avatar[i].y;
    if (gap && avatar[i].y < avatar[14].y) dy += gap * 0.9;
    const flat = Math.hypot(dx, dy);
    const k = flat > limit ? limit / flat : 1;
    // A photo's depth is a weaker reading than its outline, so it moves the mesh less
    // and is held on a shorter rein. It is still what tells a flat face from a
    // strong chin or a prominent nose.
    const dz = THREE.MathUtils.clamp((fitted[i].z - avatar[i].z) * DEPTH, -limit * 0.5, limit * 0.5);
    anchors.push({ x: avatar[i].x, y: avatar[i].y, dx: dx * k, dy: dy * k, dz });
  }

  // The broad field: landmarks averaged into cells, so it reads proportion and not
  // the crowd of points around the eyes and mouth.
  const cell = width * 0.11;
  const cells = new Map();
  for (const a of anchors) {
    const key = `${Math.round(a.x / cell)},${Math.round(a.y / cell)}`;
    const c = cells.get(key) ?? { x: 0, y: 0, dx: 0, dy: 0, dz: 0, n: 0 };
    c.x += a.x; c.y += a.y; c.dx += a.dx; c.dy += a.dy; c.dz += a.dz; c.n += 1;
    cells.set(key, c);
  }
  const coarse = [...cells.values()].map((c) => ({ x: c.x / c.n, y: c.y / c.n, dx: c.dx / c.n, dy: c.dy / c.n, dz: c.dz / c.n }));

  const BROAD2 = 2 * (width * 0.26) ** 2;
  const broadAt = (x, y, out) => {
    let w = 0.03, dx = 0, dy = 0, dz = 0;
    for (const c of coarse) {
      const g = Math.exp(-((x - c.x) ** 2 + (y - c.y) ** 2) / BROAD2);
      w += g; dx += g * c.dx; dy += g * c.dy; dz += g * c.dz;
    }
    return out.set(dx / w, dy / w, dz / w);
  };

  // What the broad field missed at each landmark is what the fine field has to add.
  const scratch = new THREE.Vector3();
  const fine = anchors.map((a) => {
    broadAt(a.x, a.y, scratch);
    return { x: a.x, y: a.y, dx: a.dx - scratch.x, dy: a.dy - scratch.y, dz: a.dz - scratch.z };
  });
  const FINE2 = 2 * (width * 0.085) ** 2;
  const REACH = (width * 0.27) ** 2; // past this the fine kernel is under a thousandth

  // Where the face stops and the skull begins, read off the landmarks at the ears.
  // Anything behind that is hair and scalp, and has to stay where the model put it.
  // Measuring it here rather than from the head bone matters: the bone sits at the
  // base of the skull, and in these models it is not even in the same place on every
  // rig, so using it left the jaw and the outline of the face unable to move.
  const rim = Math.min(avatar[234].z, avatar[454].z, avatar[127].z, avatar[356].z);
  const fadeFrom = rim - width * 0.35, fadeTo = rim + width * 0.04;

  const eyeGap = (pts, top, bottom) => Math.max(0.001, pts[top].y - pts[bottom].y);
  const blinkScale = THREE.MathUtils.clamp(
    (eyeGap(fitted, 159, 145) + eyeGap(fitted, 386, 374)) / (eyeGap(avatar, 159, 145) + eyeGap(avatar, 386, 374)), 0.75, 1.3
  );

  /** Smooth displacement at a bind-pose point, fading out toward the back of the head. */
  const offsetAt = (p, out) => {
    broadAt(p.x, p.y, out);
    let w = 0.15, dx = 0, dy = 0, dz = 0;
    for (const a of fine) {
      const d2 = (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
      if (d2 > REACH) continue;
      const g = Math.exp(-d2 / FINE2);
      w += g; dx += g * a.dx; dy += g * a.dy; dz += g * a.dz;
    }
    out.x += dx / w; out.y += dy / w; out.z += dz / w;
    return out.multiplyScalar(THREE.MathUtils.smoothstep(p.z, fadeFrom, fadeTo));
  };
  return { offsetAt, blinkScale };
}
