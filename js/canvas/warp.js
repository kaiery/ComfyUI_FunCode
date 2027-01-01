import { fabric } from "../lib/fabric-slim.min.js";

const DEFAULT_WARP_CORNERS = [
    { x: -0.5, y: -0.5 },
    { x: 0.5, y: -0.5 },
    { x: 0.5, y: 0.5 },
    { x: -0.5, y: 0.5 },
];

const cloneWarpCorners = (corners) => corners.map(point => ({ x: point.x, y: point.y }));

export const normalizeWarpCorners = (corners) => {
    if (!Array.isArray(corners) || corners.length !== 4) return null;
    const normalized = corners.map(point => ({ x: Number(point?.x), y: Number(point?.y) }));
    if (normalized.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return null;
    return normalized;
};

export const isDefaultWarpCorners = (corners) => {
    const normalized = normalizeWarpCorners(corners);
    return !!normalized && normalized.every((point, index) => (
        Math.abs(point.x - DEFAULT_WARP_CORNERS[index].x) < 1e-6
        && Math.abs(point.y - DEFAULT_WARP_CORNERS[index].y) < 1e-6
    ));
};

export const bilinearWarpPoint = (corners, u, v) => {
    const topWeight = 1 - v;
    const leftWeight = 1 - u;
    return {
        x: leftWeight * topWeight * corners[0].x
            + u * topWeight * corners[1].x
            + u * v * corners[2].x
            + leftWeight * v * corners[3].x,
        y: leftWeight * topWeight * corners[0].y
            + u * topWeight * corners[1].y
            + u * v * corners[2].y
            + leftWeight * v * corners[3].y,
    };
};

const drawWarpTriangle = (ctx, image, sourceRect, source, target) => {
    const [s0, s1, s2] = source;
    const [d0, d1, d2] = target;
    const denominator = (s1.x - s0.x) * (s2.y - s0.y) - (s2.x - s0.x) * (s1.y - s0.y);
    if (Math.abs(denominator) < 1e-8) return;

    const a = ((d1.x - d0.x) * (s2.y - s0.y) - (d2.x - d0.x) * (s1.y - s0.y)) / denominator;
    const c = ((s1.x - s0.x) * (d2.x - d0.x) - (s2.x - s0.x) * (d1.x - d0.x)) / denominator;
    const e = d0.x - a * s0.x - c * s0.y;
    const b = ((d1.y - d0.y) * (s2.y - s0.y) - (d2.y - d0.y) * (s1.y - s0.y)) / denominator;
    const d = ((s1.x - s0.x) * (d2.y - d0.y) - (s2.x - s0.x) * (d1.y - d0.y)) / denominator;
    const f = d0.y - b * s0.x - d * s0.y;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(d0.x, d0.y);
    ctx.lineTo(d1.x, d1.y);
    ctx.lineTo(d2.x, d2.y);
    ctx.closePath();
    ctx.clip();
    ctx.transform(a, b, c, d, e, f);
    ctx.drawImage(
        image,
        sourceRect.x, sourceRect.y, sourceRect.width, sourceRect.height,
        0, 0, sourceRect.renderWidth, sourceRect.renderHeight
    );
    ctx.restore();
};

const warped = new WeakMap();

// On a transparent surface source-over would blend the two fractional edge
// coverages twice, leaving a hairline through every neighbouring triangle.
// Add their premultiplied coverage, then composite the whole layer once.
function warpSurface(object, ctx, image, corners) {
    const xs = corners.map(p => p.x), ys = corners.map(p => p.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    const w = Math.max(1, Math.max(...xs)-x), h = Math.max(1, Math.max(...ys)-y);
    const m = ctx.getTransform();
    const scale = Math.min(8192 / Math.max(w,h), Math.sqrt(16777216 / (w*h)),
        Math.max(1,Math.hypot(m.a,m.b),Math.hypot(m.c,m.d)));
    const width = Math.ceil(w*scale), height = Math.ceil(h*scale);
    const key = [width,height,...xs,...ys,object.cropX,object.cropY].join();
    const prev = warped.get(object);
    if (!object.liveInk && prev && prev.key === key && prev.image === image && prev.paint === object.paintCache) {
        return { ...prev, cached: true };
    }
    const result = { x,y,w,h,key,image,paint:object.paintCache,
        canvas: prev?.canvas ?? document.createElement("canvas") };
    const buffer = result.canvas;
    if (buffer.width !== width || buffer.height !== height) {
        buffer.width = width;
        buffer.height = height;
    }
    const out = buffer.getContext("2d");
    out.resetTransform();
    out.clearRect(0,0,width,height);
    out.scale(width/w,height/h);
    out.translate(-x,-y);
    out.globalCompositeOperation = "lighter";
    warped.set(object,result);
    return result;
}

export const installWarpRenderer = (object) => {
    if (!object || object._funCodeWarpRendererInstalled) return;
    object._funCodeWarpRendererInstalled = true;
    object._funCodeOriginalRender = object._render;
    object.objectCaching = false;
    object._render = function(ctx) {
        const normalizedCorners = normalizeWarpCorners(this.warpCorners);
        const image = this._element;
        if (!normalizedCorners || isDefaultWarpCorners(normalizedCorners) || !image) {
            warped.delete(this);
            return this._funCodeOriginalRender.call(this, ctx);
        }

        const width = Number(this.width || image.naturalWidth || image.width || 1);
        const height = Number(this.height || image.naturalHeight || image.height || 1);
        const corners = normalizedCorners.map(point => ({ x: point.x * width, y: point.y * height }));
        const buffer = warpSurface(this,ctx,image,corners);
        const composite = () => ctx.drawImage(buffer.canvas,buffer.x,buffer.y,buffer.w,buffer.h);
        if (buffer.cached) return composite();
        const out = buffer.canvas.getContext("2d");
        const sourceRect = {
            x: Number(this.cropX || 0),
            y: Number(this.cropY || 0),
            width: this.ink ? image.width : width,
            height: this.ink ? image.height : height,
            renderWidth: width,
            renderHeight: height,
        };
        const steps = 8;
        for (let row = 0; row < steps; row += 1) {
            const v0 = row / steps;
            const v1 = (row + 1) / steps;
            for (let column = 0; column < steps; column += 1) {
                const u0 = column / steps;
                const u1 = (column + 1) / steps;
                const s00 = { x: u0 * width, y: v0 * height };
                const s10 = { x: u1 * width, y: v0 * height };
                const s11 = { x: u1 * width, y: v1 * height };
                const s01 = { x: u0 * width, y: v1 * height };
                const d00 = bilinearWarpPoint(corners, u0, v0);
                const d10 = bilinearWarpPoint(corners, u1, v0);
                const d11 = bilinearWarpPoint(corners, u1, v1);
                const d01 = bilinearWarpPoint(corners, u0, v1);
                drawWarpTriangle(out, image, sourceRect, [s00, s10, s11], [d00, d10, d11]);
                drawWarpTriangle(out, image, sourceRect, [s00, s11, s01], [d00, d11, d01]);
            }
        }
        composite();
    };
};

function createWarpControls() {
    return [0, 1, 2, 3].reduce((controls, pointIndex) => {
        controls[`warp${pointIndex}`] = new fabric.Control({
            pointIndex,
            actionName: "cornerWarp",
            cursorStyle: "crosshair",
            positionHandler(dim, finalMatrix, object) {
                // Object coordinates exclude selection padding. The matrix accounts
                // for the actual translation, scale, rotation and flips.
                const corner = (object.warpCorners ?? DEFAULT_WARP_CORNERS)[pointIndex];
                const point = fabric.util.transformPoint(
                    { x: corner.x * object.width, y: corner.y * object.height },
                    object.calcTransformMatrix()
                );
                // Keep the handles reachable even for a full-bleed overlay.
                const inset = object.cornerSize * 0.9;
                point.x = Math.max(inset, Math.min(object.canvas.width - inset, point.x));
                point.y = Math.max(inset, Math.min(object.canvas.height - inset, point.y));
                return point;
            },
            actionHandler(eventData, transform, x, y) {
                const target = transform.target;
                const delta = fabric.util.transformPoint(
                    { x: x - transform.ex, y: y - transform.ey },
                    fabric.util.invertTransform(target.calcTransformMatrix()), true
                );
                const width = Math.max(1, Number(target.width || 1));
                const height = Math.max(1, Number(target.height || 1));
                const corners = normalizeWarpCorners(target.warpCorners)
                    || cloneWarpCorners(DEFAULT_WARP_CORNERS);
                const start = transform.warpStart ??= corners[pointIndex];
                corners[pointIndex] = {
                    x: Math.max(-4, Math.min(4, start.x + delta.x / width)),
                    y: Math.max(-4, Math.min(4, start.y + delta.y / height)),
                };
                target.warpCorners = corners;
                target.dirty = true;
                target.setCoords();
                target.canvas?.fire("object:warping", { target });
                target.canvas?.requestRenderAll();
                return true;
            },
        });
        return controls;
    }, {});
}

export function editCorners(obj, enabled) {
    if (enabled) {
        obj._funCodeStandardControls = obj.controls;
        obj.controls = createWarpControls();
    } else {
        obj.controls = obj._funCodeStandardControls;
        delete obj._funCodeStandardControls;
    }
    obj.setCoords();
}
