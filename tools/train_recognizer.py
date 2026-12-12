#!/usr/bin/env python3
"""Train a tiny digit/'/' recognizer from synthetic stroke templates.

Output: ../recognizer-model.js with int8-quantized MLP weights (16x16 -> 72 -> 11).
No external dataset: templates below are hand-defined stroke paths, rendered
with random affine transforms, point jitter and stroke widths.
"""
import base64
import json
import math
import os

import numpy as np

rng = np.random.default_rng(20261212)

# Stroke templates in a 0..1 box (x right, y down). Each variant is a list of strokes.
def arc(cx, cy, rx, ry, a0, a1, n=24):
    return [(cx + rx * math.cos(math.radians(a0 + (a1 - a0) * i / (n - 1))),
             cy + ry * math.sin(math.radians(a0 + (a1 - a0) * i / (n - 1)))) for i in range(n)]

TEMPLATES = {
    "0": [
        [arc(0.5, 0.5, 0.34, 0.48, -90, 270)],
        [arc(0.5, 0.5, 0.27, 0.48, -80, 280)],
        [arc(0.5, 0.5, 0.38, 0.46, -90, 270)],
    ],
    "1": [
        [[(0.5, 0.05), (0.5, 0.95)]],
        [[(0.32, 0.22), (0.55, 0.05), (0.55, 0.95)]],
        [[(0.3, 0.25), (0.52, 0.05), (0.52, 0.95)], [(0.3, 0.95), (0.74, 0.95)]],
        [[(0.42, 0.08), (0.58, 0.92)]],
    ],
    "2": [
        [arc(0.5, 0.3, 0.32, 0.27, 180, 380) + [(0.2, 0.92), (0.82, 0.92)]],
        [arc(0.52, 0.28, 0.3, 0.25, 170, 360) + [(0.25, 0.9), (0.8, 0.9)]],
        [[(0.22, 0.3), (0.35, 0.1), (0.62, 0.06), (0.8, 0.22), (0.72, 0.45), (0.2, 0.92), (0.82, 0.92)]],
    ],
    "3": [
        [arc(0.48, 0.26, 0.3, 0.23, 150, 420) + arc(0.48, 0.72, 0.33, 0.25, -60, 210)[1:]],
        [[(0.24, 0.12), (0.68, 0.08), (0.5, 0.42), (0.68, 0.5), (0.76, 0.72), (0.58, 0.93), (0.24, 0.9)]],
        [arc(0.5, 0.25, 0.28, 0.22, 140, 400) + arc(0.5, 0.73, 0.31, 0.24, -70, 200)[1:]],
    ],
    "4": [
        [[(0.62, 0.95), (0.62, 0.05), (0.14, 0.68)], [(0.06, 0.68), (0.88, 0.68)]],
        [[(0.66, 0.95), (0.66, 0.08), (0.18, 0.66), (0.9, 0.66)]],
        [[(0.6, 0.95), (0.6, 0.05)], [(0.6, 0.12), (0.16, 0.64)], [(0.08, 0.64), (0.88, 0.64)]],
        [[(0.68, 0.95), (0.68, 0.05), (0.2, 0.7)], [(0.12, 0.7), (0.9, 0.7)]],
    ],
    "5": [
        [[(0.78, 0.07), (0.3, 0.07), (0.28, 0.42)] + arc(0.5, 0.68, 0.3, 0.27, -110, 190)[1:]],
        [[(0.8, 0.08), (0.32, 0.08), (0.3, 0.45), (0.62, 0.42), (0.8, 0.62), (0.7, 0.88), (0.4, 0.95), (0.2, 0.85)]],
        [[(0.75, 0.05), (0.28, 0.1), (0.26, 0.4)] + arc(0.52, 0.7, 0.29, 0.26, -100, 200)[1:]],
    ],
    "6": [
        [arc(0.52, 0.68, 0.31, 0.28, 0, 360)],
        [[(0.72, 0.08), (0.42, 0.3), (0.24, 0.62)] + arc(0.5, 0.7, 0.3, 0.26, 180, 540)[1:]],
        [[(0.68, 0.1), (0.36, 0.38), (0.22, 0.7), (0.34, 0.92), (0.64, 0.94), (0.8, 0.74), (0.68, 0.5), (0.4, 0.46), (0.24, 0.66)]],
    ],
    "7": [
        [[(0.16, 0.08), (0.84, 0.08), (0.42, 0.95)]],
        [[(0.18, 0.1), (0.82, 0.1), (0.55, 0.95)]],
        [[(0.16, 0.08), (0.84, 0.08), (0.45, 0.95)], [(0.34, 0.52), (0.66, 0.52)]],
        [[(0.2, 0.12), (0.8, 0.06), (0.38, 0.92)]],
    ],
    "8": [
        [arc(0.5, 0.27, 0.26, 0.24, -90, 270) + arc(0.5, 0.72, 0.32, 0.26, -90, 270)[1:]],
        [[(0.5, 0.06), (0.76, 0.2), (0.62, 0.48), (0.82, 0.72), (0.62, 0.95), (0.34, 0.94), (0.18, 0.7), (0.38, 0.48), (0.24, 0.2), (0.5, 0.06)]],
        [arc(0.5, 0.28, 0.3, 0.25, -90, 270), arc(0.5, 0.73, 0.34, 0.25, -90, 270)],
    ],
    "9": [
        [arc(0.48, 0.32, 0.31, 0.28, 0, 360)],
        [arc(0.5, 0.3, 0.3, 0.27, 0, 360) + [(0.78, 0.55), (0.62, 0.95)]],
        [[(0.8, 0.32), (0.66, 0.08), (0.36, 0.06), (0.2, 0.3), (0.34, 0.54), (0.64, 0.52), (0.8, 0.34), (0.72, 0.72), (0.44, 0.95)]],
        [arc(0.5, 0.32, 0.32, 0.28, -20, 340) + [(0.8, 0.6), (0.55, 0.95)]],
    ],
    "/": [
        [[(0.78, 0.04), (0.22, 0.96)]],
        [[(0.7, 0.06), (0.3, 0.94)]],
        [[(0.85, 0.1), (0.18, 0.9)]],
    ],
}
# '6' first variant and '9' first variant are plain circles; replace with tailed versions
TEMPLATES["6"][0] = [[(0.7, 0.06), (0.4, 0.28), (0.22, 0.6)] + arc(0.5, 0.7, 0.3, 0.27, 170, 530)[1:]]
TEMPLATES["9"][0] = [arc(0.5, 0.3, 0.31, 0.27, 0, 360) + [(0.8, 0.5), (0.66, 0.94)]]

