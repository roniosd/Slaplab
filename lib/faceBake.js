import * as THREE from "three";
import { EYES, FACE_OVAL } from "@/lib/faceFit";

/*
 * Turns a photo into a texture for the avatar's own UV layout, on the GPU:
 *   1. align  - warp the photo triangle by triangle onto the avatar's face landmarks
 *   2. soften - blur a copy, so skin tone and fine detail can be blended separately
 *   3. depth  - record the frontmost surface, so hidden skin (eyelid folds, inner
 *               mouth, back of the head) never gets a smear of the photo
 *   4. bake   - draw the head mesh in UV space, sampling the aligned photo
 * Skin the photo can't reach (neck, ears, chest) is shifted to the person's skin tone.
 */
const ALIGN = 1024;
/** Landmarks on cheeks, forehead and nose: where a face is bare skin. */
export const SKIN_POINTS = [50, 280, 101, 330, 205, 425, 151, 9, 108, 337, 4, 195, 36, 266];
/** Each eye's iris: the centre first, then the four points around its rim. */
export const IRIS = [[468, 469, 470, 471, 472], [473, 474, 475, 476, 477]];

// Forehead between the hairline and the brows, where a fringe usually sits.
const FOREHEAD = [127, 162, 21, 54, 103, 67, 109, 10, 338, 297, 332, 284, 251, 389, 356, 383, 300, 293, 334, 296, 336, 9, 107, 66, 105, 63, 70, 156];

const quadVertex = "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }";
const blurFragment = `
  uniform sampler2D map; uniform vec2 dir; varying vec2 vUv;
  void main(){ vec4 s = vec4(0.); float w = 0.;
    for (int i = -8; i <= 8; i++) { float g = exp(-float(i*i) / 24.); s += texture2D(map, vUv + dir * float(i)) * g; w += g; }
    gl_FragColor = s / w; }`;
/*
 * Gives a texel a different colour while keeping the shading it already had:
 * `from` is the average colour it has now, `to` the one it should end up with.
 * Hair is why this is needed - a plain tint can only darken black hair, where
 * dividing by the average it had and multiplying by the one wanted makes it red
 * or blonde and still leaves every strand and highlight in place.
 */
const tint = `
  float lum(vec3 c){ return dot(c, vec3(.2126, .7152, .0722)); }
  vec3 toTone(vec3 c, vec3 from, vec3 to){ return to * clamp(lum(c) / max(lum(from), 1e-4), 0., 3.5); }`;
const recolor = `${tint}
  uniform vec3 skinFrom; uniform vec3 skinTo; uniform float tight;
  float skinLike(vec3 c){
    vec3 a = c / max(c.r + c.g + c.b, 1e-4), b = skinFrom / max(skinFrom.r + skinFrom.g + skinFrom.b, 1e-4);
    float l = lum(c) / max(lum(skinFrom), 1e-4);
    return (1. - smoothstep(.07 * tight, .17 * tight, distance(a, b))) * smoothstep(.10, .40, l); }
  vec3 toSkin(vec3 c, float amount){ return c * mix(vec3(1.), skinTo / max(skinFrom, vec3(1e-4)), skinLike(c) * amount); }`;

function target(size, options = {}) {
  return new THREE.WebGLRenderTarget(size, size, { depthBuffer: false, ...options });
}

/** Reads any image into a pixel buffer that `medianColor` can sample. */
export function textureRGB(image, size = 512) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, size, size);
  return { data: ctx.getImageData(0, 0, size, size).data, size };
}

/**
 * Median colour (linear) of small patches, which shrugs off hair, glare and glasses.
 * `lo` and `hi` keep only pixels inside a band of brightness: that is what tells the
 * iris from the white around it and from the pupil in the middle of it. Transparent
 * pixels are skipped, so a sheet of hair cards is read from the strands alone.
 * Null when the band and the mask between them leave nothing to average.
 */
