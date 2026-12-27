"use client";

import { Component, forwardRef, memo, Suspense, useImperativeHandle, useMemo, useRef } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Environment, Lightformer } from "@react-three/drei";
import * as THREE from "three";
import Avatar from "@/components/Avatar";

function hasWebGL() {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return Boolean(gl);
  } catch {
    return false;
  }
}
const SUPPORTED = typeof document !== "undefined" && hasWebGL();

const Notice = ({ children }) => (
  <div className="absolute inset-0 grid place-items-center p-8 text-center"><p className="max-w-sm text-lg leading-snug text-balance">{children}</p></div>
);

class LoadBoundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { console.error("SlapLab scene failed", error); this.props.onFail?.(); }
  render() {
    return this.state.failed ? <Notice>The 3D avatar didn&apos;t load. Check your connection, then refresh the page.</Notice> : this.props.children;
  }
}

const FOV = 20;

/** Frames head and shoulders for any aspect ratio and adds the impact shake. */
function CameraRig({ shake, focus }) {
  const { camera, size } = useThree();
  const calm = useMemo(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  useFrame(({ clock }, delta) => {
    const aspect = size.width / size.height;
    const height = Math.max(0.6, 0.37 / aspect);
    const distance = height / 2 / Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    // Leave room for the controls along the bottom.
    const lookY = focus.current - height * (aspect < 0.8 ? 0.13 : 0.1);
    shake.current *= Math.exp(-Math.min(delta, 0.05) * 11);
    const s = calm ? 0 : shake.current * 0.0075;
    const t = clock.elapsedTime;
    camera.position.set(Math.sin(t * 71) * s, lookY + Math.sin(t * 89 + 1) * s, distance);
    camera.lookAt(Math.sin(t * 71) * s * 0.6, lookY + Math.sin(t * 89 + 1) * s * 0.6, 0);
    camera.rotateZ(Math.sin(t * 63) * s * 0.7);
  });
  return null;
}

/** Studio backdrop, drawn once. Part of the scene so it shows up in saved pictures. */
function Backdrop() {
  const texture = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    const ctx = canvas.getContext("2d");
    const g = ctx.createRadialGradient(256, 210, 10, 256, 230, 400);
    g.addColorStop(0, "#6f9a94"); g.addColorStop(0.45, "#3f6b68"); g.addColorStop(1, "#173534");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 512);
    // A little grain hides banding in the gradient.
    const image = ctx.getImageData(0, 0, 512, 512);
    for (let i = 0; i < image.data.length; i += 4) {
      const n = (Math.random() - 0.5) * 5;
      image.data[i] += n; image.data[i + 1] += n; image.data[i + 2] += n;
    }
    ctx.putImageData(image, 0, 0);
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, []);
  return <primitive attach="background" object={texture} />;
}

const AvatarScene = forwardRef(function AvatarScene({ characterId, photo, onSwing, onContact, onVoice, onPhotoError, onReady }, ref) {
  const avatar = useRef(null);
  const state = useRef(null);
  const shake = useRef(0);
  const focus = useRef(1.63); // nose height of the avatar on screen

  useImperativeHandle(ref, () => ({
    slap: (side) => avatar.current?.slap(side),
    reset: () => avatar.current?.reset(),
    /** Holds a slapped expression for a picture, and lets it go again. */
    pose: () => avatar.current?.pose() ?? Promise.resolve(),
    relax: () => avatar.current?.relax(),
    /** Renders the current frame and hands back a PNG blob of exactly what's on screen. */
    capture: () => new Promise((resolve) => {
      const s = state.current;
      if (!s) return resolve(null);
      s.gl.render(s.scene, s.camera);
      s.gl.domElement.toBlob(resolve, "image/png");
    })
  }), []);

  return (
    <Canvas
      shadows="percentage"
      dpr={[1, 1.75]}
      gl={{ antialias: true, powerPreference: "high-performance", toneMapping: THREE.NeutralToneMapping, toneMappingExposure: 1.12 }}
      camera={{ fov: FOV, near: 0.1, far: 12 }}
      onCreated={(s) => { state.current = s; }}
    >
      <Backdrop />
      <CameraRig shake={shake} focus={focus} />
      <Environment resolution={128} frames={1} environmentIntensity={0.95}>
        <color attach="background" args={["#566466"]} />
        <Lightformer form="rect" intensity={3.2} color="#fff1e2" position={[-2.5, 1.5, 3.5]} scale={[4, 4, 1]} target={[0, 0, 0]} />
        <Lightformer form="rect" intensity={1.3} color="#dfeaf2" position={[4, 1, 2]} scale={[2, 4, 1]} target={[0, 0, 0]} />
        <Lightformer form="rect" intensity={2.2} color="#e8f4ff" position={[0, 3, -4]} scale={[5, 2, 1]} target={[0, 0, 0]} />
      </Environment>
      <directionalLight
        position={[-1.5, 2.2, 3.4]} intensity={1.7} color="#fff0e0" castShadow
        shadow-mapSize={[1024, 1024]} shadow-bias={-0.0004} shadow-normalBias={0.012} shadow-radius={5}
        shadow-camera-left={-0.6} shadow-camera-right={0.6} shadow-camera-top={2.2} shadow-camera-bottom={-0.2} shadow-camera-near={0.5} shadow-camera-far={8}
      />
      <directionalLight position={[1.6, 1.4, 3]} intensity={0.75} color="#e6eef5" />
      <directionalLight position={[1.4, 2.4, -2]} intensity={1.6} color="#eaf6ff" />
      <Suspense fallback={null}>
        <Avatar key={characterId} ref={avatar} id={characterId} photo={photo} onSwing={onSwing} onContact={onContact} onVoice={onVoice} onPhotoError={onPhotoError} onReady={onReady} shake={shake} focus={focus} />
      </Suspense>
    </Canvas>
  );
});

const SafeScene = forwardRef(function SafeScene(props, ref) {
  if (!SUPPORTED) return <Notice>This game needs WebGL 2, and this browser has it turned off. Turn on hardware acceleration in your browser settings, or open the page in an up-to-date Chrome, Edge, Firefox or Safari.</Notice>;
  return <LoadBoundary onFail={props.onReady}><AvatarScene ref={ref} {...props} /></LoadBoundary>;
});

// Memoised: the slap counter re-renders the page on every hit, the scene doesn't need to.
export default memo(SafeScene);
