import { distance, clamp } from "./paint-geometry.js";

export const pathTools = {
    pen: "钢笔路径",
    polygon: "多边形套索",
    free: "自由套索",
    rect: "矩形选区",
    ellipse: "椭圆选区",
};
const point = p => [Math.round(p.x * 64) / 64, Math.round(p.y * 64) / 64];
const vertex = ([x, y]) => ({ x, y });
const handle = (p, k) => ({ x: p[0] + (p[k] || 0), y: p[1] + (p[k + 1] || 0) });
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const relative = (p, origin) => [p.x - origin.x, p.y - origin.y];

function shapeOf(tool, a, b) {
    if (tool === "rect")
        return [
            [a.x, a.y],
            [b.x, a.y],
            [b.x, b.y],
            [a.x, b.y],
        ];
    const x = (b.x + a.x) / 2,
        y = (b.y + a.y) / 2,
        u = 0.55228475 * (b.x - x),
        v = 0.55228475 * (b.y - y);
    return [
        [x, a.y, -u, 0, u, 0],
        [b.x, y, 0, -v, 0, v],
        [x, b.y, u, 0, -u, 0],
        [a.x, y, 0, v, 0, -v],
    ];
}

// All handles are offsets relative to their anchor. Splitting with de Casteljau
// preserves the existing outline exactly until the new point is moved.
function curve(a, b, t) {
    const p = lerp(vertex(a), handle(a, 4), t),
        q = lerp(handle(a, 4), handle(b, 2), t);
    const r = lerp(handle(b, 2), vertex(b), t);
    const s = lerp(p, q, t),
        u = lerp(q, r, t);
    return { p, r, s, u, mid: lerp(s, u, t) };
}

function split(points, i, t) {
    const a = points[i],
        b = points[(i + 1) % points.length];
    const { p, r, s, u, mid } = curve(a, b, t);
    points[i] = [a[0], a[1], a[2] || 0, a[3] || 0, ...relative(p, vertex(a))];
    points[(i + 1) % points.length] = [b[0], b[1], ...relative(r, vertex(b)), b[4] || 0, b[5] || 0];
    points.splice(i + 1, 0, [mid.x, mid.y, ...relative(s, mid), ...relative(u, mid)]);
}

