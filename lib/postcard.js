/*
 * Lays out a saved picture: the frame exactly as it was on screen, with the slap
 * count and whatever the victim had to say about it drawn over the top.
 *
 * Everything is sized from the height of the frame, so a phone screenshot and a
 * desktop one come out looking like the same picture.
 */

// Bricolage has no Bengali glyphs, so the dialogue needs somewhere to fall back to.
const BENGALI = '"Noto Sans Bengali", "Nirmala UI", "Shonar Bangla", Vrinda, Kalpurush, sans-serif';
const PAPER = "#f6f1e7";
const PINE = "#0e2726";

/** The page's own font first, then something that can draw Bengali. */
function fontStack() {
  const local = typeof document === "undefined" ? ""
    : getComputedStyle(document.documentElement).getPropertyValue("--font-bricolage").trim();
  return [local, BENGALI, "system-ui", "sans-serif"].filter(Boolean).join(", ");
}

function roundRect(ctx, x, y, w, h, r) {
  if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); return; }
  const k = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + k, y);
  ctx.arcTo(x + w, y, x + w, y + h, k);
  ctx.arcTo(x + w, y + h, x, y + h, k);
  ctx.arcTo(x, y + h, x, y, k);
  ctx.arcTo(x, y, x + w, y, k);
  ctx.closePath();
}

/** Greedy word wrap. Bengali puts spaces between words, so this works for both. */
function wrap(ctx, text, maxWidth) {
  const lines = [];
  let line = "";
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > maxWidth) { lines.push(line); line = word; }
    else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Draws the frame with the count and the line over it and hands back a PNG.
 * `frame` is the blob the scene just rendered.
 */
export async function buildPostcard({ frame, slaps, line, credit }) {
  const picture = await createImageBitmap(frame);
  const width = picture.width, height = picture.height;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const font = fontStack();
  // Nothing is measured correctly until the face it will be drawn in has loaded.
  try { await document.fonts?.ready; } catch { /* the stack still falls back */ }

  try {
    ctx.drawImage(picture, 0, 0);
  } finally {
    picture.close?.();
  }

  const pad = Math.round(height * 0.055);

  // Darken top and bottom just enough for text to sit on.
  const top = ctx.createLinearGradient(0, 0, 0, height * 0.3);
  top.addColorStop(0, "rgba(14, 39, 38, .72)");
  top.addColorStop(1, "rgba(14, 39, 38, 0)");
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, width, height * 0.3);
  const bottom = ctx.createLinearGradient(0, height * 0.52, 0, height);
  bottom.addColorStop(0, "rgba(14, 39, 38, 0)");
  bottom.addColorStop(1, "rgba(14, 39, 38, .9)");
  ctx.fillStyle = bottom;
  ctx.fillRect(0, height * 0.52, width, height * 0.48);

  // The counter, laid out like the one on screen.
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = PAPER;
  const markSize = Math.round(height * 0.03);
  ctx.font = `700 ${markSize}px ${font}`;
  ctx.fillText("SlapLab", pad, pad + markSize);

  const countSize = Math.round(height * 0.15);
  ctx.font = `800 ${countSize}px ${font}`;
  const count = String(slaps);
  const countY = pad + markSize + Math.round(height * 0.135);
  ctx.fillText(count, pad, countY);
  const countWidth = ctx.measureText(count).width;
  const labelSize = Math.round(height * 0.04);
  ctx.font = `600 ${labelSize}px ${font}`;
  ctx.fillText(slaps === 1 ? "slap" : "slaps", pad + countWidth + height * 0.014, countY);

  // What the victim said, on a card near the bottom.
  if (line) {
    const size = Math.round(height * 0.046);
    ctx.font = `600 ${size}px ${font}`;
    const maxText = Math.min(width - pad * 2, Math.round(height * 1.15)) - size * 1.6;
    const lines = wrap(ctx, line, maxText);
    const lineHeight = Math.round(size * 1.42);
    const textWidth = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const cardW = Math.round(textWidth + size * 1.6);
    const cardH = Math.round(lines.length * lineHeight + size * 1.1);
    const cardX = Math.round((width - cardW) / 2);
    const cardY = Math.round(height - pad - cardH);

    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, .35)";
    ctx.shadowBlur = Math.round(height * 0.035);
    ctx.shadowOffsetY = Math.round(height * 0.008);
    ctx.fillStyle = PAPER;
    roundRect(ctx, cardX, cardY, cardW, cardH, Math.round(size * 0.9));
    ctx.fill();
    ctx.restore();

    // A tail, so it reads as something being said rather than a caption.
    const tail = Math.round(size * 0.62);
    ctx.fillStyle = PAPER;
    ctx.beginPath();
    ctx.moveTo(width / 2 - tail, cardY + 1);
    ctx.lineTo(width / 2 + tail * 0.35, cardY + 1);
    ctx.lineTo(width / 2 - tail * 0.5, cardY - tail * 1.25);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = PINE;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    lines.forEach((text, i) => {
      ctx.fillText(text, width / 2, cardY + size * 0.55 + lineHeight * (i + 0.5));
    });
    ctx.textAlign = "start";
  }

  // Who made it, small, in the corner.
  if (credit) {
    const size = Math.round(height * 0.022);
    ctx.font = `600 ${size}px ${font}`;
    ctx.fillStyle = "rgba(246, 241, 231, .62)";
    ctx.textAlign = "right";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(`${credit.name} · ${credit.site}`, width - pad * 0.7, pad * 0.7 + size);
    ctx.textAlign = "start";
  }

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  canvas.width = canvas.height = 0;
  return blob;
}
