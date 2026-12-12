#!/usr/bin/env python3
"""Train the digit recognizer on MNIST (real handwriting) plus synthetic '/'.

The first recognizer was trained only on synthetic stroke templates and was
weak on real finger handwriting. This version trains on the MNIST training
set, preprocessed the same way recognizer.js rasterises a character group:
bounding box fitted into 18x18, centred in 20x20.

Usage:
  curl -L -o /tmp/mnist.npz https://storage.googleapis.com/tensorflow/tf-keras-datasets/mnist.npz
  python3 tools/train_recognizer_mnist.py /tmp/mnist.npz
"""
import base64
import json
import math
import os
import sys

import numpy as np

SIZE = 20
CLASSES = list("0123456789") + ["/"]
rng = np.random.default_rng(7)


def resize_bilinear(img, out_h, out_w):
    in_h, in_w = img.shape
    ys = (np.arange(out_h) + 0.5) * in_h / out_h - 0.5
    xs = (np.arange(out_w) + 0.5) * in_w / out_w - 0.5
    y0 = np.clip(np.floor(ys).astype(int), 0, in_h - 1)
    x0 = np.clip(np.floor(xs).astype(int), 0, in_w - 1)
    y1 = np.clip(y0 + 1, 0, in_h - 1)
    x1 = np.clip(x0 + 1, 0, in_w - 1)
    wy = np.clip(ys - np.floor(ys), 0, 1)[:, None]
    wx = np.clip(xs - np.floor(xs), 0, 1)[None, :]
    top = img[np.ix_(y0, x0)] * (1 - wx) + img[np.ix_(y0, x1)] * wx
    bot = img[np.ix_(y1, x0)] * (1 - wx) + img[np.ix_(y1, x1)] * wx
    return top * (1 - wy) + bot * wy


def preprocess(img):
    """Crop to ink bbox, fit into 18x18, centre in 20x20. img: 0..255."""
    ink = img > 40
    if not ink.any():
        return np.zeros(SIZE * SIZE, np.float32)
    rows = np.where(ink.any(axis=1))[0]
    cols = np.where(ink.any(axis=0))[0]
    crop = img[rows[0]:rows[-1] + 1, cols[0]:cols[-1] + 1].astype(np.float32) / 255.0
    h, w = crop.shape
    scale = (SIZE - 2) / max(h, w)
    out_h = max(1, round(h * scale))
    out_w = max(1, round(w * scale))
    small = resize_bilinear(crop, out_h, out_w)
    canvas = np.zeros((SIZE, SIZE), np.float32)
    oy = (SIZE - out_h) // 2
    ox = (SIZE - out_w) // 2
    canvas[oy:oy + out_h, ox:ox + out_w] = small
    return canvas.ravel()


def augment(x):
    """Random shift / scale / thickness change on a 20x20 float image."""
    img = x.reshape(SIZE, SIZE)
    # thickness: threshold jitter makes strokes thinner or fatter
    t = rng.uniform(-0.25, 0.35)
    img = np.clip((img - t) / max(1 - abs(t), 0.5), 0, 1)
    # scale around centre
    s = rng.uniform(0.82, 1.08)
    if abs(s - 1) > 0.02:
        n = max(8, round(SIZE * s))
        small = resize_bilinear(img, n, n)
        canvas = np.zeros((SIZE, SIZE), np.float32)
        if n <= SIZE:
            o = (SIZE - n) // 2
            canvas[o:o + n, o:o + n] = small
        else:
            o = (n - SIZE) // 2
            canvas = small[o:o + SIZE, o:o + SIZE]
        img = canvas
    # horizontal squash (narrow writing)
    if rng.random() < 0.5:
        w = max(8, round(SIZE * rng.uniform(0.55, 1.0)))
        small = resize_bilinear(img, SIZE, w)
        canvas = np.zeros((SIZE, SIZE), np.float32)
        o = (SIZE - w) // 2
        canvas[:, o:o + w] = small
        img = canvas
    # shift
    dy, dx = rng.integers(-1, 2), rng.integers(-1, 2)
    img = np.roll(np.roll(img, dy, axis=0), dx, axis=1)
    if dy > 0:
        img[:dy] = 0
    elif dy < 0:
        img[dy:] = 0
    if dx > 0:
        img[:, :dx] = 0
    elif dx < 0:
        img[:, dx:] = 0
    return img.ravel().astype(np.float32)


