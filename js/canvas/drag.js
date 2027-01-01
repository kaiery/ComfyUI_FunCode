// A drag is a translation. Compute its legal displacements just once, including
// parent transforms for members of a Fabric ActiveSelection.
const box = [{ x: -.5, y: -.5 }, { x: .5, y: -.5 }, { x: .5, y: .5 }, { x: -.5, y: .5 }];
const dot = (p, n) => p.x * n.x + p.y * n.y;

function corners(obj, points) {
    const [a, b, c, d, x, y] = obj.calcTransformMatrix();
    return points.map(p => ({
        x: x + a * p.x * obj.width + c * p.y * obj.height,
        y: y + b * p.x * obj.width + d * p.y * obj.height,
    }));
}

// Clip a convex polygon of allowed translations by a single edge.
function clip(polygon, normal, limit) {
    const result = [];
    let a = polygon.at(-1);
    for (const b of polygon) {
        const da = dot(a, normal) - limit, db = dot(b, normal) - limit;
        if ((da > 0) !== (db > 0)) {
            const t = da / (da - db);
            result.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        }
        if (db <= 0) result.push(b);
        a = b;
    }
    return result;
}

function nearest(polygon, x, y) {
    let best = { x: 0, y: 0 }, distance = Infinity;
    let a = polygon.at(-1);
    for (const b of polygon) {
        const dx = b.x - a.x, dy = b.y - a.y;
        const length2 = dx * dx + dy * dy;
        const t = length2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length2)) : 0;
        const px = a.x + t * dx, py = a.y + t * dy;
        const d = (x - px) ** 2 + (y - py) ** 2;
        if (d < distance) {
            best = { x: px, y: py };
            distance = d;
        }
        a = b;
    }
    return best;
}

// Only move the Fit button when the part left to grab is under it. Clipping
// first accounts for a rotated corner whose bounding box is much larger.
export function gripBehindFit(layer, right, bottom, left, top) {
    const outline = corners(layer, box);
    const visible = clip(clip(outline, { x: 1, y: 0 }, right), { x: 0, y: 1 }, bottom);
    return visible.length > 0 && visible.every(p => p.x >= left && p.y >= top);
}

// Test the viewport axes AND layer-edge normals. An axis-aligned bounding
// box alone can overlap a corner even after a rotated image has disappeared.
function ranges(points, rect, grip) {
    const axes = [{ x: 1, y: 0 }, { x: 0, y: 1 }];
    let prev = points.at(-1);
    for (const p of points) {
        const x = p.y - prev.y, y = prev.x - p.x;
        const length = Math.hypot(x, y);
        if (x && y && length > 1e-8) axes.push({ x: x / length, y: y / length });
        prev = p;
    }
    return axes.map(n => {
        const values = points.map(p => dot(p, n));
        const min = Math.min(...values), max = Math.max(...values);
        const lo = Math.min(rect.left * n.x, rect.right * n.x) + Math.min(rect.top * n.y, rect.bottom * n.y);
        const hi = Math.max(rect.left * n.x, rect.right * n.x) + Math.max(rect.top * n.y, rect.bottom * n.y);
        // Limit the last point to leave. On a leftward drag that is the
        // rightmost transformed corner, whichever way the layer is rotated.
        const keep = Math.min(grip, max - min, (hi - lo) / 2);
        // Include zero so a layer previously cropped by an edit or zoom never jumps.
        return {
            n,
            low: Math.min(0, lo + keep - max),
            high: Math.max(0, hi - keep - min),
            outside: max <= lo || min >= hi,
        };
    });
}

export function dragLimit(target, view, canvas, grip) {
    let left = -Infinity, top = -Infinity, right = Infinity, bottom = Infinity;
    const cuts = [];
    const layers = target.type === "activeSelection" ? target.getObjects() : [target];
    for (const layer of layers) {
        // A warp changes the rendered footprint, but Fabric still picks the
        // unwarped rectangle. Keep both reachable without deforming the layer.
        for (const shape of layer.warpCorners ? [box, layer.warpCorners] : [box]) {
            const points = corners(layer, shape);
            let bounds = ranges(points, view, grip);
            // Zoom can leave other selected layers outside the current preview.
            if (bounds.some(b => b.outside)) bounds = ranges(points, canvas, grip);
            const [x, y, ...angled] = bounds;
            left = Math.max(left, x.low);
            right = Math.min(right, x.high);
            top = Math.max(top, y.low);
            bottom = Math.min(bottom, y.high);
            cuts.push(...angled);
        }
    }
    let polygon = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
    for (const { n, low, high } of cuts) {
        polygon = clip(polygon, n, high);
        polygon = clip(polygon, { x: -n.x, y: -n.y }, -low);
    }
    return (dx, dy) => {
        const pos = { x: Math.max(left, Math.min(right, dx)), y: Math.max(top, Math.min(bottom, dy)) };
        for (const { n, low, high } of cuts) {
            const projection = dot(pos, n);
            if (projection < low || projection > high) return nearest(polygon, dx, dy);
        }
        return pos;
    };
}
