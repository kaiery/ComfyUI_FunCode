import { clamp } from "./timeline.js";

// Fit each source independently, then share pan in normalized picture coordinates.
// All dimensions here are local to one pane, before Comfy's canvas transform.
export function layout(infos, w, h, scale, panX, panY) {
    const sizes = infos.map(info => {
        const s = Math.min(w / info.width, h / info.height) * scale;
        return { w: info.width * s, h: info.height * s, density: 1 / s };
    });
    const limit = (span, size) => Math.max(0, (1 - span / size) / 2);
    const dx = limit(w, sizes[0].w), dy = limit(h, sizes[0].h);
    const x = clamp(panX, -dx, dx), y = clamp(panY, -dy, dy);
    const pictures = sizes.map(size => ({
        ...size, x: w / 2 + (x - 0.5) * size.w, y: h / 2 + (y - 0.5) * size.h,
    }));
    return { w, h, pictures, x, y, scale };
}

// Remove shared letterboxing. Keep the denser picture at native pixel scale
// even on a tiny or transformed node. Only the live display uses a pixel budget.
export function plan(frame, mode, vertical, swapped, divider, budget = Infinity) {
    const { w, h, pictures: [a, b] } = frame;
    const left = Math.max(0, Math.min(a.x, b.x)), top = Math.max(0, Math.min(a.y, b.y));
    const spanX = Math.min(w, Math.max(a.x + a.w, b.x + b.w)) - left;
    const spanY = Math.min(h, Math.max(a.y + a.h, b.y + b.h)) - top;
    const density = Math.min(Math.max(a.density, b.density), Math.sqrt(budget / (spanX * spanY)));
    const cellW = Math.max(1, Math.round(spanX * density));
    const cellH = Math.max(1, Math.round(spanY * density));
    const sx = cellW / spanX, sy = cellH / spanY;
    const split = mode === "split";
    const position = vertical ? (h * divider - top) * sy : (w * divider - left) * sx;
    return {
        mode, vertical, swapped, cellW, cellH,
        width: split && !vertical ? cellW * 2 : cellW,
        height: split && vertical ? cellH * 2 : cellH,
        cut: clamp(Math.round(position), 0, vertical ? cellH : cellW),
        display: { left, top, width: spanX, height: spanY },
        pictures: [a, b].map(p => ({
            x: (p.x - left) * sx, y: (p.y - top) * sy, w: p.w * sx, h: p.h * sy,
        })),
    };
}

// Dark blue, cyan, yellow and red. Use the largest channel difference so a
// chroma shift is still visible when both frames have the same luminance.
const stops = [[0, 0, 0], [39, 77, 216], [25, 204, 217], [255, 219, 64], [255, 47, 25]];
const ramp = new Uint8ClampedArray(256 * 3);
for (let i = 0; i < 256; i++) {
    const p = i * (stops.length - 1) / 255;
    const k = Math.min(Math.floor(p), stops.length - 2);
    for (let c = 0; c < 3; c++) ramp[3 * i + c] = stops[k][c] + (p - k) * (stops[k + 1][c] - stops[k][c]);
}

export function colorDifference(a, b, gain) {
    for (let i = 0; i < a.length; i += 4) {
        const delta = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
        const j = Math.min(255, delta * gain) * 3;
        a[i] = ramp[j];
        a[i + 1] = ramp[j + 1];
        a[i + 2] = ramp[j + 2];
        a[i + 3] = 255;
    }
}

function heat(ctx, { pictures: [a, b], width, height }, images, gain) {
    // Only pixels covered by both pictures are meaningful. Round inwards, with
    // a small tolerance for integral bounds after a floating point transform.
    const x = Math.ceil(Math.max(0, a.x, b.x) - 1e-6);
    const y = Math.ceil(Math.max(0, a.y, b.y) - 1e-6);
    const w = Math.floor(Math.min(width, a.x + a.w, b.x + b.w) + 1e-6) - x;
    const h = Math.floor(Math.min(height, a.y + a.h, b.y + b.h) + 1e-6) - y;
    if (w <= 0 || h <= 0) return;
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.drawImage(images[0], a.x, a.y, a.w, a.h);
    const first = ctx.getImageData(x, y, w, h);
    ctx.drawImage(images[1], b.x, b.y, b.w, b.h);
    const second = ctx.getImageData(x, y, w, h);
    colorDifference(first.data, second.data, gain);
    ctx.putImageData(first, x, y);
}

export function canRender({ width, height }) {
    return width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= 32 * 1024 * 1024;
}

export function render(canvas, spec, images, smooth, gain) {
    const { width, height, cellW, cellH, cut, mode, swapped, vertical, pictures } = spec;
    if (!canRender(spec)) throw new Error("合成尺寸过大，请放大局部或下载单帧");
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    // Hardware and software scaling can round an interpolated channel differently.
    // Use the same readback path for every layout so a 1-level rounding change
    // in the exported pair cannot become a visible high-gain heat signal.
    const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
    if (!ctx || ctx.isContextLost?.()) throw new Error("浏览器无法分配截图画布");
    ctx.save();
    try {
        ctx.imageSmoothingEnabled = smooth;
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, width, height);
        if (mode === "heat") return heat(ctx, spec, images, gain);
        for (let slot = 0; slot < 2; slot++) {
            const i = swapped ? 1 - slot : slot;
            const first = slot === 0;
            const p = pictures[i];
            const dx = !first && mode === "split" && !vertical ? cellW : 0;
            const dy = !first && mode === "split" && vertical ? cellH : 0;
            ctx.save();
            ctx.beginPath();
            if (mode === "split") ctx.rect(dx, dy, cellW, cellH);
            else if (vertical) ctx.rect(0, first ? 0 : cut, width, first ? cut : height - cut);
            else ctx.rect(first ? 0 : cut, 0, first ? cut : width - cut, height);
            ctx.clip();
            ctx.drawImage(images[i], p.x + dx, p.y + dy, p.w, p.h);
            ctx.restore();
        }
    } finally {
        ctx.restore();
    }
}