function lineHit(points, mouse, project) {
    let hit = null;
    for (let i = 0; i < points.length; i++) {
        const a = points[i],
            b = points[(i + 1) % points.length];
        let l = project(vertex(a));
        for (let j = 1; j <= 24; j++) {
            const r = project(curve(a, b, j / 24).mid);
            const dx = r.x - l.x,
                dy = r.y - l.y;
            const t = clamp(((mouse.x - l.x) * dx + (mouse.y - l.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
            const d = distance(mouse, lerp(l, r, t));
            if (d < (hit?.d ?? 6)) hit = { i, t: (j - 1 + t) / 24, d };
            l = r;
        }
    }
    return hit;
}

function drawOutline(shape, project) {
    const path = new Path2D();
    const v = shape.points,
        first = project(vertex(v[0]));
    path.moveTo(first.x, first.y);
    for (let i = 1; i < v.length + Number(shape.closed); i++) {
        const a = v[i - 1],
            b = v[i % v.length];
        const l = project(handle(a, 4)),
            r = project(handle(b, 2)),
            end = project(vertex(b));
        path.bezierCurveTo(l.x, l.y, r.x, r.y, end.x, end.y);
    }
    if (shape.closed) path.closePath();
    return path;
}

export function dashed(ctx, path) {
    ctx.save();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "white";
    ctx.stroke(path);
    ctx.strokeStyle = "#111820";
    ctx.setLineDash([5, 5]);
    ctx.stroke(path);
    ctx.restore();
}

export class PathEditor {
    constructor() {
        this.reset();
    }

    reset(selection) {
        this.shapes = structuredClone(selection?.shapes ?? []);
        this.invert = !!selection?.invert;
        this.index = this.shapes.length - 1;
        this.active = -1;
        this.op = "replace";
        this.drag = null;
    }

    get open() {
        return this.shapes.at(-1)?.closed === false;
    }
    get ready() {
        return !!this.shapes.length && !this.open;
    }

    selectAll({ x, y, w, h }) {
        this.reset();
        this.shapes.push({ op: "add", closed: true, points: shapeOf("rect", { x, y }, { x: x + w, y: y + h }) });
        this.index = 0;
    }

    selection(feather) {
        return this.ready ? { shapes: structuredClone(this.shapes), invert: this.invert, feather } : null;
    }

    hit(mouse, project) {
        const p = this.shapes[this.index]?.points[this.active];
        if (p)
            for (const k of [2, 4]) {
                if ((p[k] || p[k + 1]) && distance(project(handle(p, k)), mouse) <= 7)
                    return { index: this.index, node: this.active, k };
            }
        for (let i = this.shapes.length - 1; i >= 0; i--) {
            if (this.open && i < this.shapes.length - 1) break;
            const shape = this.shapes[i];
            if (shape.free) continue;
            const node = shape.points.findIndex(q => distance(project(vertex(q)), mouse) <= 7);
            if (node !== -1) return { index: i, node };
        }
        return null;
    }

    down(tool, p, mouse, project) {
        const hit = this.hit(mouse, project);
        if (hit) {
            this.index = hit.index;
            this.active = hit.node;
            if (!hit.k && hit.node === 0 && this.open && this.close()) return;
            this.drag = { type: "edit", k: hit.k, start: p };
            return;
        }
        if (!this.open && tool === "pen") {
            for (let i = this.shapes.length - 1; i >= 0; i--) {
                const shape = this.shapes[i];
                if (shape.free) continue;
                const found = lineHit(shape.points, mouse, project);
                if (!found) continue;
                split(shape.points, found.i, found.t);
                this.index = i;
                this.active = found.i + 1;
                this.drag = { type: "edit", start: p };
                return;
            }
        }
        if (!this.open) {
            if (this.op === "replace") this.reset();
            this.index = this.shapes.length;
            this.shapes.push({
                points: [],
                op: this.op === "subtract" && this.index ? "subtract" : "add",
                closed: false,
                free: tool === "free",
            });
        }
        const points = this.shapes[this.index].points;
        this.active = points.push(point(p)) - 1;
        this.drag = { type: tool, start: p };
    }

    move(p) {
        if (!this.drag) return;
        const { type, k, start } = this.drag;
        const shape = this.shapes[this.index],
            points = shape.points;
        const a = points[this.active],
            dx = p.x - a[0],
            dy = p.y - a[1];
        if (type === "free") {
            if (distance(vertex(points.at(-1)), p) > 0.5) points.push(point(p));
        } else if (type === "rect" || type === "ellipse") {
            shape.points = shapeOf(type, start, p);
            shape.closed = true;
        } else if (type === "pen") {
            if (Math.hypot(dx, dy) > 0.25) points[this.active] = [a[0], a[1], -dx, -dy, dx, dy];
        } else if (type === "edit") {
            if (k) {
                a[k] = dx;
                a[k + 1] = dy;
            } else [a[0], a[1]] = point(p);
        }
    }

    up() {
        if (!this.drag) return;
        const { type } = this.drag;
        this.drag = null;
        if (["free", "rect", "ellipse"].includes(type)) {
            if (!this.close()) this.removeShape();
        }
    }

    close() {
        const shape = this.shapes.at(-1);
        if (!shape || shape.points.length < 3) return false;
        shape.closed = true;
        this.active = -1;
        return true;
    }

    removeShape() {
        this.shapes.splice(this.index, 1);
        this.index = this.shapes.length - 1;
        this.active = -1;
        if (!this.shapes.length) this.reset();
    }

    removePoint() {
        const shape = this.shapes[this.index];
        if (!shape) return;
        if (shape.free || (shape.closed && this.active < 0)) return this.removeShape();
        shape.points.splice(this.open ? -1 : this.active, 1);
        if (shape.points.length < (shape.closed ? 3 : 1)) this.removeShape();
        this.active = -1;
    }

    draw(ctx, project, mouse, editing, boundary) {
        if (!this.shapes.length) return;
        const paths = this.shapes.map(shape => drawOutline(shape, project));
        ctx.save();
        ctx.clip(boundary);
        if (editing) {
            ctx.fillStyle = "rgba(45,155,255,.21)";
            if (this.invert) ctx.fill(boundary);
            for (const [i, path] of paths.entries()) {
                if (!this.shapes[i].closed) continue;
                ctx.globalCompositeOperation =
                    (this.shapes[i].op === "subtract") !== this.invert ? "destination-out" : "source-over";
                ctx.fill(path, "evenodd");
            }
        }
        ctx.restore();
        for (const path of paths) dashed(ctx, path);
        if (!editing) return;
        if (this.open && mouse && !this.drag) {
            const last = project(vertex(this.shapes.at(-1).points.at(-1)));
            const tail = new Path2D();
            tail.moveTo(last.x, last.y);
            tail.lineTo(mouse.x, mouse.y);
            dashed(ctx, tail);
        }
        ctx.lineWidth = 1.5;
        for (const [i, shape] of this.shapes.entries()) {
            if (shape.free) continue;
            for (const [j, p] of shape.points.entries()) {
                const active = i === this.index && j === this.active;
                const v = project(vertex(p));
                if (active)
                    for (const k of [2, 4]) {
                        if (!p[k] && !p[k + 1]) continue;
                        const h = project(handle(p, k));
                        ctx.beginPath();
                        ctx.moveTo(v.x, v.y);
                        ctx.lineTo(h.x, h.y);
                        ctx.strokeStyle = "#1886ee";
                        ctx.stroke();
                        ctx.beginPath();
                        ctx.arc(h.x, h.y, 4, 0, 2 * Math.PI);
                        ctx.fillStyle = "white";
                        ctx.fill();
                        ctx.stroke();
                    }
                const side = this.open && !j ? 10 : 8;
                ctx.strokeStyle = active ? "#fff" : "#164669";
                ctx.fillStyle = active ? "#0873ed" : "white";
                ctx.fillRect(v.x - side / 2, v.y - side / 2, side, side);
                ctx.strokeRect(v.x - side / 2, v.y - side / 2, side, side);
            }
        }
    }
}