export function medianColor({ data, size }, points, { radius = 4, step = 2, lo = 0, hi = 1 } = {}) {
  const samples = [];
  for (const [u, v] of points) {
    const cx = Math.round(u * size), cy = Math.round(v * size);
    for (let y = -radius; y <= radius; y += step) for (let x = -radius; x <= radius; x += step) {
      const i = (THREE.MathUtils.clamp(cy + y, 0, size - 1) * size + THREE.MathUtils.clamp(cx + x, 0, size - 1)) * 4;
      if (data[i + 3] < 128) continue;
      if (lo > 0 || hi < 1) {
        const l = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
        if (l < lo || l > hi) continue;
      }
      samples.push([data[i], data[i + 1], data[i + 2]]);
    }
  }
  if (!samples.length) return null;
  const mid = (c) => samples.map((s) => s[c]).sort((a, b) => a - b)[samples.length >> 1] / 255;
  return new THREE.Color().setRGB(mid(0), mid(1), mid(2), THREE.SRGBColorSpace);
}

/** The same, over a whole texture rather than a list of spots. */
export function medianOfTexture(image, options) {
  const buffer = textureRGB(image, 256);
  const points = [];
  for (let y = 2; y < 256; y += 4) for (let x = 2; x < 256; x += 4) points.push([x / 256, y / 256]);
  return medianColor(buffer, points, { radius: 0, step: 1, ...options });
}

/**
 * Hair is always black. Reading its colour off the photo was tried and dropped: the
 * band above a hairline is as often the wall behind someone, or their own forehead,
 * as it is their hair, and a wrong colour is far more noticeable than a right one is
 * worth. What the photo does decide is which model is used, and with it how long the
 * hair is and how it sits. A trace of warmth, because black hair in daylight is not
 * actually black, and the model's own highlights are kept on top of this.
 */
const BLACK_HAIR = new THREE.Color().setRGB(0.165, 0.148, 0.14, THREE.SRGBColorSpace);

/** The colour of the person's eyes, read from the iris itself rather than the whole eye. */
export function irisColor(photo) {
  const L = photo.landmarks, { width, height } = photo.canvas;
  const points = [];
  for (const [centre, ...rim] of IRIS) {
    for (const r of rim) {
      // Two thirds of the way out: clear of the pupil, well inside the rim of the iris.
      points.push([(L[centre * 3] + (L[r * 3] - L[centre * 3]) * 0.66) / width,
        (L[centre * 3 + 1] + (L[r * 3 + 1] - L[centre * 3 + 1]) * 0.66) / height]);
    }
  }
  return medianColor(textureRGB(photo.canvas), points, { radius: 2, step: 1 });
}

/** Where a model paints its own hair into its skin texture: the top of the skull. */
function scalpUvs(head, landmarks, span) {
  const top = landmarks[10 * 3 + 1] + span * 0.06;
  const { uv, eye } = head.geometry.attributes;
  const points = [];
  for (let i = 0; i < uv.count; i++) {
    if (eye.getX(i) > 0.5 || head.bind[i * 3 + 1] < top) continue;
    points.push([uv.getX(i), uv.getY(i)]);
  }
  return points;
}

/** The front of each eyeball, taken at the points the detector put on its iris. */
function irisUvs(head, landmarks) {
  const { uv, eye } = head.geometry.attributes;
  const points = [];
  for (const ids of IRIS) for (const id of ids) {
    let best = Infinity, found = -1;
    for (let i = 0; i < uv.count; i++) {
      if (eye.getX(i) < 0.5 || head.bindNormal[i * 3 + 2] < 0.3) continue;
      const d = (head.bind[i * 3] - landmarks[id * 3]) ** 2 + (head.bind[i * 3 + 1] - landmarks[id * 3 + 1]) ** 2;
      if (d < best) { best = d; found = i; }
    }
    if (found >= 0) points.push([uv.getX(found), uv.getY(found)]);
  }
  return points;
}

/** Linear luminance that only the top 2% of the picture exceeds. */
function highlight(image) {
  const { data } = textureRGB(image, 64);
  const values = [];
  for (let i = 0; i < data.length; i += 4) values.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
  values.sort((a, b) => a - b);
  return THREE.MathUtils.clamp(values[Math.floor(values.length * 0.98)] / 255, 0, 1) ** 2.2;
}

