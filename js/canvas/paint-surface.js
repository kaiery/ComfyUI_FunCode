import { clamp, cornersOf, layerPoint, pointOnLayer } from "./paint-geometry.js";
import { dashed } from "./paint-paths.js";
import { previewStroke, surface } from "./ink.js";
import { fillRegion } from "./paint-bucket.js";

function polygon(pts) {
    const path = new Path2D();
    path.moveTo(pts[0].x, pts[0].y);
    for (const p of pts.slice(1)) path.lineTo(p.x, p.y);
    path.closePath();
    return path;
}

export class PaintSurface {
    constructor(paint) {
        this.paint = paint;
        const ed = (this.ed = paint.ed);
        // Filter only Fabric's on-screen draw list. The full stack and the
        // user's visibility flags still drive PNG export, history and workflow saves.
        const canvas = ed.canvas;
        this.chooseObjects = canvas._chooseObjectsToRender;
        canvas._chooseObjectsToRender = () => {
            const objects = this.chooseObjects.call(canvas);
            if (!paint.current || canvas.exportingInk) return objects;
            const index = objects.indexOf(paint.current);
            return index < 0 || index === objects.length - 1 ? objects : objects.slice(0, index + 1);
        };
        const { stage, bitmap } = ed.viewport;
        const fine = (this.fine = surface(1, 1));
        fine.className = "ce-fine";
        fine.hidden = true;
        bitmap.append(fine);
        const el = (this.el = surface(1, 1));
        el.className = "ce-ink-surface";
        el.hidden = true;
        stage.insertBefore(el, ed.panel.buttons.inlineFit);
        el.onpointerdown = e => this.down(e);
        el.onpointermove = e => this.move(e);
        el.onpointerup = e => {
            if (this.drag?.id !== e.pointerId) return;
            this.move(e);
            this.end(false);
        };
        el.onpointercancel = el.onlostpointercapture = e => {
            if (this.drag?.id === e.pointerId) this.end(true);
        };
        el.onpointerleave = () => {
            this.cursor = null;
            this.draw();
        };
        el.oncontextmenu = e => e.preventDefault();
        window.addEventListener("blur", () => this.end(true), { signal: ed.events.signal });
        ed.canvas.on("after:render", () => {
            if (ed.canvas.exportingInk || ed.disposed) return;
            this.renderFine();
            this.draw();
        });
    }

    active(enable) {
        this.end(true);
        this.el.hidden = !enable;
        this.cursor = null;
        if (enable) this.draw();
        if (!this.ed.disposed) this.ed.canvas.requestRenderAll();
    }

    zoom() {
        const view = this.ed.viewport;
        const scale = view.scale * view.hostScale();
        return scale > 1.05 ? Math.min(8, Math.ceil(scale * 2) / 2) : 1;
    }

    layout() {
        if (this.ed.replacing || this.ed.disposed) return;
        this.draw();
        if (!this.ed.canvas.getObjects().some(o => o.ink)) return;
        this.renderFine();
        clearTimeout(this.zoomTimer);
        this.zoomTimer = setTimeout(() => {
            if (this.drag) return;
            this.paint.follow(true);
            this.ed.canvas.requestRenderAll();
        }, 100);
    }

    // Only rerender the visible portion of a magnified preview. The Fabric
    // document (including toDataURL) keeps its original dimensions.
    renderFine() {
        const { viewport, canvas, canvasWidth, canvasHeight } = this.ed;
        const el = this.fine;
        el.hidden = true;
        if (this.zoom() === 1 || this.ed.selected?.isEditing) return;
        const objects = canvas._chooseObjectsToRender();
        if (!objects.some(o => o.ink?.commands.length || o.liveInk)) return;
        const r = viewport.bitmap.getBoundingClientRect();
        const scale = r.width / canvasWidth;
        if (!(scale > 1)) return;
        const v = viewport.visibleCanvas(r, scale);
        const w = v.right - v.left,
            h = v.bottom - v.top;
        if (w <= 0 || h <= 0) return;
        const factor = Math.min(scale, 4096 / w, 4096 / h, Math.sqrt(8388608 / (w * h)));
        const width = Math.ceil(w * factor),
            height = Math.ceil(h * factor);
        if (width !== el.width || height !== el.height) {
            el.width = width;
            el.height = height;
        }
        Object.assign(el.style, { left: v.left + "px", top: v.top + "px", width: w + "px", height: h + "px" });
        const ctx = el.getContext("2d");
        ctx.save();
        ctx.clearRect(0, 0, width, height);
        ctx.scale(width / w, height / h);
        ctx.translate(-v.left, -v.top);
        ctx.fillStyle = canvas.backgroundColor;
        ctx.fillRect(0, 0, canvasWidth, canvasHeight);
        canvas.backgroundImage?.render(ctx);
        for (const obj of objects) obj.render(ctx);
        ctx.restore();
        el.hidden = false;
    }

