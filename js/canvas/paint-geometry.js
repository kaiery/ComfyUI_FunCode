import { fabric } from "../lib/fabric-slim.min.js";
import { bilinearWarpPoint as project, isDefaultWarpCorners } from "./warp.js";

export const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
export const validSize = (w, h) =>
    Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 16777216;
export const rect = (x, y, w, h) => [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
];
export const cornersOf = ({ x, y, w, h }) => rect(x, y, w, h);
export const centerRect = (w, h) => rect(-w / 2, -h / 2, w, h);
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Invert the same bilinear map as the image warp. Start at the centre so
// even a quadrilateral with a collapsed corner can have a usable inverse.
export function unproject(quad, p) {
    const [a, b, c, d] = quad;
    const ex = a.x - b.x + c.x - d.x,
        ey = a.y - b.y + c.y - d.y;
    let u = 0.5,
        v = 0.5;
    for (let i = 0; i < 14; ++i) {
        const q = project(quad, u, v);
        const dx = p.x - q.x,
            dy = p.y - q.y;
        const ux = b.x - a.x + ex * v,
            uy = b.y - a.y + ey * v;
        const vx = d.x - a.x + ex * u,
            vy = d.y - a.y + ey * u;
        const det = ux * vy - uy * vx;
        if (Math.abs(det) < 1e-9) return null;
        if (Math.abs(dx) + Math.abs(dy) < 1e-5) return { u, v };
        u += (dx * vy - dy * vx) / det;
        v += (dy * ux - dx * uy) / det;
    }
    return null;
}

export function pointOnLayer(obj, p) {
    const { x, y, w, h } = obj.ink.bounds;
    return project(obj.quad, (p.x - x) / w, (p.y - y) / h);
}

export function layerPoint(obj, world) {
    const uv = unproject(obj.quad, world);
    if (!uv) return null;
    const { u, v } = uv;
    const { x, y, w, h } = obj.ink.bounds;
    return { x: x + u * w, y: y + v * h, inside: u >= 0 && u < 1 && v >= 0 && v < 1 };
}

// Each corner is in the original owner's centred, unwarped pixel space.
// With no owner the same numbers are absolute canvas pixels.
function ownerQuad(owner) {
    const { width: w, height: h } = owner;
    const points = owner.warpCorners?.map(p => ({ x: p.x * w, y: p.y * h })) ?? centerRect(w, h);
    const matrix = owner.calcTransformMatrix();
    return points.map(p => fabric.util.transformPoint(p, matrix));
}

export function relativeQuad(world, owner) {
    if (!owner) return world;
    const quad = ownerQuad(owner);
    const points = world.map(p => unproject(quad, p));
    if (points.includes(null)) return null;
    return points.map(({ u, v }) => ({ x: (u - 0.5) * owner.width, y: (v - 0.5) * owner.height }));
}

export function resizeInk(ink, w, h, anchor) {
    const box = ink.bounds;
    const x = box.x + ((box.w - w) * (anchor % 3)) / 2;
    const y = box.y + ((box.h - h) * Math.floor(anchor / 3)) / 2;
    const bounds = { x, y, w, h };
    const corners = cornersOf(bounds).map(p => project(ink.corners, (p.x - box.x) / box.w, (p.y - box.y) / box.h));
    return { ...ink, corners, bounds };
}

export function positionInk(obj, owner) {
    const {
        bounds: { w, h },
        corners,
    } = obj.ink;
    const frame = owner && ownerQuad(owner);
    const quad = !frame ? corners : corners.map(p => project(frame, p.x / owner.width + 0.5, p.y / owner.height + 0.5));
    if (obj.width === w && obj.height === h && obj.quad?.every((p, i) => p.x === quad[i].x && p.y === quad[i].y)) return;
    obj.quad = quad;
    const [a, b, c, d] = quad,
        center = project(quad, 0.5, 0.5);
    // Let Fabric handle the affine part. Any residual perspective is drawn
    // through the regular four-corner renderer, including when detached.
    const matrix = [
        (b.x - a.x + c.x - d.x) / (2 * w),
        (b.y - a.y + c.y - d.y) / (2 * w),
        (d.x - a.x + c.x - b.x) / (2 * h),
        (d.y - a.y + c.y - b.y) / (2 * h),
        center.x,
        center.y,
    ];
    const det = matrix[0] * matrix[3] - matrix[1] * matrix[2];
    obj.set({ width: w, height: h });
    fabric.util.applyTransformToObject(obj, Math.abs(det) > 1e-9 ? matrix : [1, 0, 0, 1, center.x, center.y]);
    const inv = fabric.util.invertTransform(obj.calcTransformMatrix());
    const residual = quad.map(p => {
        const q = fabric.util.transformPoint(p, inv);
        return { x: q.x / w, y: q.y / h };
    });
    obj.warpCorners = isDefaultWarpCorners(residual) ? null : residual;
    obj.setCoords();
    obj.dirty = true;
}

export function worldScale(obj) {
    const [a, b, c, d] = obj.quad;
    return Math.max(
        distance(a, b) / obj.width,
        distance(c, d) / obj.width,
        distance(a, d) / obj.height,
        distance(b, c) / obj.height
    );
}