CLASSES = list("0123456789/")
SIZE = 16


_GRID = np.stack(np.meshgrid(np.arange(SIZE) + 0.5, np.arange(SIZE) + 0.5), -1).reshape(-1, 2)


def render(strokes):
    """strokes: list of point lists in arbitrary coords -> 16x16 float array 0..1.
    Same maths as recognizer.js rasterize(): fit bbox into 14x14, centre,
    pixel value from distance to the nearest stroke segment."""
    pts = [p for s in strokes for p in s]
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
    minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
    w = max(maxx - minx, 1e-6); h = max(maxy - miny, 1e-6)
    scale = (SIZE - 2) / max(w, h)
    ox = (SIZE - w * scale) / 2 - minx * scale
    oy = (SIZE - h * scale) / 2 - miny * scale
    half = rng.uniform(0.5, 1.2)
    segs_a, segs_b = [], []
    for s in strokes:
        xy = [(x * scale + ox, y * scale + oy) for x, y in s]
        if len(xy) == 1:
            xy = xy * 2
        segs_a.extend(xy[:-1]); segs_b.extend(xy[1:])
    a = np.array(segs_a); b = np.array(segs_b)
    ab = b - a
    len2 = np.maximum((ab * ab).sum(1), 1e-9)
    # distance from each grid point to each segment
    ap = _GRID[:, None, :] - a[None, :, :]
    t = np.clip((ap * ab[None, :, :]).sum(2) / len2[None, :], 0, 1)
    closest = a[None, :, :] + t[:, :, None] * ab[None, :, :]
    d = np.sqrt(((_GRID[:, None, :] - closest) ** 2).sum(2)).min(1)
    return np.clip(1 - (d - half) / 0.8, 0, 1).astype(np.float32)


