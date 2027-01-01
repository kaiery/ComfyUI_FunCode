import { surface } from "./ink.js";
import { clamp, pointOnLayer } from "./paint-geometry.js";

// Do not read a screenshot. The source must not include selection outlines,
// cursor, zoom or the colour of unrelated layers when sampling the owner.
function sampleLayer(editor, obj, source) {
    const { x, y, w, h } = obj.ink.bounds;
    const owner = editor.paint.owner(obj);
    const [a, b, c, d] = obj.ink.corners;
    // For a direct attachment read original image pixels. A downscaled,
    // rotated or clipped preview must not erase a narrow colour boundary.
    if (
        source === "owner" &&
        owner?.type === "image" &&
        a.x === d.x &&
        b.x === c.x &&
        a.y === b.y &&
        c.y === d.y &&
        b.x > a.x &&
        d.y > a.y
    ) {
        const ctx = surface(w, h).getContext("2d", { willReadFrequently: true });
        ctx.drawImage(owner.getElement(), a.x + owner.width / 2, a.y + owner.height / 2, b.x - a.x, d.y - a.y, 0, 0, w, h);
        return ctx.getImageData(0, 0, w, h).data;
    }
    if (source === "self") {
        const ctx = surface(w, h).getContext("2d", { willReadFrequently: true });
        ctx.drawImage(obj.getElement(), 0, 0, w, h);
        return ctx.getImageData(0, 0, w, h).data;
    }
    const canvas = editor.canvas;
    const width = canvas.width,
        height = canvas.height;
    let data;
    if (source === "owner" && owner) {
        const src = surface(width, height),
            layer = src.getContext("2d", { willReadFrequently: true });
        owner.render(layer);
        data = layer.getImageData(0, 0, width, height).data;
        src.width = 0;
    } else {
        if (canvas.isRendering) canvas.renderAll();
        data = canvas.lowerCanvasEl.getContext("2d").getImageData(0, 0, width, height).data;
    }
    const dest = new Uint8ClampedArray(w * h * 4);
    const to = new Uint32Array(dest.buffer),
        from = new Uint32Array(data.buffer);
    // Bilinear projection is linear along each scanline, including flips.
    for (let j = 0; j < h; j++) {
        const a = pointOnLayer(obj, { x: x + 0.5, y: y + j + 0.5 });
        const b = pointOnLayer(obj, { x: x + w + 0.5, y: y + j + 0.5 });
        const dx = (b.x - a.x) / w,
            dy = (b.y - a.y) / w;
        for (let i = 0; i < w; i++) {
            const u = Math.floor(a.x + i * dx),
                v = Math.floor(a.y + i * dy);
            if (u >= 0 && v >= 0 && u < width && v < height) to[j * w + i] = from[v * width + u];
        }
    }
    return dest;
}

// Persist the result, not the seed. Editing the source later cannot cause
// existing fills to spread into a different region on undo / workflow reload.
function pack(mask) {
    const bytes = [];
    function length(n) {
        while (n >= 128) {
            bytes.push(128 | (n & 127));
            n >>>= 7;
        }
        bytes.push(n);
    }
    let on = false,
        start = 0;
    for (let i = 0; i < mask.length; ++i) {
        if ((mask[i] === 2) === on) continue;
        length(i - start);
        on = !on;
        start = i;
    }
    length(mask.length - start);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.slice(i, i + 8192));
    return btoa(binary);
}

export function flood(pixels, w, h, seed, tolerance, continuous) {
    const total = w * h;
    const matched = new Uint8Array(total);
    const k = seed * 4;
    const r = pixels[k],
        g = pixels[k + 1],
        b = pixels[k + 2],
        a = pixels[k + 3];
    for (let i = 0, j = 0; i < total; i++, j += 4) {
        if (
            Math.abs(pixels[j + 3] - a) <= tolerance &&
            ((a === 0 && !pixels[j + 3]) ||
                (Math.abs(pixels[j] - r) <= tolerance &&
                    Math.abs(pixels[j + 1] - g) <= tolerance &&
                    Math.abs(pixels[j + 2] - b) <= tolerance))
        )
            matched[i] = continuous ? 1 : 2;
    }
    if (continuous) {
        const stack = [seed];
        // Span flood fill. Each queued run is touched only once per row.
        while (stack.length) {
            let i = stack.pop();
            if (matched[i] !== 1) continue;
            const start = i - (i % w),
                end = start + w;
            while (i > start && matched[i - 1] === 1) --i;
            let above = false,
                below = false;
            for (; i < end && matched[i] === 1; i++) {
                matched[i] = 2;
                if (matched[i - w] === 1 && !above) stack.push(i - w);
                if (matched[i + w] === 1 && !below) stack.push(i + w);
                above = matched[i - w] === 1;
                below = matched[i + w] === 1;
            }
        }
    }
    return pack(matched);
}

export function fillRegion(editor, obj, point, settings) {
    const { x, y, w, h } = obj.ink.bounds;
    const pixels = sampleLayer(editor, obj, settings.source);
    const seed = clamp(Math.floor(point.y - y), 0, h - 1) * w + clamp(Math.floor(point.x - x), 0, w - 1);
    return flood(pixels, w, h, seed, settings.tolerance, settings.continuous);
}
