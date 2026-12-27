import * as THREE from "three";

/*
 * hand.glb is one rigid mesh, so the fingers and wrist are bent here instead.
 * Each joint is a pivot, an axis and the band of the hand that turns around it;
 * a vertex gets a weight from where it sits along that band, and the joints are
 * applied in order from the wrist out, the way a skeleton would.
 *
 * Measurements are in the hand's own space, in metres:
 *   +Y runs along the fingers, -Z out of the palm, -X toward the thumb.
 *   fingertips  y = 0.106      knuckles  y = 0.016
 *   wrist       y = -0.065     thumb tip (-0.050, 0.010, -0.058)
 */
const KNUCKLE_Y = 0.016;

/** smoothstep, but it also works when the band runs downwards (a > b). */
const ramp = (a, b, x) => {
  const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

const JOINTS = [
  // The hand bends back and then snaps through at the wrist: most of a slap.
  { key: "wrist", pivot: [0, -0.062, -0.008], axis: [1, 0, 0], weight: (p) => ramp(-0.085, 0.015, p.y) },
  // Knuckles: the fingers as one, because the mesh has no gaps to bend between.
  { key: "knuckle", pivot: [0, KNUCKLE_Y, -0.018], axis: [1, 0, 0], weight: (p, thumb) => (1 - thumb) * ramp(0.004, 0.042, p.y) },
  // The rest of the finger, which trails behind the knuckles.
  { key: "tip", pivot: [0, 0.056, -0.024], axis: [1, 0, 0], weight: (p, thumb) => (1 - thumb) * ramp(0.044, 0.078, p.y) },
  // The thumb folds across the palm on its own axis.
  { key: "thumb", pivot: [-0.030, -0.016, -0.020], axis: [0.42, 0.5, -0.76], weight: (p, thumb) => thumb }
];

/**
 * How much of a vertex belongs to the thumb rather than the palm or the fingers:
 * it stands off the palm (-Z), sits on the thumb side (-X), and lives in a narrow
 * band of the hand. The band matters - without it the forearm, which is also wide
 * and off-centre, would swing with the thumb.
 */
const thumbShare = (p) =>
  ramp(-0.022, -0.040, p.z) * ramp(-0.026, -0.040, p.x) * ramp(-0.062, -0.040, p.y) * (1 - ramp(0.022, 0.042, p.y));

/**
 * Wraps the loaded hand mesh so it can be posed. Every angle is positive toward the
 * palm, so a positive `wrist` flexes and a negative one cocks the hand back.
 */
export function createHandRig(scene) {
  if (scene.userData.handRig) return scene.userData.handRig;

  const parts = [];
  scene.traverse((o) => {
    if (!o.isMesh) return;
    // Work in the hand's own space, so the measurements above are the numbers used.
    // Built from the local matrices up to `scene`, never matrixWorld, because by now
    // the scene is already a child of the swinging group.
    const matrix = new THREE.Matrix4();
    for (let node = o; node && node !== scene; node = node.parent) {
      node.updateMatrix();
      matrix.premultiply(node.matrix);
    }
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(matrix);
    const source = o.geometry.attributes.position, sourceNormal = o.geometry.attributes.normal;
    const n = source.count;
    const rest = new Float32Array(n * 3), restNormal = new Float32Array(n * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(source, i).applyMatrix4(matrix).toArray(rest, i * 3);
      v.fromBufferAttribute(sourceNormal, i).applyMatrix3(normalMatrix).normalize().toArray(restNormal, i * 3);
    }
    // The GLB stores both attributes quantised to 16 bits. Posing writes floats, so
    // swap in float copies and fold the node transform into them at the same time.
    o.geometry.setAttribute("position", new THREE.BufferAttribute(rest.slice(), 3));
    o.geometry.setAttribute("normal", new THREE.BufferAttribute(restNormal.slice(), 3));
    const position = o.geometry.attributes.position, normal = o.geometry.attributes.normal;
    o.position.set(0, 0, 0);
    o.quaternion.identity();
    o.scale.set(1, 1, 1);
    o.updateMatrix();

    const weights = JOINTS.map(() => new Float32Array(n));
    const point = new THREE.Vector3();
    let moving = new Uint32Array(n), count = 0;
    for (let i = 0; i < n; i++) {
      point.fromArray(rest, i * 3);
      const thumb = thumbShare(point);
      let any = false;
      JOINTS.forEach((joint, j) => {
        const w = joint.weight(point, thumb);
        weights[j][i] = w;
        if (w > 0.001) any = true;
      });
      if (any) moving[count++] = i;
    }
    moving = moving.slice(0, count);
    parts.push({ mesh: o, position, normal, rest, restNormal, weights, moving });
  });
  if (!parts.length) throw new Error("hand.glb has no mesh");

  const chain = JOINTS.map(() => ({ pivot: new THREE.Vector3(), axis: new THREE.Vector3(), angle: 0 }));
  const p = new THREE.Vector3(), nrm = new THREE.Vector3();
  const accumulated = new THREE.Matrix4();
  const step = new THREE.Matrix4();
  const shift = new THREE.Matrix4();

  const rig = {
    /**
     * Angles in radians, positive toward the palm. `spread` fans the fingers apart
     * and `press` bends them back, both at the moment the hand lands.
     */
    pose({ wrist = 0, knuckle = 0, tip = 0, thumb = 0, spread = 0, press = 0 } = {}) {
      const angles = { wrist: -wrist, knuckle: -knuckle, tip: -tip, thumb: -thumb };
      accumulated.identity();
      let live = false;
      JOINTS.forEach((joint, j) => {
        const angle = angles[joint.key] ?? 0;
        const slot = chain[j];
        slot.angle = angle;
        slot.pivot.fromArray(joint.pivot).applyMatrix4(accumulated);
        slot.axis.fromArray(joint.axis).normalize().transformDirection(accumulated);
        if (angle) live = true;
        step.makeRotationAxis(slot.axis, angle);
        shift.makeTranslation(slot.pivot.x, slot.pivot.y, slot.pivot.z);
        accumulated.premultiply(step.premultiply(shift).multiply(
          shift.makeTranslation(-slot.pivot.x, -slot.pivot.y, -slot.pivot.z)
        ));
      });
      if (!live && !spread && !press) return rig.rest();

      for (const part of parts) {
        const { rest, restNormal, weights, moving, position, normal } = part;
        const out = position.array, outNormal = normal.array;
        for (let k = 0; k < moving.length; k++) {
          const i = moving[k], i3 = i * 3;
          p.fromArray(rest, i3);
          nrm.fromArray(restNormal, i3);
          if (spread || press) {
            const along = THREE.MathUtils.clamp((p.y - KNUCKLE_Y) / 0.09, 0, 1);
            p.x *= 1 + spread * 0.16 * along;
            p.z += press * 0.006 * along;
          }
          for (let j = 0; j < chain.length; j++) {
            const w = weights[j][i];
            if (w < 0.001 || !chain[j].angle) continue;
            const turn = chain[j].angle * w;
            p.sub(chain[j].pivot).applyAxisAngle(chain[j].axis, turn).add(chain[j].pivot);
            nrm.applyAxisAngle(chain[j].axis, turn);
          }
          p.toArray(out, i3);
          nrm.toArray(outNormal, i3);
        }
        position.needsUpdate = true;
        normal.needsUpdate = true;
      }
      return rig;
    },

    /** Back to the modelled pose, with no deformation at all. */
    rest() {
      for (const { rest, restNormal, position, normal } of parts) {
        position.array.set(rest);
        normal.array.set(restNormal);
        position.needsUpdate = true;
        normal.needsUpdate = true;
      }
      return rig;
    },

    meshes: parts.map((part) => part.mesh)
  };

  scene.userData.handRig = rig;
  return rig;
}