    view() {
        const r = this.ed.viewport.bitmap.getBoundingClientRect();
        const s = this.el.getBoundingClientRect();
        return { dx: r.left - s.left, dy: r.top - s.top, scale: r.width / this.ed.canvasWidth, s };
    }

    coords(e, view) {
        const { dx, dy, scale, s } = view;
        const mouse = { x: e.clientX - s.left, y: e.clientY - s.top };
        const world = { x: (mouse.x - dx) / scale, y: (mouse.y - dy) / scale };
        const local = layerPoint(this.paint.current, world);
        const inside =
            local?.inside &&
            world.x >= 0 &&
            world.y >= 0 &&
            world.x < this.ed.canvasWidth &&
            world.y < this.ed.canvasHeight;
        return { mouse, world, local, inside };
    }

    project({ dx, dy, scale }) {
        return p => {
            const q = pointOnLayer(this.paint.current, p);
            return { x: dx + q.x * scale, y: dy + q.y * scale };
        };
    }

    draw() {
        const { paint, el, ed } = this,
            obj = paint.current;
        if (!obj || el.hidden || !obj.quad) return;
        const view = this.view();
        const { scale, s, dx, dy } = view;
        if (!(s.width && s.height && scale)) return;
        const dpr = Math.min(2, devicePixelRatio, 4096 / Math.max(s.width, s.height));
        const width = Math.ceil(s.width * dpr),
            height = Math.ceil(s.height * dpr);
        if (el.width !== width || el.height !== height) {
            el.width = width;
            el.height = height;
        }
        const ctx = el.getContext("2d");
        ctx.clearRect(0, 0, width, height);
        ctx.save();
        ctx.scale(dpr, dpr);
        const project = this.project(view);
        const boundary = polygon(cornersOf(obj.ink.bounds).map(project));
        const outside = new Path2D();
        outside.rect(dx, dy, ed.canvasWidth * scale, ed.canvasHeight * scale);
        ctx.clip(outside);
        outside.addPath(boundary);
        ctx.fillStyle = "rgba(16,21,30,.19)";
        ctx.fill(outside, "evenodd");
        dashed(ctx, boundary);
        const mouse = this.cursor?.mouse;
        paint.paths.draw(ctx, project, mouse, paint.editingPath, boundary);
        if (this.cursor && !ed.viewport.space && !ed.viewport.pan) {
            const { inside, local } = this.cursor;
            const tip = inside && !this.cursor.alt && ["brush", "erase"].includes(paint.tool);
            const hit = paint.editingPath && paint.paths.hit(mouse, project);
            el.style.cursor =
                this.cursor.alt || paint.tool === "picker"
                    ? "copy"
                    : hit
                      ? "move"
                      : !inside
                        ? "not-allowed"
                        : tip
                          ? "none"
                          : "crosshair";
            if (tip) {
                const radius = paint.settings.size / 2;
                const pts = Array.from({ length: 48 }, (_, i) => {
                    const t = (i * Math.PI) / 24;
                    return project({ x: local.x + Math.cos(t) * radius, y: local.y + Math.sin(t) * radius });
                });
                const ring = polygon(pts);
                ring.moveTo(mouse.x - 2, mouse.y);
                ring.lineTo(mouse.x + 2, mouse.y);
                ring.moveTo(mouse.x, mouse.y - 2);
                ring.lineTo(mouse.x, mouse.y + 2);
                ctx.lineWidth = 2.75;
                ctx.strokeStyle = "#111820";
                ctx.stroke(ring);
                ctx.lineWidth = 1.25;
                ctx.strokeStyle = "#fff";
                ctx.stroke(ring);
            }
        }
        ctx.restore();
    }

