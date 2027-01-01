import { clamp, worldScale } from "./paint-geometry.js";
import { installWarpRenderer } from "./warp.js";

// A command's coordinates and clip are permanent. Resizing changes the view
// into this space, never the saved path or an old stroke's clipping rectangle.
export function surface(w, h) {
    const el = document.createElement("canvas");
    el.width = w;
    el.height = h;
    return el;
}

export function pathOf(points) {
    const path = new Path2D();
    path.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i <= points.length; ++i) {
        const [x, y, , , ox = 0, oy = 0] = points[i - 1];
        const [u, v, ix = 0, iy = 0] = points[i % points.length];
        if (ix || iy || ox || oy) path.bezierCurveTo(x + ox, y + oy, u + ix, v + iy, u, v);
        else path.lineTo(u, v);
    }
    path.closePath();
    return path;
}

function brush(ctx, cmd) {
    const p = cmd.points,
        path = new Path2D();
    path.moveTo(p[0], p[1]);
    // A zero-length segment gets a round cap in Chromium.
    if (p.length === 2) path.lineTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) path.lineTo(p[i], p[i + 1]);
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.strokeStyle = cmd.color;
    const soft = 1 - cmd.hardness / 100;
    // Stroke the entire path at once. A crossing within the same stroke
    // must have the same opacity as a straight segment.
    const steps = clamp(Math.ceil((soft * cmd.size * ctx.getTransform().a) / 2), 1, 32);
    for (let i = 0; i < steps; i++) {
        ctx.lineWidth = cmd.size * (1 - (soft * i) / steps);
        ctx.globalAlpha = 1 / (steps - i);
        ctx.stroke(path);
    }
    ctx.globalAlpha = 1;
}

function selectionMask(ctx, selection) {
    const mask = surface(ctx.canvas.width, ctx.canvas.height);
    const m = mask.getContext("2d");
    m.setTransform(ctx.getTransform());
    for (const shape of selection.shapes) {
        m.globalCompositeOperation = shape.op === "subtract" ? "destination-out" : "source-over";
        m.fill(pathOf(shape.points), "evenodd");
    }
    if (selection.invert) {
        m.resetTransform();
        m.globalCompositeOperation = "xor";
        m.fillRect(0, 0, mask.width, mask.height);
    }
    return mask;
}

function bucket(ctx, cmd) {
    // Alternating lengths of unselected and selected pixels, in scan order.
    const { w, h, x, y } = cmd.bounds;
    const mask = surface(w, h),
        m = mask.getContext("2d");
    const image = m.createImageData(w, h);
    const runs = atob(cmd.runs);
    let start = 0,
        length = 0,
        factor = 1,
        fill = false;
    for (let i = 0; i < runs.length; ++i) {
        const byte = runs.charCodeAt(i);
        length += (byte & 127) * factor;
        if (byte & 128) {
            factor *= 128;
            continue;
        }
        if (fill) for (let p = start; p < Math.min(start + length, w * h); p++) image.data[4 * p + 3] = 255;
        start += length;
        fill = !fill;
        length = 0;
        factor = 1;
    }
    m.putImageData(image, 0, 0);
    m.globalCompositeOperation = "source-in";
    m.fillStyle = cmd.color;
    m.fillRect(0, 0, w, h);
    if (cmd.smooth) ctx.filter = "blur(" + 0.45 * ctx.getTransform().a + "px)";
    ctx.drawImage(mask, x, y);
    ctx.filter = "none";
}

// Apply opacity once, after computing coverage. Erasing and clipping are
// deliberately confined to a layer-local buffer, never the composite.
function renderCommand(dest, scratch, cmd, bounds) {
    const { width, height } = dest.canvas;
    const scale = width / bounds.w;
    const ctx = scratch.getContext("2d");
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.scale(scale, height / bounds.h);
    ctx.translate(-bounds.x, -bounds.y);
    const b = cmd.bounds;
    ctx.beginPath();
    ctx.rect(b.x, b.y, b.w, b.h);
    ctx.clip();
    const selection = cmd.selection;
    const mask = selection && selectionMask(ctx, selection);
    if (cmd.type === "fill" || cmd.type === "clear") {
        ctx.fillStyle = cmd.color;
        ctx.fillRect(b.x, b.y, b.w, b.h);
    } else if (cmd.type === "outline") {
        ctx.strokeStyle = cmd.color;
        ctx.lineWidth = cmd.size * (cmd.align === "center" ? 1 : 2);
        ctx.lineJoin = "round";
        for (const shape of selection.shapes) ctx.stroke(pathOf(shape.points));
    } else if (cmd.type === "bucket") bucket(ctx, cmd);
    else brush(ctx, cmd);
    ctx.restore();
    if (mask && !(cmd.type === "outline" && cmd.align === "center")) {
        ctx.save();
        ctx.globalCompositeOperation =
            cmd.type === "outline" && cmd.align === "outside" ? "destination-out" : "destination-in";
        if (selection.feather && cmd.type !== "outline") ctx.filter = "blur(" + selection.feather * scale + "px)";
        ctx.drawImage(mask, 0, 0);
        ctx.restore();
    }
    dest.save();
    dest.globalCompositeOperation = cmd.type === "clear" || cmd.type === "erase" ? "destination-out" : "source-over";
    dest.globalAlpha = cmd.alpha / 100;
    if (cmd.type === "outline" && selection.feather) dest.filter = "blur(" + selection.feather * scale + "px)";
    dest.drawImage(scratch, 0, 0);
    dest.restore();
}

