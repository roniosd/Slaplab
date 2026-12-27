import * as THREE from "three";
import { bakeFace, medianColor, SKIN_POINTS, textureRGB } from "@/lib/faceBake";
import { fitFace } from "@/lib/faceFit";
import { EXPRESSION_KEYS } from "@/lib/reactions";

const BONES = { spine: "Bip01_Spine1", chest: "Bip01_Spine2", neck: "Bip01_Neck", head: "Bip01_Head", clavL: "Bip01_L_Clavicle", clavR: "Bip01_R_Clavicle", armL: "Bip01_L_UpperArm", armR: "Bip01_R_UpperArm" };

/*
 * Adds to the standard skin material: wet-looking eyes, a dark mouth interior, the
 * flush and hand print left on a slapped cheek, and the dent the hand makes while it
 * is actually touching the face.
 *
 *   redness  diffuse flush, one value per cheek. Blooms after the hit and fades slowly.
 *   print    the hand itself - four fingers and the heel of the palm. Sharp, then gone.
 *   soften   0 while the print is fresh, 1 as it spreads out and disappears.
 *   impact   only while the hand is against the cheek, to press the skin in.
 */
function skinShader(material, uniforms) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        attribute float eye; attribute float mouth;
        uniform vec3 cheekL, cheekR; uniform vec2 impact; uniform float markScale;
        varying vec3 vSkin; varying float vEye; varying float vMouth;
        float press(vec3 c){ vec3 d = (vSkin - c) / (vec3(.046, .055, .072) * markScale); return exp(-dot(d, d)); }`)
      // `transformed` here is still the rest pose in the mesh's own space: morphs and
      // skinning are applied by later chunks. That is the space the cheeks are given in.
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vSkin = transformed; vEye = eye; vMouth = mouth;
        float dent = (press(cheekL) * impact.x + press(cheekR) * impact.y) * (1. - eye);
        transformed -= normalize(normal) * dent * .0075 * markScale;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform vec3 cheekL, cheekR; uniform vec2 redness; uniform vec2 print; uniform vec2 soften;
        uniform float markScale;
        varying vec3 vSkin; varying float vEye; varying float vMouth;
        float cheekMark(vec3 c){ vec3 d = (vSkin - c) / (vec3(.044, .053, .070) * markScale); return exp(-dot(d, d)); }
        /* A right hand landing on the cheek: four finger bars angled with the swing,
           and the heel of the palm below them, mirrored by flip for the other cheek. */
        float handMark(vec3 c, float flip, float soft){
          vec3 d = (vSkin - c) / (vec3(.045, .056, .074) * markScale);
          float ct = .961, st = .276 * flip;
          vec2 r = vec2(d.x * ct + d.y * st, -d.x * st + d.y * ct);
          float w = 1. + soft * 1.9;
          float fingers = 0.;
          for (int i = 0; i < 4; i++) {
            vec2 f = vec2((r.x - (float(i) - 1.5) * .56) * 2.2, (r.y - .66) * .72) / w;
            fingers += exp(-dot(f, f));
          }
          vec2 pm = vec2(r.x * 1.05, (r.y + .42) * 1.2) / w;
          return clamp(fingers * .62 + exp(-dot(pm, pm) * 1.3) * .55, 0., 1.) * exp(-d.z * d.z);
        }`)
      .replace("#include <map_fragment>", `#include <map_fragment>
        float slapFlush = (cheekMark(cheekL) * redness.x + cheekMark(cheekR) * redness.y) * (1. - vEye);
        float slapPrint = (handMark(cheekL, 1., soften.x) * print.x + handMark(cheekR, -1., soften.y) * print.y) * (1. - vEye);
        diffuseColor.rgb *= mix(vec3(1.), vec3(.62, .40, .36), vMouth); // little light gets inside the mouth`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
        roughnessFactor = mix(mix(roughnessFactor, .12, vEye), 1., vMouth);
        // Struck skin swells and takes on a sheen.
        roughnessFactor *= 1. - .3 * clamp(slapPrint + slapFlush * .5, 0., 1.);`)
      // The mark is laid over the lit colour, not the diffuse one: this material's
      // lighting swallows a diffuse tint, and skin reddens on top of its shading anyway.
      .replace("#include <dithering_fragment>", `#include <dithering_fragment>
        // Struck skin floods with blood: it goes redder AND brighter. Scaling the lit
        // colour down only reads as shadow on darker skin, so the flush is added.
        gl_FragColor.rgb += vec3(.42, -.05, -.06) * clamp(slapFlush * 1.3, 0., 1.);
        gl_FragColor.rgb += vec3(.36, -.18, -.16) * clamp(slapPrint * 1.25, 0., 1.);
        gl_FragColor.rgb = clamp(gl_FragColor.rgb, 0., 1.);`);
  };
  material.customProgramCacheKey = () => "slaplab-skin";
}

/** Marks teeth, tongue and gums: points near the mouth with skin or lip directly in front of them. */
function insideMouth(bind, center) {
  const inside = new Float32Array(bind.length / 3);
  const nearby = [];
  for (let i = 0; i < bind.length; i += 3) {
    if (Math.abs(bind[i] - center.x) < 0.035 && Math.abs(bind[i + 1] - center.y) < 0.03) nearby.push(i);
  }
  for (const i of nearby) {
    const covered = nearby.some((j) => Math.hypot(bind[j] - bind[i], bind[j + 1] - bind[i + 1]) < 0.005 && bind[j + 2] > bind[i + 2] + 0.008);
    if (covered) inside[i / 3] = 1;
  }
  return inside;
}

/** Wraps a loaded GLB: finds bones and blend shapes, and owns the photo applied to it. */
export function createRig(scene, landmarks, triangles) {
  scene.updateMatrixWorld(true);
  const bones = {};
  for (const [key, name] of Object.entries(BONES)) {
    const bone = scene.getObjectByName(name);
    if (!bone) throw new Error(`Avatar is missing the bone ${name}`);
    const parent = bone.parent.getWorldQuaternion(new THREE.Quaternion());
    bones[key] = { bone, rest: bone.quaternion.clone(), parent, inverse: parent.clone().invert() };
  }

  const lm = Float32Array.from(landmarks);
  const at = (i) => new THREE.Vector3(lm[i * 3], lm[i * 3 + 1], lm[i * 3 + 2]);
  const redness = new THREE.Vector2();
  const print = new THREE.Vector2();
  const soften = new THREE.Vector2();
  const impact = new THREE.Vector2();
  const meshes = [], morphMeshes = [];
  let head = null, body = null, hairMesh = null;

  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.frustumCulled = false;
    const hair = /opacity/.test(o.material.name);
    o.castShadow = !hair;
    o.receiveShadow = !hair;
    const { geometry } = o;
    const source = geometry.attributes.position, normals = geometry.attributes.normal, n = source.count;
    const local = new Float32Array(n * 3), bind = new Float32Array(n * 3), bindNormal = new Float32Array(n * 3), eye = new Float32Array(n);
    const v = new THREE.Vector3();
    const eyeBones = ["Bip01_LEye", "Bip01_REye"].map((name) => o.skeleton.bones.findIndex((b) => b.name === name));
    const { skinIndex, skinWeight } = geometry.attributes;
    // In the bind pose every joint gives the same matrix, so one stands for all.
    const joint = skinIndex.getX(0);
    const toWorld = new THREE.Matrix4().multiplyMatrices(o.skeleton.bones[joint].matrixWorld, o.skeleton.boneInverses[joint]).multiply(o.bindMatrix);
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(toWorld);
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(source, i).toArray(local, i * 3);
      v.applyMatrix4(toWorld).toArray(bind, i * 3);
      v.fromBufferAttribute(normals, i).applyMatrix3(normalMatrix).normalize().toArray(bindNormal, i * 3);
      for (let c = 0; c < 4; c++) if (eyeBones.includes(skinIndex.getComponent(i, c)) && skinWeight.getComponent(i, c) > 0.5) eye[i] = 1;
    }
    geometry.setAttribute("position", new THREE.BufferAttribute(local.slice(), 3));
    geometry.setAttribute("bindPos", new THREE.BufferAttribute(bind, 3));
    geometry.setAttribute("bindNormal", new THREE.BufferAttribute(bindNormal, 3));
    geometry.setAttribute("eye", new THREE.BufferAttribute(eye, 1));
    const isHead = /_head/.test(o.material.name);
    if (isHead) geometry.setAttribute("mouth", new THREE.BufferAttribute(insideMouth(bind, at(13).lerp(at(14), 0.5)), 1));
    const entry = { mesh: o, geometry, local, bind, bindNormal, toLocal: toWorld.clone().invert(), map: o.material.map };
    meshes.push(entry);
    if (o.morphTargetDictionary && Object.keys(o.morphTargetDictionary).length) morphMeshes.push(o);
    if (isHead) head = entry;
    else if (hair) hairMesh = entry;
    else if (/_body/.test(o.material.name)) body = entry;

    o.material.envMapIntensity = 1;
    if (o.material.map) o.material.map.anisotropy = 8;
    if (hair) { o.material.alphaTest = 0.02; o.material.depthWrite = false; o.renderOrder = 2; o.material.roughness = 0.95; o.material.envMapIntensity = 0.5; }
  });
  if (!head) throw new Error("Avatar has no head mesh");

  // The mark lives in the head mesh's own space, which is the one space the shader can
  // always read correctly. The landmarks are measured in world space, so both the
  // cheek points and the size of the mark are converted into it here.
  const markScale = new THREE.Vector3(1, 0, 0).applyMatrix3(new THREE.Matrix3().setFromMatrix4(head.toLocal)).length();
  skinShader(head.mesh.material, {
    cheekL: { value: at(425).lerp(at(1), 0.3).applyMatrix4(head.toLocal) },
    cheekR: { value: at(205).lerp(at(1), 0.3).applyMatrix4(head.toLocal) },
    redness: { value: redness },
    print: { value: print },
    soften: { value: soften },
    impact: { value: impact },
    markScale: { value: markScale }
  });

  head.uvAt = (x, y) => {
    let best = Infinity, found = 0;
    for (let i = 0; i < head.bind.length / 3; i++) {
      if (head.bindNormal[i * 3 + 2] < 0.25 || head.bind[i * 3 + 2] < lm[234 * 3 + 2]) continue;
      const d = (head.bind[i * 3] - x) ** 2 + (head.bind[i * 3 + 1] - y) ** 2;
      if (d < best) { best = d; found = i; }
    }
    return [head.geometry.attributes.uv.getX(found), head.geometry.attributes.uv.getY(found)];
  };

  let baked = null, blinkScale = 1;
  const q = new THREE.Quaternion();
  const turn = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, "YXZ");

  let ownTone = null;

  const rig = {
    scene, redness, print, soften, impact,
    headHeight: at(4).y,
    cheek: at(425).lerp(at(352), 0.5),

    /** Rotates a bone in world axes, on top of its rest pose. */
    rotate(key, pitch, yaw, roll) {
      const { bone, rest, parent, inverse } = bones[key];
      turn.setFromEuler(e.set(pitch, yaw, roll));
      bone.quaternion.copy(q.copy(inverse).multiply(turn).multiply(parent)).multiply(rest);
    },

    setExpression(weights, blink) {
      for (const mesh of morphMeshes) {
        for (const [name, index] of Object.entries(mesh.morphTargetDictionary)) {
          let value = weights[name] ?? 0;
          if (name === "eyeBlinkLeft" || name === "eyeBlinkRight") value = Math.max(value, blink) * blinkScale;
          mesh.morphTargetInfluences[index] = value;
        }
      }
    },

    /** Reshapes the face to the photo's proportions and bakes the photo into the skin texture. */
    applyPhoto(photo, renderer, size) {
      const fit = fitFace(lm, photo.landmarks); // throws before anything changes
      const next = bakeFace({ renderer, landmarks: lm, triangles, photo, head, body, hair: hairMesh, size });
      rig.clearPhoto();
      baked = next;
      blinkScale = fit.blinkScale;
      const p = new THREE.Vector3(), offset = new THREE.Vector3();
      for (const { geometry, local, bind, toLocal } of meshes) {
        const { array } = geometry.attributes.position;
        const linear = new THREE.Matrix3().setFromMatrix4(toLocal);
        for (let i = 0; i < array.length; i += 3) {
          p.fromArray(bind, i);
          if (p.y < rig.headHeight - 0.16) continue; // leave the shoulders alone
          fit.offsetAt(p, offset).applyMatrix3(linear);
          array[i] = local[i] + offset.x; array[i + 1] = local[i + 1] + offset.y; array[i + 2] = local[i + 2] + offset.z;
        }
        geometry.attributes.position.needsUpdate = true;
      }
      head.mesh.material.map = baked.head;
      if (body && baked.body) body.mesh.material.map = baked.body;
      if (hairMesh) {
        hairMesh.mesh.visible = !baked.bald;
        if (baked.hair) hairMesh.mesh.material.map = baked.hair;
      }
    },

    /** The skin tone the avatar is wearing now, so the hand can be matched to it. */
    tone() {
      if (baked) return baked.tone;
      if (!ownTone && head.map?.image) {
        ownTone = medianColor(textureRGB(head.map.image), SKIN_POINTS.map((i) => head.uvAt(lm[i * 3], lm[i * 3 + 1])));
      }
      return ownTone;
    },

    clearPhoto() {
      if (!baked) return;
      baked.dispose();
      baked = null;
      blinkScale = 1;
      if (hairMesh) hairMesh.mesh.visible = true;
      for (const { mesh, geometry, local, map } of meshes) {
        geometry.attributes.position.array.set(local);
        geometry.attributes.position.needsUpdate = true;
        mesh.material.map = map;
      }
    },

    /** Frees GPU memory. three.js re-uploads if the same avatar is shown again. */
    dispose() {
      rig.clearPhoto();
      for (const { mesh, geometry } of meshes) {
        geometry.dispose();
        mesh.skeleton.dispose();
        for (const value of Object.values(mesh.material)) if (value?.isTexture) value.dispose();
        mesh.material.dispose();
      }
    }
  };
  rig.expression = Object.fromEntries(EXPRESSION_KEYS.map((k) => [k, 0]));
  return rig;
}