def slash_samples(n):
    out = []
    for _ in range(n):
        img = np.zeros((SIZE, SIZE), np.float32)
        x0 = rng.uniform(3, 7)
        x1 = SIZE - rng.uniform(3, 7)
        y0 = rng.uniform(1, 4)
        y1 = SIZE - rng.uniform(1, 4)
        half = rng.uniform(0.6, 1.2)
        for y in range(SIZE):
            for x in range(SIZE):
                # distance to segment (x1,y0)-(x0,y1)
                ax, ay, bx, by = x1, y0, x0, y1
                dx, dy = bx - ax, by - ay
                t = max(0, min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
                d = math.hypot(x - (ax + t * dx), y - (ay + t * dy))
                img[y, x] = np.clip(1 - (d - half) / 0.8, 0, 1)
        out.append(img.ravel())
    return np.array(out, np.float32)


def train(X, Y, Xv, Yv, hidden=160, epochs=14):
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
            xb = np.array([augment(x) if rng.random() < 0.7 else x for x in X[idx]])
            yb = Y[idx]
            h = np.maximum(xb @ W1 + b1, 0)
            z = h @ W2 + b2
            z -= z.max(axis=1, keepdims=True)
            p = np.exp(z)
            p /= p.sum(axis=1, keepdims=True)
            dz = p.copy()
            dz[np.arange(len(idx)), yb] -= 1
            dz /= len(idx)
            dW2 = h.T @ dz
            db2 = dz.sum(0)
            dh = (dz @ W2.T) * (h > 0)
            dW1 = xb.T @ dh
            db1 = dh.sum(0)
            step += 1
            for j, g in enumerate([dW1, db1, dW2, db2]):
                m[j] = 0.9 * m[j] + 0.1 * g
                v[j] = 0.999 * v[j] + 0.001 * g * g
                mh = m[j] / (1 - 0.9 ** step)
                vh = v[j] / (1 - 0.999 ** step)
                params[j] -= 0.002 * mh / (np.sqrt(vh) + 1e-8)
        hv = np.maximum(Xv @ W1 + b1, 0)
        acc = (np.argmax(hv @ W2 + b2, 1) == Yv).mean()
        print(f"epoch {epoch + 1}: mnist-test acc {acc:.4f}")
    return params


def quantize(W):
    scale = float(np.abs(W).max() / 127)
    q = np.round(W / scale).clip(-127, 127).astype(np.int8)
    return base64.b64encode(q.tobytes()).decode(), scale


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "/tmp/mnist.npz"
    d = np.load(path)
    print("preprocessing...")
    X = np.array([preprocess(img) for img in d["x_train"]])
    Y = d["y_train"].astype(int)
    Xv = np.array([preprocess(img) for img in d["x_test"]])
    Yv = d["y_test"].astype(int)
    # add synthetic slash class
    Xs = slash_samples(4000)
    X = np.vstack([X, Xs])
    Y = np.concatenate([Y, np.full(len(Xs), 10)])
    W1, b1, W2, b2 = train(X, Y, Xv, Yv)
    hv = np.maximum(Xv @ W1 + b1, 0)
    pred = np.argmax(hv @ W2 + b2, 1)
    for ci in range(10):
        mask = Yv == ci
        print(ci, f"{(pred[mask] == ci).mean():.4f}")
    w1b, s1 = quantize(W1)
    w2b, s2 = quantize(W2)
    model = {
        "classes": CLASSES, "input": SIZE * SIZE, "hidden": int(W1.shape[1]),
        "w1": w1b, "s1": s1, "b1": [round(float(x), 5) for x in b1],
        "w2": w2b, "s2": s2, "b2": [round(float(x), 5) for x in b2],
    }
    out = os.path.join(os.path.dirname(__file__), "..", "recognizer-model.js")
    with open(out, "w") as f:
        f.write("// Generated by tools/train_recognizer_mnist.py (MNIST) - do not edit by hand.\n")
        f.write("export const MODEL = " + json.dumps(model) + ";\n")
    print("wrote", out, os.path.getsize(out), "bytes")


if __name__ == "__main__":
    main()
