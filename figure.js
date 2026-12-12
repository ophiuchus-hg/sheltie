const OBJECT_GLYPHS = {
  circle: "●",
  star: "★",
  triangle: "▲",
  square: "■",
  heart: "♥",
  apple: "🍎",
  acorn: "🌰",
  candy: "🍬",
  flower: "🌸",
  cup: "☕",
  fish: "🐟",
  pencil: "✏️",
  plate: "🍽️",
  box: "📦",
  basket: "🧺",
  bird: "🐦",
  book: "📖",
};

const CONTAINER_OBJECTS = new Set(["plate", "box", "cup", "basket"]);

function getGlyph(objectName) {
  return OBJECT_GLYPHS[objectName] || "●";
}

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createPrng(seed) {
  let s = seed || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >> 17;
    s >>>= 0;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

function renderZero(objectName, compact) {
  const glyph = getGlyph(objectName);
  const height = compact ? "110px" : "140px";
  if (CONTAINER_OBJECTS.has(objectName)) {
    const size = compact ? "56px" : "72px";
    return `<div style="display:flex;align-items:center;justify-content:center;width:100%;height:${height};max-height:180px;box-sizing:border-box;"><span style="font-size:${size};line-height:1;opacity:0.35;user-select:none;">${glyph}</span></div>`;
  }
  const boxSize = compact ? "84px" : "104px";
  return `<div style="display:flex;align-items:center;justify-content:center;width:100%;height:${height};max-height:180px;box-sizing:border-box;"><div style="width:${boxSize};height:${boxSize};border:3px dashed #cbd5e1;border-radius:14px;background:#f8fafc;box-sizing:border-box;"></div></div>`;
}

function itemSpan(glyph, fontSize) {
  return `<span style="display:inline-flex;align-items:center;justify-content:center;font-size:${fontSize}px;line-height:1.1;user-select:none;">${glyph}</span>`;
}

function renderCountCore(spec, compact = false) {
  const objectName = spec && spec.object ? spec.object : "circle";
  const count = Math.max(0, Number(spec && spec.count) || 0);
  const layout = (spec && spec.layout) || "row";
  const glyph = getGlyph(objectName);

  if (count === 0) {
    return renderZero(objectName, compact);
  }

  if (layout === "grouped") {
    const groups =
      Array.isArray(spec.groups) && spec.groups.length > 0
        ? spec.groups.map((g) => Math.max(0, Number(g) || 0))
        : [count];
    const maxGroup = Math.max(...groups, 1);
    const fontSize = compact
      ? maxGroup > 6 || groups.length > 3
        ? 22
        : 28
      : maxGroup > 8 || groups.length > 4
      ? 26
      : 34;

    const groupHtml = groups
      .map((gCount) => {
        if (gCount === 0) {
          return `<div style="display:inline-flex;align-items:center;justify-content:center;min-width:48px;min-height:48px;padding:8px 10px;border:2px dashed #cbd5e1;border-radius:12px;background:#f8fafc;box-sizing:border-box;"></div>`;
        }
        const items = Array.from({ length: gCount }, () => itemSpan(glyph, fontSize)).join("");
        return `<div style="display:inline-flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px;padding:8px 10px;border:2px solid #94a3b8;border-radius:12px;background:#ffffff;box-sizing:border-box;max-width:100%;">${items}</div>`;
      })
      .join("");

    return `<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:10px;width:100%;max-height:180px;overflow:hidden;padding:6px;box-sizing:border-box;">${groupHtml}</div>`;
  }

  if (layout === "two-rows") {
    const topCount = Math.ceil(count / 2);
    const bottomCount = count - topCount;
    const maxPerRow = Math.max(topCount, bottomCount);
    const fontSize = compact
      ? maxPerRow > 6
        ? 22
        : 30
      : maxPerRow > 8
      ? 26
      : maxPerRow > 5
      ? 34
      : 42;
    const gap = compact ? 6 : 10;
    const topItems = Array.from({ length: topCount }, () => itemSpan(glyph, fontSize)).join("");
    const bottomItems = Array.from({ length: bottomCount }, () => itemSpan(glyph, fontSize)).join("");
    return `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:${gap}px;width:100%;max-height:180px;overflow:hidden;padding:6px;box-sizing:border-box;">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:${gap}px;">${topItems}</div>
      ${bottomCount > 0 ? `<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:${gap}px;">${bottomItems}</div>` : ""}
    </div>`;
  }

  if (layout === "scatter") {
    const rand = createPrng(hashSeed(`${objectName}:${count}:${compact ? "c" : "f"}`));
    const cols = count <= 2 ? 2 : count <= 6 ? 3 : count <= 12 ? 4 : 5;
    const rows = Math.ceil(count / cols);
    const indices = Array.from({ length: cols * rows }, (_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = indices[i];
      indices[i] = indices[j];
      indices[j] = tmp;
    }

    const fontSize = compact
      ? count > 10
        ? 20
        : count > 5
        ? 26
        : 32
      : count > 12
      ? 24
      : count > 6
      ? 30
      : 38;
    const height = compact ? 130 : 170;
    const padX = 10;
    const padY = 14;
    const usableW = 100 - padX * 2;
    const usableH = 100 - padY * 2;

    const placed = [];
    for (let i = 0; i < count; i++) {
      const cell = indices[i];
      const r = Math.floor(cell / cols);
      const c = cell % cols;
      const cellW = usableW / cols;
      const cellH = usableH / rows;
      const x = padX + c * cellW + (0.2 + rand() * 0.6) * cellW;
      const y = padY + r * cellH + (0.2 + rand() * 0.6) * cellH;
      placed.push(
        `<span style="position:absolute;left:${x.toFixed(1)}%;top:${y.toFixed(1)}%;transform:translate(-50%,-50%);font-size:${fontSize}px;line-height:1;user-select:none;">${glyph}</span>`
      );
    }

    return `<div style="position:relative;width:100%;height:${height}px;max-height:180px;overflow:hidden;box-sizing:border-box;">${placed.join("")}</div>`;
  }

  // default: "row"
  const fontSize = compact
    ? count > 8
      ? 22
      : count > 5
      ? 28
      : 36
    : count > 10
    ? 28
    : count > 6
    ? 36
    : 44;
  const gap = compact ? 6 : 10;
  const items = Array.from({ length: count }, () => itemSpan(glyph, fontSize)).join("");
  return `<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:${gap}px;width:100%;max-height:180px;overflow:hidden;padding:8px;box-sizing:border-box;">${items}</div>`;
}

export function renderFigure(figure) {
  if (!figure || typeof figure !== "object") return "";

  if (figure.kind === "count") {
    return `<div style="display:flex;align-items:center;justify-content:center;width:100%;max-height:180px;box-sizing:border-box;">${renderCountCore(figure, false)}</div>`;
  }

  if (figure.kind === "count-two") {
    const objectName = figure.object || "circle";
    const leftSpec = {
      object: (figure.left && figure.left.object) || objectName,
      count: figure.left ? figure.left.count : 0,
      layout: (figure.left && figure.left.layout) || "row",
      groups: figure.left && figure.left.groups,
    };
    const rightSpec = {
      object: (figure.right && figure.right.object) || objectName,
      count: figure.right ? figure.right.count : 0,
      layout: (figure.right && figure.right.layout) || "row",
      groups: figure.right && figure.right.groups,
    };

    return `<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;width:100%;max-height:180px;box-sizing:border-box;">
      <div style="display:flex;flex-direction:column;align-items:center;justify-content:flex-start;border:2px solid #cbd5e1;border-radius:14px;background:#ffffff;padding:6px 8px;max-height:180px;overflow:hidden;box-sizing:border-box;">
        <div style="font-size:14px;font-weight:700;color:#475569;margin-bottom:4px;line-height:1.2;">ひだり</div>
        <div style="display:flex;align-items:center;justify-content:center;width:100%;flex:1;min-height:0;">${renderCountCore(leftSpec, true)}</div>
      </div>
      <div style="display:flex;flex-direction:column;align-items:center;justify-content:flex-start;border:2px solid #cbd5e1;border-radius:14px;background:#ffffff;padding:6px 8px;max-height:180px;overflow:hidden;box-sizing:border-box;">
        <div style="font-size:14px;font-weight:700;color:#475569;margin-bottom:4px;line-height:1.2;">みぎ</div>
        <div style="display:flex;align-items:center;justify-content:center;width:100%;flex:1;min-height:0;">${renderCountCore(rightSpec, true)}</div>
      </div>
    </div>`;
  }

  return "";
}

export function canSpeak() {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

export function speak(text) {
  if (!canSpeak() || !text) return;
  try {
    const synth = window.speechSynthesis;
    if (synth.speaking || synth.pending) {
      synth.cancel();
    }
    const utter = new SpeechSynthesisUtterance(String(text));
    utter.lang = "ja-JP";
    synth.speak(utter);
  } catch {
    // ignore speech errors
  }
}