def jitter_variant(variant):
    sx = rng.uniform(0.48, 1.18)
    sy = rng.uniform(0.85, 1.12)
    shear = rng.uniform(-0.16, 0.16)
    rot = math.radians(rng.uniform(-7, 7))
    cosr, sinr = math.cos(rot), math.sin(rot)
    # smooth per-stroke wiggle
    out = []
    for stroke in variant:
        phase = rng.uniform(0, 6.28, size=2)
        amp = rng.uniform(0.004, 0.02)
        freq = rng.uniform(2.0, 5.0)
        pts = []
        for i, (x, y) in enumerate(stroke):
            t = i / max(len(stroke) - 1, 1)
            x = x + amp * math.sin(freq * 6.28 * t + phase[0]) + rng.normal(0, 0.006)
            y = y + amp * math.cos(freq * 6.28 * t + phase[1]) + rng.normal(0, 0.006)
            x, y = (x - 0.5) * sx, (y - 0.5) * sy
            x = x + shear * y
            x, y = x * cosr - y * sinr, x * sinr + y * cosr
            pts.append((x + 0.5, y + 0.5))
        out.append(pts)
    return out


def make_dataset(per_class):
    X, Y = [], []
    for ci, ch in enumerate(CLASSES):
        variants = TEMPLATES[ch]
        for i in range(per_class):
            X.append(render(jitter_variant(variants[i % len(variants)])))
            Y.append(ci)
    return np.array(X), np.array(Y)


def train(X, Y, Xv, Yv, hidden=72, epochs=80):
    n_in, n_out = X.shape[1], len(CLASSES)
    W1 = rng.normal(0, math.sqrt(2 / n_in), (n_in, hidden)).astype(np.float32)
    b1 = np.zeros(hidden, np.float32)
    W2 = rng.normal(0, math.sqrt(2 / hidden), (hidden, n_out)).astype(np.float32)
    b2 = np.zeros(n_out, np.float32)
    params = [W1, b1, W2, b2]
    m = [np.zeros_like(p) for p in params]
    v = [np.zeros_like(p) for p in params]
    step = 0
    for epoch in range(epochs):
        order = rng.permutation(len(X))
        for i in range(0, len(X), 256):
            idx = order[i:i + 256]
            xb, yb = X[idx], Y[idx]
            h = np.maximum(xb @ W1 + b1, 0)
            z = h @ W2 + b2
            z -= z.max(axis=1, keepdims=True)
            p = np.exp(z); p /= p.sum(axis=1, keepdims=True)
            dz = p.copy(); dz[np.arange(len(idx)), yb] -= 1; dz /= len(idx)
            dW2 = h.T @ dz; db2 = dz.sum(0)
            dh = (dz @ W2.T) * (h > 0)
            dW1 = xb.T @ dh; db1 = dh.sum(0)
            step += 1
            for j, g in enumerate([dW1, db1, dW2, db2]):
                m[j] = 0.9 * m[j] + 0.1 * g
                v[j] = 0.999 * v[j] + 0.001 * g * g
                mh = m[j] / (1 - 0.9 ** step)
                vh = v[j] / (1 - 0.999 ** step)
                params[j] -= 0.003 * mh / (np.sqrt(vh) + 1e-8)
        if epoch % 10 == 9 or epoch == epochs - 1:
            hv = np.maximum(Xv @ W1 + b1, 0)
            acc = (np.argmax(hv @ W2 + b2, 1) == Yv).mean()
            print(f"epoch {epoch + 1}: holdout acc {acc:.4f}")
    return params


def quantize(W):
    scale = float(np.abs(W).max() / 127)
    q = np.round(W / scale).clip(-127, 127).astype(np.int8)
    return base64.b64encode(q.tobytes()).decode(), scale


def main():
    X, Y = make_dataset(2200)
    Xv, Yv = make_dataset(300)
    W1, b1, W2, b2 = train(X, Y, Xv, Yv)
    # per-class holdout
    hv = np.maximum(Xv @ W1 + b1, 0)
    pred = np.argmax(hv @ W2 + b2, 1)
    for ci, ch in enumerate(CLASSES):
        mask = Yv == ci
        print(ch, f"{(pred[mask] == ci).mean():.3f}")
    w1b, s1 = quantize(W1)
    w2b, s2 = quantize(W2)
    model = {
        "classes": CLASSES, "input": SIZE * SIZE, "hidden": int(W1.shape[1]),
        "w1": w1b, "s1": s1, "b1": [round(float(x), 5) for x in b1],
        "w2": w2b, "s2": s2, "b2": [round(float(x), 5) for x in b2],
    }
    out = os.path.join(os.path.dirname(__file__), "..", "recognizer-model.js")
    with open(out, "w") as f:
        f.write("// Generated by tools/train_recognizer.py - do not edit by hand.\n")
        f.write("export const MODEL = " + json.dumps(model) + ";\n")
    print("wrote", out, os.path.getsize(out), "bytes")


if __name__ == "__main__":
    main()
