// Handwriting recognition for answer characters: digits, '/', '-' and '.'.
// Digits and '/' go through a tiny MLP (see tools/train_recognizer.py);
// '-' and '.' are decided by shape rules because normalising their bounding
// box would make them look like other characters.
import { MODEL } from "./recognizer-model.js";

const SIZE = 20;

function decodeWeights(b64, scale, rows, cols) {
  const bin = atob(b64);
  const w = new Float32Array(rows * cols);
  for (let i = 0; i < w.length; i++) {
    let v = bin.charCodeAt(i);
    if (v > 127) v -= 256;
    w[i] = v * scale;
  }
  return w;
}

const W1 = decodeWeights(MODEL.w1, MODEL.s1, MODEL.input, MODEL.hidden);
const W2 = decodeWeights(MODEL.w2, MODEL.s2, MODEL.hidden, MODEL.classes.length);

function classify(pixels) {
  const hidden = new Float32Array(MODEL.hidden);
  for (let j = 0; j < MODEL.hidden; j++) {
    let s = MODEL.b1[j];
    for (let i = 0; i < MODEL.input; i++) {
      if (pixels[i] > 0.01) s += pixels[i] * W1[i * MODEL.hidden + j];
    }
    hidden[j] = s > 0 ? s : 0;
  }
  const logits = MODEL.classes.map((_, k) => {
    let s = MODEL.b2[k];
    for (let j = 0; j < MODEL.hidden; j++) s += hidden[j] * W2[j * MODEL.classes.length + k];
    return s;
  });
  const max = Math.max(...logits);
  const exps = logits.map((z) => Math.exp(z - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return MODEL.classes
    .map((char, k) => ({ char, prob: exps[k] / sum }))
    .sort((a, b) => b.prob - a.prob);
}

function bboxOf(points) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY };
}

// Group strokes into characters. Strokes of one character (e.g. the two
// strokes of 4) overlap horizontally; neighbouring characters normally don't.
export function groupStrokes(strokes) {
  const items = strokes
    .filter((s) => s.length > 0)
    .map((points) => ({ strokes: [points], bbox: bboxOf(points) }))
    .sort((a, b) => a.bbox.minX - b.bbox.minX);
  const groups = [];
  for (const item of items) {
    const prev = groups[groups.length - 1];
    if (prev) {
      const overlapX = Math.min(prev.bbox.maxX, item.bbox.maxX) - Math.max(prev.bbox.minX, item.bbox.minX);
      const narrower = Math.min(prev.bbox.w, item.bbox.w);
      const gapX = item.bbox.minX - prev.bbox.maxX;
      const refH = Math.max(prev.bbox.h, item.bbox.h);
      const sameChar =
        (narrower > 0 && overlapX > 0.35 * narrower) ||
        (gapX >= 0 && gapX < 0.1 * refH && overlapX > -0.1 * refH &&
          Math.min(prev.bbox.maxY, item.bbox.maxY) - Math.max(prev.bbox.minY, item.bbox.minY) > 0.3 * refH);
      if (sameChar) {
        prev.strokes.push(...item.strokes);
        prev.bbox = bboxOf(prev.strokes.flat());
        continue;
      }
    }
    groups.push(item);
  }
  return groups.sort((a, b) => (a.bbox.minX + a.bbox.maxX) - (b.bbox.minX + b.bbox.maxX));
}

function distToSegment(px, py, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - a.x) * dx + (py - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = a.x + t * dx, cy = a.y + t * dy;
  return Math.hypot(px - cx, py - cy);
}

// Rasterise one character group to 16x16, mirroring the training renderer:
// bounding box fitted into 14x14, centred, line width normalised.
export function rasterize(group, strokeWidth) {
  const { bbox } = group;
  const scale = (SIZE - 2) / Math.max(bbox.w, bbox.h, 1e-6);
  const ox = (SIZE - bbox.w * scale) / 2 - bbox.minX * scale;
  const oy = (SIZE - bbox.h * scale) / 2 - bbox.minY * scale;
  const half = Math.max(0.55, Math.min(1.15,
    (strokeWidth / Math.max(bbox.w, bbox.h, 1e-6)) * (SIZE - 2) / 2));
  const segments = [];
  for (const stroke of group.strokes) {
    const pts = stroke.map((p) => ({ x: p.x * scale + ox, y: p.y * scale + oy }));
    // thin out points so distance checks stay cheap
    const thin = [pts[0]];
    for (const p of pts.slice(1)) {
      const last = thin[thin.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y) > 0.35) thin.push(p);
    }
    if (thin.length === 1) thin.push(thin[0]);
    for (let i = 0; i < thin.length - 1; i++) segments.push([thin[i], thin[i + 1]]);
  }
  const pixels = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let d = Infinity;
      for (const [a, b] of segments) {
        const dd = distToSegment(x + 0.5, y + 0.5, a, b);
        if (dd < d) d = dd;
      }
      pixels[y * SIZE + x] = Math.max(0, Math.min(1, 1 - (d - half) / 0.8));
    }
  }
  return pixels;
}

// strokes: array of point arrays ({x, y} in canvas CSS pixels).
// Returns [{char, alternatives: [{char, prob}], bbox}]
export function recognize(strokes, strokeWidth = 6) {
  const groups = groupStrokes(strokes);
  if (groups.length === 0) return [];
  const refH = Math.max(...groups.map((g) => g.bbox.h));
  return groups.map((group) => {
    const { w, h } = group.bbox;
    if (groups.length > 1 && h < 0.32 * refH && w > 2.2 * h && w > 0.3 * refH) {
      return { char: "-", alternatives: [{ char: "-", prob: 1 }], bbox: group.bbox };
    }
    if (groups.length > 1 && h < 0.32 * refH && w < 0.32 * refH) {
      return { char: ".", alternatives: [{ char: ".", prob: 1 }], bbox: group.bbox };
    }
    const ranked = classify(rasterize(group, strokeWidth));
    return { char: ranked[0].char, alternatives: ranked.slice(0, 3), bbox: group.bbox };
  });
}