function resolution(obj, zoom) {
    const { w, h } = obj.ink.bounds;
    // Bound memory independently of the graph scale, e.g. an 8× zoom into
    // a 4K canvas must not create a 32K texture.
    const scale = Math.min(
        8192 / Math.max(w, h),
        Math.sqrt(16777216 / (w * h)),
        Math.max(1, Math.ceil(worldScale(obj) * zoom * 4 - 1e-6) / 4)
    );
    return [Math.ceil(w * scale), Math.ceil(h * scale)];
}

function renderInk(ink, cache, [width, height]) {
    const canvas = cache?.canvas ?? surface(1, 1);
    if (
        cache?.commands === ink.commands &&
        cache.bounds === ink.bounds &&
        canvas.width === width &&
        canvas.height === height
    )
        return cache;
    const last = ink.commands.at(-1);
    const append =
        cache &&
        cache.bounds === ink.bounds &&
        canvas.width === width &&
        canvas.height === height &&
        cache.commands.length < ink.commands.length &&
        cache.commands.every((c, i) => c === ink.commands[i]);
    if (!append) {
        canvas.width = width;
        canvas.height = height;
    }
    if (last) {
        const scratch = surface(width, height);
        for (const cmd of append ? ink.commands.slice(cache.commands.length) : ink.commands) {
            renderCommand(canvas.getContext("2d"), scratch, cmd, ink.bounds);
        }
        scratch.width = 0;
    }
    return { canvas, commands: ink.commands, bounds: ink.bounds };
}

// Keep the document-resolution raster independent of the magnified preview.
// The debounced server sync can then append only newly committed strokes
// without replaying the entire document twice after each pen lift.
function outputRaster(obj) {
    return (obj.outputInk = renderInk(obj.ink, obj.outputInk, resolution(obj, 1)));
}

export function rasterize(obj, zoom = 1) {
    obj.paintZoom = zoom;
    // An empty layer has logical dimensions but no pixel data to allocate.
    // A stack of empty 4K layers should cost only the thumbnail placeholders.
    if (!obj.ink.commands.length) {
        obj.paintCache = obj.previewInk = obj.outputInk = null;
        obj._element = obj._originalElement;
        return;
    }
    const [w, h] = resolution(obj, 1);
    const high = resolution(obj, zoom);
    if (w === high[0] && h === high[1]) {
        obj.previewInk = null;
        obj.paintCache = outputRaster(obj);
    } else {
        obj.paintCache = obj.previewInk = renderInk(obj.ink, obj.previewInk, high);
    }
    obj._element = obj.paintCache.canvas;
    obj.dirty = true;
}

// Preview on a separate buffer. A pointer cancellation or a concurrent queue
// export can always use the most recent committed layer without a rollback.
export function previewStroke(obj, cmd) {
    if (!cmd) {
        obj.liveInk = null;
        return;
    }
    const base = obj.getElement();
    const [width, height] = obj.paintCache ? [base.width, base.height] : resolution(obj, obj.paintZoom);
    const live = (obj.liveInk ??= { canvas: surface(width, height), scratch: surface(width, height) });
    const ctx = live.canvas.getContext("2d");
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(base, 0, 0);
    renderCommand(ctx, live.scratch, cmd, obj.ink.bounds);
}

// While correcting a white fill the original face has to be visible. Keep
// the committed layer intact for cancel, saving and concurrent execution.
export function previewPath(obj, index) {
    if (index === null) obj.pathProof = null;
    else {
        const commands = obj.ink.commands.filter((_, i) => i !== index);
        const { width, height } = obj.getElement();
        obj.pathProof = renderInk({ ...obj.ink, commands }, null, [width, height]).canvas;
    }
    obj.canvas?.requestRenderAll();
}

export function installInkRenderer(obj) {
    obj._render = function (ctx) {
        ctx.drawImage(this._element, -this.width / 2, -this.height / 2, this.width, this.height);
    };
    installWarpRenderer(obj);
    const draw = obj._render;
    obj._render = function (ctx) {
        if (!this.ink.commands.length && (!this.liveInk || this.canvas?.exportingInk)) return;
        const base = this._element;
        if (this.canvas?.exportingInk) this._element = outputRaster(this).canvas;
        else if (this.liveInk) this._element = this.liveInk.canvas;
        else if (this.pathProof) this._element = this.pathProof;
        try {
            draw.call(this, ctx);
        } finally {
            this._element = base;
        }
    };
}