    down(e) {
        const { paint, ed } = this,
            obj = paint.current;
        if (!obj || this.drag || ed.viewport.pan || e.button !== 0 || !e.isPrimary) return;
        e.preventDefault();
        e.stopPropagation();
        ed.focus();
        const view = this.view();
        const pos = (this.cursor = this.coords(e, view));
        const { world, local, mouse } = pos;
        if (e.altKey || paint.tool === "picker") {
            if (world.x < 0 || world.y < 0 || world.x >= ed.canvasWidth || world.y >= ed.canvasHeight) return;
            if (ed.canvas.isRendering) ed.canvas.renderAll();
            const data = ed.canvas.lowerCanvasEl.getContext("2d").getImageData(world.x, world.y, 1, 1).data;
            if (paint.tool === "picker" || paint.tool === "erase") paint.setTool("brush");
            paint.change("color", "#" + [...data.slice(0, 3)].map(n => n.toString(16).padStart(2, "0")).join(""));
            return;
        }
        const project = this.project(view);
        if (!local || (!pos.inside && !(paint.editingPath && paint.paths.hit(mouse, project))))
            return ed.panel.notify("请在绘画层的虚线范围内操作");
        if (paint.tool === "bucket") {
            const cmd = paint.command("bucket");
            cmd.runs = fillRegion(ed, obj, local, paint.settings);
            paint.apply(cmd);
            return;
        }
        this.el.setPointerCapture(e.pointerId);
        if (paint.editingPath) {
            this.drag = { id: e.pointerId, before: structuredClone(paint.paths) };
            paint.paths.down(paint.tool, local, mouse, project);
            paint.refresh();
        } else {
            const cmd = paint.command(paint.tool);
            cmd.points = e.shiftKey && paint.lastPoint ? [...paint.lastPoint] : [];
            this.drag = { id: e.pointerId, cmd };
            this.add(local);
            this.preview();
        }
    }

    add(p) {
        const points = this.drag.cmd.points;
        const x = Math.round(p.x * 16) / 16,
            y = Math.round(p.y * 16) / 16;
        if (Number.isFinite(x) && Number.isFinite(y) && (points.at(-2) !== x || points.at(-1) !== y)) points.push(x, y);
    }

    move(e) {
        const { paint, ed } = this;
        if (!paint.current || ed.viewport.pan) return;
        const view = this.view();
        const pos = (this.cursor = this.coords(e, view));
        pos.alt = e.altKey;
        if (this.drag?.id === e.pointerId && pos.local) {
            if (this.drag.cmd) {
                for (const sample of e.getCoalescedEvents?.() ?? []) {
                    const { local } = this.coords(sample, view);
                    if (local) this.add(local);
                }
                this.add(pos.local);
                this.preview();
            } else {
                const { x, y, w, h } = paint.current.ink.bounds;
                const { local } = pos;
                const p = paint.paths.drag?.k ? local : { x: clamp(local.x, x, x + w), y: clamp(local.y, y, y + h) };
                paint.paths.move(p);
            }
        }
        this.draw();
    }

    preview() {
        if (this.frame) return;
        this.frame = requestAnimationFrame(() => {
            this.frame = null;
            if (!this.drag?.cmd) return;
            previewStroke(this.paint.current, this.drag.cmd);
            this.ed.canvas.renderAll();
        });
    }

    end(cancel) {
        if (!this.drag) return;
        const { id, cmd, before } = this.drag;
        this.drag = null;
        if (this.el.hasPointerCapture(id)) this.el.releasePointerCapture(id);
        if (cmd) {
            cancelAnimationFrame(this.frame);
            this.frame = null;
            previewStroke(this.paint.current, null);
            if (!cancel) {
                this.paint.lastPoint = cmd.points.slice(-2);
                this.paint.apply(cmd);
            } else this.ed.canvas.requestRenderAll();
        } else {
            if (cancel) Object.assign(this.paint.paths, before);
            else {
                this.paint.paths.up();
                this.paint.recordPath(before);
            }
            this.paint.refresh();
        }
    }

    dispose() {
        clearTimeout(this.zoomTimer);
        cancelAnimationFrame(this.frame);
        this.active(false);
        this.ed.canvas._chooseObjectsToRender = this.chooseObjects;
    }
}