function maskTexture(avatar, box) {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  const point = (i) => [((avatar[i * 3] - box.x) / box.half * 0.5 + 0.5) * size, (0.5 - (avatar[i * 3 + 1] - box.y) / box.half * 0.5) * size];
  const polygon = (ids, grow, color) => {
    const pts = ids.map(point);
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    ctx.fillStyle = color;
    ctx.beginPath();
    pts.forEach(([x, y]) => ctx.lineTo(cx + (x - cx) * grow, cy + (y - cy) * grow));
    ctx.fill();
  };
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, size, size);
  polygon(FACE_OVAL, 0.96, "#f00");
  ctx.globalCompositeOperation = "lighter";
  EYES.forEach((eye) => polygon(eye, 1.0, "#0f0"));
  polygon(FOREHEAD, 1.0, "#00f");
  return new THREE.CanvasTexture(canvas);
}

export function bakeFace({ renderer, landmarks, triangles, photo, head, body, hair, size }) {
  const trash = [];
  const keep = (x) => { trash.push(x); return x; };
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = keep(new THREE.PlaneGeometry(2, 2));
  const saved = { target: renderer.getRenderTarget(), autoClear: renderer.autoClear, tone: renderer.toneMapping, color: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha() };
  renderer.autoClear = false;
  renderer.toneMapping = THREE.NoToneMapping;

  const draw = (geometry, material, into, clear = true) => {
    const mesh = new THREE.Mesh(geometry, keep(material));
    mesh.frustumCulled = false;
    const scene = new THREE.Scene();
    scene.add(mesh);
    renderer.setRenderTarget(into);
    if (clear) { renderer.setClearColor(0x000000, 0); renderer.clear(); }
    renderer.render(scene, camera);
  };
  /** Draws a mesh in UV space, first nudged a pixel each way so island edges bleed outward and seams don't show. */
  const drawUv = (geometry, make, into) => {
    const px = 2 / into.width;
    for (const [x, y] of [[2, 0], [-2, 0], [0, 2], [0, -2], [1, 1], [-1, 1], [1, -1], [-1, -1], [0, 0]]) draw(geometry, make(new THREE.Vector2(x * px, y * px)), into, false);
  };
  const shader = (vertexShader, fragmentShader, uniforms, extra) =>
    new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms: Object.fromEntries(Object.entries(uniforms).map(([k, value]) => [k, { value }])), depthTest: false, depthWrite: false, side: THREE.DoubleSide, ...extra });
  const blur = (texture, px, passes, radius) => {
    const a = keep(target(px, { type: THREE.HalfFloatType })), b = keep(target(px, { type: THREE.HalfFloatType }));
    let input = texture;
    for (let i = 0; i < passes; i++) {
      draw(quad, shader(quadVertex, blurFragment, { map: input, dir: new THREE.Vector2(radius / px, 0) }), a);
      draw(quad, shader(quadVertex, blurFragment, { map: a.texture, dir: new THREE.Vector2(0, radius / px) }), b);
      input = b.texture;
    }
    return b.texture;
  };

  try {
    let minX = 9, maxX = -9, minY = 9, maxY = -9;
    for (const i of FACE_OVAL) {
      minX = Math.min(minX, landmarks[i * 3]); maxX = Math.max(maxX, landmarks[i * 3]);
      minY = Math.min(minY, landmarks[i * 3 + 1]); maxY = Math.max(maxY, landmarks[i * 3 + 1]);
    }
    const box = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, half: Math.max(maxX - minX, maxY - minY) * 0.56 };
    const boxUniform = new THREE.Vector3(box.x, box.y, box.half);

    // 1. align
    const pos = new Float32Array(468 * 3), uv = new Float32Array(468 * 2);
    for (let i = 0; i < 468; i++) {
      pos[i * 3] = (landmarks[i * 3] - box.x) / box.half;
      pos[i * 3 + 1] = (landmarks[i * 3 + 1] - box.y) / box.half;
      uv[i * 2] = photo.landmarks[i * 3] / photo.canvas.width;
      uv[i * 2 + 1] = 1 - photo.landmarks[i * 3 + 1] / photo.canvas.height;
    }
    const warp = keep(new THREE.BufferGeometry());
    warp.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    warp.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    warp.setIndex(triangles);
    const photoMap = keep(new THREE.CanvasTexture(photo.canvas));
    photoMap.colorSpace = THREE.SRGBColorSpace;
    photoMap.anisotropy = 4;
    const aligned = keep(target(ALIGN, { type: THREE.HalfFloatType }));
    draw(warp, shader(quadVertex, "uniform sampler2D map; varying vec2 vUv; void main(){ gl_FragColor = vec4(texture2D(map, vUv).rgb, 1.); }", { map: photoMap }), aligned);

    // 2. soften
    const low = blur(aligned.texture, 128, 2, 1.4);
    const maskMap = keep(maskTexture(landmarks, box));
    const edge = blur(maskMap, 256, 2, 1.5);
    const eyes = blur(maskMap, 512, 1, 0.55);

    // 3. depth of the frontmost surface
    const geometry = head.geometry;
    const depth = keep(target(ALIGN, { type: THREE.HalfFloatType, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }));
    draw(geometry, shader(
      "attribute vec3 bindPos; uniform vec3 box; varying float vZ; void main(){ vZ = bindPos.z; gl_Position = vec4((bindPos.xy - box.xy) / box.z, -bindPos.z * 2., 1.); }",
      "varying float vZ; void main(){ gl_FragColor = vec4(vZ, 0., 0., 1.); }", { box: boxUniform }, { depthTest: true, depthWrite: true }), depth);

    // skin tones on both sides
    const skinTo = medianColor(textureRGB(photo.canvas), SKIN_POINTS.map((i) => [uv[i * 2], 1 - uv[i * 2 + 1]]));
    const skinFrom = medianColor(textureRGB(head.map.image), SKIN_POINTS.map((i) => head.uvAt(landmarks[i * 3], landmarks[i * 3 + 1])));

    // Hair and eyes, neither of which the photo can simply be painted over: the hair is
    // somewhere the photo does not reach, and the iris is deliberately masked out of the
    // paint so the eyes stay wet and lit. Both are dyed instead - the eyes to the colour
    // read off the photo's own iris, the hair to black whatever the photo shows.
    const headPixels = textureRGB(head.map.image);
    const span = Math.hypot(landmarks[234 * 3] - landmarks[454 * 3], landmarks[234 * 3 + 1] - landmarks[454 * 3 + 1]) || 1;
    const hairFrom = medianColor(headPixels, scalpUvs(head, landmarks, span), { lo: 0.02 });
    const irisTo = irisColor(photo);
    const irisFrom = irisTo && medianColor(headPixels, irisUvs(head, landmarks), { radius: 2, step: 1, lo: 0.1, hi: 0.62 });
    const borrow = new THREE.Vector2(hairFrom ? 1 : 0, irisFrom ? 0.85 : 0);
    // Brighten a photo only when even its brightest parts are dark, so that deep skin
    // tones in a normal photo are left exactly as they are.
    const brightest = highlight(photo.canvas);
    const l = 0.2126 * skinTo.r + 0.7152 * skinTo.g + 0.0722 * skinTo.b;
    const gain = brightest < 0.16 ? Math.min(6, 0.45 / Math.max(brightest, 0.01)) : Math.min(1, 0.5 / Math.max(l, 1e-4));

    // A fringe in the photo would end up painted on bare skin, so find it and leave it out.
    const bare = keep(target(256, { type: THREE.HalfFloatType }));
    draw(quad, shader(quadVertex, `uniform sampler2D map; uniform vec3 skin; varying vec2 vUv;
      void main(){ vec3 c = texture2D(map, vUv).rgb; vec3 w = vec3(.2126, .7152, .0722);
        float l = dot(c, w) / max(dot(skin, w), 1e-4);
        float d = distance(c / max(c.r + c.g + c.b, 1e-4), skin / max(skin.r + skin.g + skin.b, 1e-4));
        gl_FragColor = vec4(smoothstep(.42, .72, l) * (1. - smoothstep(.055, .11, d)), 0., 0., 1.); }`, { map: aligned.texture, skin: skinTo.clone() }), bare);
    const bareSoft = blur(bare.texture, 256, 2, 0.8);

    skinTo.multiplyScalar(gain);
    irisTo?.multiplyScalar(gain);
    // A bare scalp takes the skin tone, with most of the painted hair's shading flattened
    // out of it so it reads as skin and not as a shadow. Hair takes black. Either way the
    // colour the model was built with stops showing through.
    const bald = Boolean(photo.hair?.bald);
    // A shaved head is a shade darker than the face, not lighter: the stubble is still there.
    const hairTo = bald ? skinTo.clone().multiplyScalar(0.82) : BLACK_HAIR.clone();
    const skin = { skinFrom, skinTo };
    // Where the skull stops being a face and starts being hair, in the model's own
    // bind pose. Read off the landmarks, so it holds for any model with the same rig.
    const chinY = landmarks[152 * 3 + 1];
    const rimZ = Math.min(landmarks[234 * 3 + 2], landmarks[454 * 3 + 2], landmarks[127 * 3 + 2], landmarks[356 * 3 + 2]);
    const dye = {
      hairFrom: hairFrom ?? skinFrom, hairTo: hairTo ?? skinTo,
      irisFrom: irisFrom ?? skinFrom, irisTo: irisTo ?? skinTo,
      // A hairline is not level: it sits above the brow in the middle and comes down
      // past the temples at the sides, so where the scalp starts is read at both and
      // sloped between them. Taking the middle alone left the sides of the head the
      // colour the model came with.
      hairLine: new THREE.Vector4(landmarks[10 * 3 + 1],
        (landmarks[21 * 3 + 1] + landmarks[251 * 3 + 1]) / 2, landmarks[10 * 3], span * 0.5),
      hairShade: bald ? 0.4 : 1,
      scalp: new THREE.Vector4(-span * 0.03, span * 0.07, rimZ - span * 0.02, rimZ + span * 0.1),
      nape: new THREE.Vector2(chinY - span * 0.12, chinY + span * 0.04),
      borrow
    };

    // 4. bake
    const output = (px) => {
      const t = target(px, { colorSpace: THREE.SRGBColorSpace, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
      t.texture.anisotropy = 8;
      return t;
    };
    const headOut = output(size);
    const flat = `${recolor} uniform sampler2D map; uniform float amount; varying vec2 vUv; void main(){ gl_FragColor = vec4(toSkin(texture2D(map, vUv).rgb, amount), 1.);
#include <colorspace_fragment>
    }`;
    // Avatar textures load with flipY off, so a full-screen copy keeps the same orientation.
    draw(quad, shader(quadVertex, flat, { map: head.map, amount: 1, tight: 1, ...skin }), headOut);
    drawUv(geometry, (nudge) => shader(`
      uniform vec2 nudge; attribute vec3 bindPos; attribute vec3 bindNormal; attribute float eye;
      varying vec2 vUv; varying vec3 vPos; varying vec3 vN; varying float vEye;
      void main(){ vUv = uv; vPos = bindPos; vN = bindNormal; vEye = eye; gl_Position = vec4(uv * 2. - 1. + nudge, 0., 1.); }`, `
      ${recolor}
      uniform sampler2D map, photoMap, lowMap, edgeMap, eyeMap, depthMap, bareMap; uniform vec3 box; uniform float gain;
      uniform vec3 hairFrom, hairTo, irisFrom, irisTo; uniform float hairShade;
      uniform vec4 hairLine; // x: the hairline over the brow, y: at the temple, z: the middle of the face, w: half its width
      uniform vec4 scalp; // xy: the fade across the hairline, zw: from the face round to the back of the head
      uniform vec2 nape;  // how far down the back of the head still counts as hair
      uniform vec2 borrow; // how much of the photo's hair colour, and of its eye colour, to take
      varying vec2 vUv; varying vec3 vPos; varying vec3 vN; varying float vEye;
      void main(){
        vec3 raw = texture2D(map, vUv).rgb;
        vec3 base = toSkin(raw, 1. - vEye);
        // Hair this model painted into its own skin texture, dyed to the photo. Skin-coloured
        // texels are left alone, so a high forehead or a bald crown stays skin.
        float toSide = clamp(abs(vPos.x - hairLine.z) / max(hairLine.w, 1e-4), 0., 1.);
        float startsAt = mix(hairLine.x, hairLine.y, toSide);
        float onScalp = clamp(max(smoothstep(startsAt + scalp.x, startsAt + scalp.y, vPos.y),
          (1. - smoothstep(scalp.z, scalp.w, vPos.z)) * smoothstep(nape.x, nape.y, vPos.y)), 0., 1.);
        vec3 dyed = mix(hairTo, toTone(raw, hairFrom, hairTo), hairShade);
        base = mix(base, dyed, borrow.x * onScalp * (1. - skinLike(raw)) * (1. - vEye));
        // The iris, which the photo is never allowed to paint over: neither the white
        // around it nor the pupil in the middle of it changes colour.
        float l = lum(raw);
        float iris = smoothstep(.004, .015, l) * (1. - smoothstep(.22, .45, l));
        base = mix(base, toTone(raw, irisFrom, irisTo), borrow.y * vEye * iris);
        vec2 p = (vPos.xy - box.xy) / box.z * .5 + .5;
        vec4 shot = texture2D(photoMap, p);
        vec4 soft = texture2D(lowMap, p);
        float edge = texture2D(edgeMap, p).r;
        float front = step(texture2D(depthMap, p).r - .007, vPos.z);
        float facing = smoothstep(.10, .42, normalize(vN).z);
        float inside = step(0., p.x) * step(p.x, 1.) * step(0., p.y) * step(p.y, 1.);
        float m = smoothstep(.12, .72, edge) * facing * front * inside * shot.a * (1. - vEye) * (1. - smoothstep(.45, .85, texture2D(eyeMap, p).g));
        m *= mix(1., smoothstep(.55, .92, texture2D(bareMap, p).r), texture2D(edgeMap, p).b);
        vec3 lowSkin = soft.rgb / max(soft.a, 1e-3) * gain;
        vec3 level = clamp(skinTo / max(lowSkin, vec3(1e-3)), .55, 1.9);
        // Near the rim the photo keeps its detail but takes the surrounding skin tone.
        float rim = 1. - smoothstep(.45, .98, edge);
        vec3 face = shot.rgb * gain * mix(vec3(1.), level, max(rim, .22));
        gl_FragColor = vec4(mix(base, face, m), 1.);
        #include <colorspace_fragment>
      }`, { nudge, map: head.map, photoMap: aligned.texture, lowMap: low, edgeMap: edge, eyeMap: eyes, bareMap: bareSoft, depthMap: depth.texture, box: boxUniform, gain, tight: 1, ...skin, ...dye }), headOut);

    let bodyOut = null;
    if (body?.map) {
      const px = body.map.image.width;
      bodyOut = output(px);
      draw(quad, shader(quadVertex, flat, { map: body.map, amount: 0, tight: 1, ...skin }), bodyOut);
      drawUv(body.geometry, (nudge) => shader(
        "uniform vec2 nudge; attribute vec3 bindPos; varying vec2 vUv; varying vec3 vPos; void main(){ vUv = uv; vPos = bindPos; gl_Position = vec4(uv * 2. - 1. + nudge, 0., 1.); }",
        `${recolor} uniform sampler2D map; varying vec2 vUv; varying vec3 vPos;
         void main(){ gl_FragColor = vec4(toSkin(texture2D(map, vUv).rgb, 1.), 1.);
#include <colorspace_fragment>
         }`, { nudge, map: body.map, tight: 0.75, ...skin }), bodyOut);
    }
    // Hair the model carries as its own sheet of cards is dyed whole: all of it is hair,
    // so there is nothing to mask and the strands keep every highlight they had.
    let hairOut = null;
    if (hair?.map && !bald) {
      const from = medianOfTexture(hair.map.image, { lo: 0.02 });
      if (from) {
        hairOut = output(hair.map.image.width);
        draw(quad, shader(quadVertex, `${tint}
          uniform sampler2D map; uniform vec3 hairFrom, hairTo; uniform float amount; varying vec2 vUv;
          void main(){ vec4 c = texture2D(map, vUv);
            gl_FragColor = vec4(mix(c.rgb, toTone(c.rgb, hairFrom, hairTo), amount), c.a);
            #include <colorspace_fragment>
          }`, { map: hair.map, hairFrom: from, hairTo, amount: borrow.x }), hairOut);
      }
    }

    return {
      head: headOut.texture,
      body: bodyOut?.texture ?? null,
      hair: hairOut?.texture ?? null,
      // Hair the model carries as geometry cannot be dyed away, so a bare head hides it.
      bald,
      // What the baked skin ends up looking like, for anything else that has to match it.
      tone: skinTo.clone(),
      dispose() { headOut.dispose(); bodyOut?.dispose(); hairOut?.dispose(); }
    };
  } finally {
    trash.forEach((x) => x.dispose());
    renderer.setRenderTarget(saved.target);
    renderer.setClearColor(saved.color, saved.alpha);
    renderer.autoClear = saved.autoClear;
    renderer.toneMapping = saved.tone;
  }
}
