# SlapLab — Virtual Slap Game

A browser game built with Next.js (App Router, JavaScript), React Three Fiber, GSAP, Howler and MediaPipe. No backend, no paid services, no API keys.

## Run

```bash
npm install
npm run dev
```

Open http://localhost:3000. For production: `npm run build`, then `npm run start`.

## Controls

- Slap: the Slap button, Space, or click / tap a cheek. The side you click is the side that gets hit.
- S or the camera button saves the current frame as a PNG.
- Reset removes your photo and any marks.

## How it works

| File | Job |
| --- | --- |
| `components/Game.js` | Interface, input, sound and upload state |
| `components/AvatarScene.js` | Canvas, lighting, camera, WebGL and loading fallbacks |
| `components/Avatar.js` | Slap, recovery, reactions, blinking, idle movement |
| `components/SlapHand.js` | The swinging hand |
| `lib/avatarRig.js` | Bones, blend shapes, skin shader, applying and removing a photo |
| `lib/face.js` | File checks, MediaPipe detection, face crop |
| `lib/faceFit.js` | Moves the 3D face to the photo's proportions |
| `lib/faceBake.js` | Builds the skin texture from the photo in the avatar's UV layout |
| `lib/reactions.js` | Expression presets |

**Photo mapping.** MediaPipe finds the face points in the photo. The photo is warped triangle by triangle onto the same points measured on the avatar, then baked into the avatar's own texture with soft edges, hidden-surface checks and skin-tone matching for the neck and ears. The mesh is also reshaped toward the person's proportions. The skeleton and blend shapes stay the same, so every reaction still works.

**Best photos:** facing the camera, even light, no glasses, hair off the face. The avatar keeps its own hair, so pick a character with similar hair. A single photo has no side view, so the likeness is strongest from the front.

**Privacy.** Detection and baking run in the browser. The runtime and model are served from `public/mediapipe`, so no other host is contacted.

## Add a character

A new avatar needs the Rocketbox skeleton names and ARKit blend shape names, a thumbnail in `public/thumbs`, an entry in `lib/characters.js`, and its landmarks in `public/models/face-landmarks.json`.

## Licences

- Avatars and hand: Microsoft Rocketbox, MIT (`public/models/LICENSE-ROCKETBOX.md`)
- Face model and runtime: Google MediaPipe, Apache 2.0
- Sounds: original, CC0
- Font: Bricolage Grotesque, SIL Open Font License (`app/fonts/OFL.txt`)
